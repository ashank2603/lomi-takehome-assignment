import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { DocumentDetail, DocumentListResponse, UploadResponse } from "@lomi/contracts";
import type { PrismaClient } from "@lomi/db";
import { recordingEnqueuer, type ExtractEnqueuer } from "@lomi/queue";
import { buildApp } from "./app.js";
import { PostgresDocumentStore } from "./postgres-store.js";
import { startTestDatabase } from "./test-database.js";

const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");

let prisma: PrismaClient;
let store: PostgresDocumentStore;
let pdfDir = "";
let stopDatabase = async (): Promise<void> => {};

beforeAll(async () => {
  const database = await startTestDatabase();
  prisma = database.prisma;
  stopDatabase = database.stop;
  pdfDir = await mkdtemp(join(tmpdir(), "lomi-pdfs-"));
  store = new PostgresDocumentStore(prisma, pdfDir);
}, 180_000);

afterAll(async () => {
  await stopDatabase();
  if (pdfDir.length > 0) await rm(pdfDir, { recursive: true, force: true });
});

beforeEach(async () => {
  // TRUNCATE bypasses the append-only row triggers on audit_events.
  await prisma.$executeRawUnsafe("TRUNCATE TABLE documents, audit_events, users CASCADE");
  await rm(pdfDir, { recursive: true, force: true });
  await mkdir(pdfDir, { recursive: true });
});

describe("document endpoints", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  function useApp(options?: { maxUploadBytes?: number; enqueuer?: ExtractEnqueuer }): FastifyInstance {
    app = buildApp({ store, ...options });
    return app;
  }

  it("records who uploaded and who reviewed, with one audit event per action", async () => {
    const user = await prisma.user.create({ data: { id: "u-1", name: "User One", email: "user1@lomilabs.ai", emailVerified: true } });
    app = buildApp({
      store,
      auth: {
        handler: () => Promise.resolve(new Response(null, { status: 404 })),
        actorFromHeaders: (headers) => Promise.resolve(headers.cookie === "ok" ? { id: user.id, name: user.name, email: user.email } : null),
      },
    });
    const api = app;
    const denied = await api.inject({ method: "GET", url: "/documents" });
    expect(denied.statusCode).toBe(401);

    const created = await api.inject({
      method: "POST",
      url: "/documents",
      headers: { cookie: "ok", ...form({ fields: { type: "invoice" }, file: { filename: "invoice.pdf", bytes: pdf } }).headers },
      payload: form({ fields: { type: "invoice" }, file: { filename: "invoice.pdf", bytes: pdf } }).payload,
    });
    expect(created.statusCode).toBe(201);
    const { document, version } = created.json<UploadResponse>();
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: version.id } })).uploadedById).toBe(user.id);

    await store.saveExtraction(version.id, "Invoice Number: INV-1", [
      { fieldKey: "invoice_number", value: "INV-1", evidence: "Invoice Number: INV-1", gapReason: null },
    ]);
    const valueId = (await prisma.extractedValue.findFirstOrThrow({ where: { versionId: version.id } })).id;
    const reviewed = await api.inject({
      method: "POST",
      url: `/values/${valueId}/review`,
      headers: { cookie: "ok", "content-type": "application/json" },
      payload: JSON.stringify({ decision: "correct", value: "INV-1A", note: "typo" }),
    });
    expect(reviewed.statusCode).toBe(200);
    expect(reviewed.json<{ value: { reviews: { reviewer: { email: string } }[] } }>().value.reviews[0]?.reviewer.email).toBe("user1@lomilabs.ai");

    const trail = await api.inject({ method: "GET", url: `/documents/${document.id}/audit`, headers: { cookie: "ok" } });
    const events = trail.json<{ events: { action: string; actor: { email: string | null }; fieldKey: string | null; details: Record<string, unknown> }[] }>().events;
    expect(events.map((event) => event.action)).toEqual(["value.corrected", "document.uploaded"]);
    expect(events.every((event) => event.actor.email === "user1@lomilabs.ai")).toBe(true);
    expect(events[0]).toMatchObject({ fieldKey: "invoice_number", details: { extracted: "INV-1", corrected: "INV-1A", note: "typo" } });

    // The trail cannot be rewritten.
    await expect(prisma.$executeRawUnsafe("UPDATE audit_events SET action = 'x'")).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe("DELETE FROM audit_events")).rejects.toThrow(/append-only/);
  });

  it("does not serve extraction attempts when the debug panel is off", async () => {
    const created = await useApp().inject({
      method: "POST",
      url: "/documents",
      ...form({ fields: { type: "invoice" }, file: { filename: "invoice.pdf", bytes: pdf } }),
    });
    const id = created.json<UploadResponse>().document.id;
    expect((await app?.inject({ method: "GET", url: `/documents/${id}/versions/1/attempts` }))?.statusCode).toBe(200);
    await app?.close();
    app = buildApp({ store, debugPanel: false });
    expect((await app.inject({ method: "GET", url: `/documents/${id}/versions/1/attempts` })).statusCode).toBe(404);
  });

  it("enqueues each committed upload and new version by version id", async () => {
    const enqueuer = recordingEnqueuer();
    const api = useApp({ enqueuer });
    const created = await api.inject({
      method: "POST",
      url: "/documents",
      ...form({ fields: { type: "invoice" }, file: { filename: "invoice.pdf", bytes: pdf } }),
    });
    const first = created.json<UploadResponse>();
    const second = await api.inject({
      method: "POST",
      url: `/documents/${first.document.id}/versions`,
      ...form({ file: { filename: "invoice.v2.pdf", bytes: pdf } }),
    });

    expect(second.statusCode).toBe(201);
    expect(enqueuer.enqueued).toEqual([first.version.id, second.json<UploadResponse>().version.id]);
  });

  it("still returns 201 with a queued row when the queue is down", async () => {
    const enqueuer: ExtractEnqueuer = {
      enqueue: () => Promise.reject(new Error("redis unavailable")),
      close: () => Promise.resolve(),
    };
    const response = await useApp({ enqueuer }).inject({
      method: "POST",
      url: "/documents",
      ...form({ fields: { type: "invoice" }, file: { filename: "invoice.pdf", bytes: pdf } }),
    });

    expect(response.statusCode).toBe(201);
    const stored = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: response.json<UploadResponse>().version.id },
    });
    expect(stored.status).toBe("queued");
  });

  it("stores an upload as queued and does not extract it", async () => {
    const response = await useApp().inject({
      method: "POST",
      url: "/documents",
      ...form({ fields: { type: "invoice", title: "Meridian" }, file: { filename: "invoice.pdf", bytes: pdf } }),
    });

    expect(response.statusCode).toBe(201);
    const body = response.json<UploadResponse>();
    expect(body.document).toMatchObject({ type: "invoice", title: "Meridian" });
    expect(body.version).toMatchObject({ number: 1, status: "queued" });
    expect((await store.pdfBytes(body.version.id))?.equals(pdf)).toBe(true);
    const storedVersion = await prisma.documentVersion.findUniqueOrThrow({ where: { id: body.version.id } });
    expect(storedVersion.attemptId).toBeNull();
    expect(storedVersion.heartbeatAt).toBeNull();
    expect(storedVersion.attemptCount).toBe(0);

    const detail = await app.inject({ method: "GET", url: `/documents/${body.document.id}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json<DocumentDetail>()).toMatchObject({
      title: "Meridian",
      currentVersionNumber: 1,
      version: { status: "queued", parsedText: null, errorMessage: null, attemptCount: 0, isCurrent: true },
      values: [],
    });
  });

  it("rejects a missing file, a non-PDF, and an unknown type", async () => {
    const api = useApp();

    const missing = await api.inject({
      method: "POST",
      url: "/documents",
      ...form({ fields: { type: "invoice" } }),
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: { code: "invalid_file" } });

    const notPdf = await api.inject({
      method: "POST",
      url: "/documents",
      ...form({
        fields: { type: "invoice" },
        file: { filename: "notes.txt", bytes: Buffer.from("hello") },
      }),
    });
    expect(notPdf.statusCode).toBe(400);
    expect(notPdf.json()).toMatchObject({ error: { code: "invalid_file" } });

    const badType = await api.inject({
      method: "POST",
      url: "/documents",
      ...form({
        fields: { type: "contract" },
        file: { filename: "invoice.pdf", bytes: pdf },
      }),
    });
    expect(badType.statusCode).toBe(400);
    expect(badType.json()).toMatchObject({ error: { code: "invalid_type" } });

    const json = await api.inject({
      method: "POST",
      url: "/documents",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ type: "invoice" }),
    });
    expect(json.statusCode).toBe(400);
    expect(json.json()).toMatchObject({ error: { code: "invalid_request" } });

    const list = await api.inject({ method: "GET", url: "/documents" });
    expect(list.json<DocumentListResponse>().documents).toEqual([]);
  });

  it("uses the file name when the title is omitted", async () => {
    const response = await useApp().inject({
      method: "POST",
      url: "/documents",
      ...form({
        fields: { type: "lease" },
        file: { filename: "harbor-lease.pdf", bytes: pdf },
      }),
    });

    expect(response.statusCode).toBe(201);
    expect(response.json<UploadResponse>().document.title).toBe("harbor-lease");
  });

  it("rejects an upload larger than the size limit", async () => {
    const response = await useApp({ maxUploadBytes: 32 }).inject({
      method: "POST",
      url: "/documents",
      ...form({
        fields: { type: "invoice" },
        file: { filename: "big.pdf", bytes: Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(64, 1)]) },
      }),
    });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ error: { code: "file_too_large" } });
  });

  it("keeps the previous version when a new one arrives while it is still queued", async () => {
    const api = useApp();
    const created = await upload(api, "market_report", "Eastport");
    const next = await api.inject({
      method: "POST",
      url: `/documents/${created.document.id}/versions`,
      ...form({ file: { filename: "eastport-v2.pdf", bytes: pdf } }),
    });

    expect(next.statusCode).toBe(201);
    expect(next.json<UploadResponse>().version).toMatchObject({ number: 2, status: "queued" });

    const current = await api.inject({ method: "GET", url: `/documents/${created.document.id}` });
    expect(current.json<DocumentDetail>()).toMatchObject({
      currentVersionNumber: 2,
      version: { number: 2, status: "queued", isCurrent: true },
      versions: [
        { number: 1, status: "queued" },
        { number: 2, status: "queued" },
      ],
    });

    const first = await api.inject({
      method: "GET",
      url: `/documents/${created.document.id}/versions/1`,
    });
    expect(first.json<DocumentDetail>().version).toMatchObject({
      number: 1,
      status: "queued",
      isCurrent: false,
    });

    const missing = await api.inject({
      method: "GET",
      url: `/documents/${created.document.id}/versions/0`,
    });
    expect(missing.statusCode).toBe(400);
    const absent = await api.inject({
      method: "GET",
      url: `/documents/${created.document.id}/versions/9`,
    });
    expect(absent.statusCode).toBe(404);
    const progress = await api.inject({ method: "GET", url: "/documents/missing/progress" });
    expect(progress.statusCode).toBe(404);

    const unknown = await api.inject({
      method: "POST",
      url: "/documents/missing/versions",
      ...form({ file: { filename: "x.pdf", bytes: pdf } }),
    });
    expect(unknown.statusCode).toBe(404);
  });

  it("lists current status and progress, and counts reviews on the current version", async () => {
    const api = useApp();
    const created = await upload(api, "invoice", "Meridian");
    await store.saveExtraction(created.version.id, "Invoice number INV-1\nTotal $5.00", [
      field("invoice_number", "INV-1", "Invoice number INV-1"),
      field("total_amount", null, null, "not on the page"),
    ]);

    const listed = await api.inject({ method: "GET", url: "/documents" });
    expect(listed.json<DocumentListResponse>().documents[0]).toMatchObject({
      id: created.document.id,
      title: "Meridian",
      status: "extracted",
      currentVersionNumber: 1,
      progress: { pending: 2, approved: 0, corrected: 0, carriedOver: 0 },
    });

    const progress = await api.inject({
      method: "GET",
      url: `/documents/${created.document.id}/progress`,
    });
    expect(progress.json()).toEqual({ pending: 2, approved: 0, corrected: 0, carriedOver: 0 });
  });

  it("approves and corrects without replacing the extracted value", async () => {
    const api = useApp();
    const created = await upload(api, "invoice", "Meridian");
    await store.saveExtraction(created.version.id, "Total $5.00", [
      field("total_amount", "$5.00", "Total $5.00"),
      field("median_household_income", null, null, "not in the document"),
    ]);
    const detail = (await api.inject({ method: "GET", url: `/documents/${created.document.id}` })).json<DocumentDetail>();
    const total = detail.values.find((value) => value.fieldKey === "total_amount");
    const gap = detail.values.find((value) => value.fieldKey === "median_household_income");
    if (!total || !gap) throw new Error("expected both fields");

    const approved = await api.inject({
      method: "POST",
      url: `/values/${total.id}/review`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ decision: "approve", value: "should be ignored" }),
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({
      value: {
        value: "$5.00",
        trustedValue: "$5.00",
        reviewState: "approved",
        reviews: [{ decision: "approve", value: null }],
      },
    });

    const corrected = await api.inject({
      method: "POST",
      url: `/values/${total.id}/review`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ decision: "correct", value: "$6.00", note: "checked the line" }),
    });
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json()).toMatchObject({
      value: {
        value: "$5.00",
        trustedValue: "$6.00",
        reviewState: "corrected",
        reviews: [
          { decision: "approve", value: null },
          { decision: "correct", value: "$6.00", note: "checked the line" },
        ],
      },
    });

    const confirmedGap = await api.inject({
      method: "POST",
      url: `/values/${gap.id}/review`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ decision: "approve" }),
    });
    expect(confirmedGap.json()).toMatchObject({
      value: { value: null, gapReason: "not in the document", trustedValue: null, reviewState: "approved" },
    });

    const progress = await api.inject({
      method: "GET",
      url: `/documents/${created.document.id}/progress`,
    });
    expect(progress.json()).toEqual({ pending: 0, approved: 1, corrected: 1, carriedOver: 0 });
  });

  it("rejects a review that is empty, too early, or on an older version", async () => {
    const api = useApp();
    const created = await upload(api, "invoice", "Meridian");
    await store.saveExtraction(created.version.id, "Invoice number INV-1", [
      field("invoice_number", "INV-1", "Invoice number INV-1"),
    ]);
    const detail = (await api.inject({ method: "GET", url: `/documents/${created.document.id}` })).json<DocumentDetail>();
    const valueId = detail.values[0]?.id;
    if (!valueId) throw new Error("expected a value");

    const empty = await api.inject({
      method: "POST",
      url: `/values/${valueId}/review`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ decision: "correct", value: "  " }),
    });
    expect(empty.statusCode).toBe(400);

    await store.setStatus(created.version.id, "extracting");
    const early = await api.inject({
      method: "POST",
      url: `/values/${valueId}/review`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ decision: "approve" }),
    });
    expect(early.statusCode).toBe(409);

    await store.setStatus(created.version.id, "extracted");
    await api.inject({
      method: "POST",
      url: `/documents/${created.document.id}/versions`,
      ...form({ file: { filename: "v2.pdf", bytes: pdf } }),
    });
    const historical = await api.inject({
      method: "POST",
      url: `/values/${valueId}/review`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ decision: "approve" }),
    });
    expect(historical.statusCode).toBe(409);
    expect(historical.json()).toMatchObject({ error: { code: "conflict" } });

    const missing = await api.inject({
      method: "POST",
      url: "/values/missing/review",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ decision: "approve" }),
    });
    expect(missing.statusCode).toBe(404);
  });

  it("shows the previous value beside a changed field and counts a carried-over field", async () => {
    const api = useApp();
    const created = await upload(api, "invoice", "Meridian");
    await store.saveExtraction(created.version.id, "Due date: 2025-10-14\nVendor: Meridian", [
      field("due_date", "2025-10-14", "Due date: 2025-10-14"),
      field("vendor_name", "Meridian", "Vendor: Meridian"),
    ]);
    const first = (await api.inject({ method: "GET", url: `/documents/${created.document.id}` })).json<DocumentDetail>();
    const due = first.values.find((value) => value.fieldKey === "due_date");
    const vendor = first.values.find((value) => value.fieldKey === "vendor_name");
    if (!due || !vendor) throw new Error("expected both fields");

    const approval = await api.inject({
      method: "POST",
      url: `/values/${vendor.id}/review`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ decision: "approve" }),
    });
    const carriedFromReviewId = approval.json<{ value: { reviews: Array<{ id: string }> } }>().value.reviews[0]?.id;
    if (!carriedFromReviewId) throw new Error("expected a review id");

    const second = await api.inject({
      method: "POST",
      url: `/documents/${created.document.id}/versions`,
      ...form({ file: { filename: "invoice-v2.pdf", bytes: pdf } }),
    });
    const versionTwo = second.json<UploadResponse>().version.id;
    await store.saveExtraction(versionTwo, "Due date: 2025-11-13\nVendor: Meridian", [
      {
        ...field("due_date", "2025-11-13", "Due date: 2025-11-13"),
        previousValueId: due.id,
      },
      {
        ...field("vendor_name", "Meridian", "Vendor: Meridian"),
        previousValueId: vendor.id,
        reviews: [
          {
            decision: "approve",
            value: null,
            note: null,
            carriedFromReviewId,
          },
        ],
      },
    ]);

    const detail = (await api.inject({ method: "GET", url: `/documents/${created.document.id}` })).json<DocumentDetail>();
    expect(detail.values.find((value) => value.fieldKey === "due_date")).toMatchObject({
      reviewState: "pending",
      value: "2025-11-13",
      previous: { versionNumber: 1, value: "2025-10-14", reviewState: "pending" },
    });
    expect(detail.values.find((value) => value.fieldKey === "vendor_name")).toMatchObject({
      reviewState: "carried_over",
      trustedValue: "Meridian",
      reviews: [{ decision: "approve", carriedFromReviewId }],
      previous: { versionNumber: 1, reviewState: "approved" },
    });

    const progress = await api.inject({
      method: "GET",
      url: `/documents/${created.document.id}/progress`,
    });
    expect(progress.json()).toEqual({ pending: 1, approved: 0, corrected: 0, carriedOver: 1 });

    const historical = (
      await api.inject({ method: "GET", url: `/documents/${created.document.id}/versions/1` })
    ).json<DocumentDetail>();
    expect(historical.version).toMatchObject({ number: 1, status: "extracted", isCurrent: false });
    expect(historical.values.find((value) => value.fieldKey === "vendor_name")).toMatchObject({
      reviewState: "approved",
      value: "Meridian",
    });
  });

  it("retries only the failed current version", async () => {
    const api = useApp();
    const created = await upload(api, "lease", "Harbor");

    const tooSoon = await api.inject({ method: "POST", url: `/documents/${created.document.id}/retry` });
    expect(tooSoon.statusCode).toBe(409);

    await store.setStatus(created.version.id, "failed", "model timed out");
    await prisma.documentVersion.update({
      where: { id: created.version.id },
      data: { attemptCount: 2, attemptId: "claim-1", heartbeatAt: new Date() },
    });
    const failed = await api.inject({ method: "GET", url: `/documents/${created.document.id}` });
    expect(failed.json<DocumentDetail>().version).toMatchObject({
      status: "failed",
      errorMessage: "model timed out",
    });

    const retried = await api.inject({ method: "POST", url: `/documents/${created.document.id}/retry` });
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toMatchObject({
      documentId: created.document.id,
      version: { id: created.version.id, number: 1, status: "queued" },
    });

    const after = await api.inject({ method: "GET", url: `/documents/${created.document.id}` });
    expect(after.json<DocumentDetail>().version).toMatchObject({ status: "queued", errorMessage: null });
    const retriedRow = await prisma.documentVersion.findUniqueOrThrow({ where: { id: created.version.id } });
    expect(retriedRow.attemptCount).toBe(0);
    expect(retriedRow.attemptId).toBeNull();
    expect(retriedRow.heartbeatAt).toBeNull();

    const missing = await api.inject({ method: "POST", url: "/documents/missing/retry" });
    expect(missing.statusCode).toBe(404);
  });
});

describe("extraction save", () => {
  it("keeps the first value row, including a review and a warning", async () => {
    const created = await store.createDocument({ type: "invoice", title: "Meridian", bytes: pdf });
    await store.saveExtraction(created.version.id, "Total $5.00", [
      { ...field("total_amount", "$5.00", "Total $5.00"), warning: "value_not_in_quote" },
    ]);

    const before = await store.getDocument(created.document.id);
    if (before === "missing_document" || before === "missing_version") throw new Error("missing document");
    const valueId = before.values[0]?.id;
    if (!valueId) throw new Error("expected a value");

    const reviewed = await store.reviewValue(valueId, { decision: "approve" });
    if (!reviewed.ok) throw new Error(reviewed.message);

    await store.saveExtraction(created.version.id, "Total $9.00", [
      { ...field("total_amount", "$9.00", "Total $9.00"), warning: "ignored" },
    ]);
    const after = await store.getDocument(created.document.id);
    if (after === "missing_document" || after === "missing_version") throw new Error("missing document");

    expect(after.values).toHaveLength(1);
    expect(after.values[0]).toMatchObject({
      id: valueId,
      value: "$5.00",
      evidence: "Total $5.00",
      warning: "value_not_in_quote",
      reviewState: "approved",
      reviews: [{ decision: "approve" }],
    });
    expect(await prisma.extractedValue.count({ where: { versionId: created.version.id } })).toBe(1);

    await store.saveExtraction(created.version.id, "Vendor: Meridian", [
      field("total_amount", "$9.00", "Total $9.00"),
      field("vendor_name", "Meridian", "Vendor: Meridian"),
    ]);
    const withNewField = await store.getDocument(created.document.id);
    if (withNewField === "missing_document" || withNewField === "missing_version") {
      throw new Error("missing document");
    }
    expect(withNewField.values.map((value) => value.fieldKey)).toEqual(["total_amount", "vendor_name"]);
    expect(withNewField.values[0]).toMatchObject({ id: valueId, value: "$5.00", reviewState: "approved" });
    expect(withNewField.values[1]).toMatchObject({ value: "Meridian", reviewState: "pending", warning: null });
  });

  it("does not replace an unreviewed value or insert a second row", async () => {
    const created = await store.createDocument({ type: "invoice", title: "Meridian", bytes: pdf });
    await store.saveExtraction(created.version.id, "Total $5.00", [field("total_amount", "$5.00", "Total $5.00")]);
    const first = await store.getDocument(created.document.id);
    if (first === "missing_document" || first === "missing_version") throw new Error("missing document");
    const valueId = first.values[0]?.id;

    await store.saveExtraction(created.version.id, "Total $6.00", [field("total_amount", "$6.00", "Total $6.00")]);
    const second = await store.getDocument(created.document.id);
    if (second === "missing_document" || second === "missing_version") throw new Error("missing document");

    expect(second.values).toHaveLength(1);
    expect(second.values[0]).toMatchObject({
      id: valueId,
      value: "$5.00",
      evidence: "Total $5.00",
      reviewState: "pending",
    });
    expect(await prisma.extractedValue.count({ where: { versionId: created.version.id } })).toBe(1);
  });

  it("rejects an update of an extracted value", async () => {
    const created = await store.createDocument({ type: "invoice", title: "Meridian", bytes: pdf });
    await store.saveExtraction(created.version.id, "Total $5.00", [field("total_amount", "$5.00", "Total $5.00")]);
    const detail = await store.getDocument(created.document.id);
    if (detail === "missing_document" || detail === "missing_version") throw new Error("missing document");
    const valueId = detail.values[0]?.id;
    if (!valueId) throw new Error("expected a value");

    await expect(
      prisma.extractedValue.update({ where: { id: valueId }, data: { value: "$9.00" } }),
    ).rejects.toThrow(/insert-only/);
  });
});

function field(
  fieldKey: string,
  value: string | null,
  evidence: string | null,
  gapReason: string | null = null,
) {
  return { fieldKey, value, evidence, gapReason };
}

async function upload(app: FastifyInstance, type: string, title: string): Promise<UploadResponse> {
  const response = await app.inject({
    method: "POST",
    url: "/documents",
    ...form({ fields: { type, title }, file: { filename: `${type}.pdf`, bytes: pdf } }),
  });
  expect(response.statusCode).toBe(201);
  return response.json<UploadResponse>();
}

function form(options: {
  fields?: Record<string, string>;
  file?: { filename: string; bytes: Buffer };
}): { payload: Buffer; headers: { "content-type": string } } {
  const boundary = "----lomi-test-boundary";
  const chunks: Buffer[] = [];
  const push = (value: string) => chunks.push(Buffer.from(value));
  for (const [name, value] of Object.entries(options.fields ?? {})) {
    push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  }
  if (options.file) {
    push(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${options.file.filename}"\r\nContent-Type: application/pdf\r\n\r\n`,
    );
    chunks.push(options.file.bytes);
    push("\r\n");
  }
  push(`--${boundary}--\r\n`);
  return {
    payload: Buffer.concat(chunks),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}
