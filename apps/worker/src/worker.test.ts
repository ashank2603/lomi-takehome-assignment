import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@lomi/db";
import { startTestDatabase } from "@lomi/db/testing";
import { FakeLlmClient, LlmResponseError, loadFieldSpecs, type LlmClient } from "@lomi/extraction";
import { extractVersion } from "./extract-version.js";
import { reconcileOnce } from "./reconcile.js";

const fixtures = fileURLToPath(new URL("../../../fixtures", import.meta.url));
const pdf = (name: string) => `${fixtures}/documents/${name}`;
const fieldSpecs = loadFieldSpecs(fixtures);

let prisma: PrismaClient;
let stopDatabase = async (): Promise<void> => {};

beforeAll(async () => {
  const database = await startTestDatabase();
  prisma = database.prisma;
  stopDatabase = database.stop;
}, 180_000);

afterAll(async () => {
  await stopDatabase();
});

beforeEach(async () => {
  // TRUNCATE bypasses the append-only row triggers on audit_events.
  await prisma.$executeRawUnsafe("TRUNCATE TABLE documents, audit_events, users CASCADE");
});

const deps = (llm: LlmClient = new FakeLlmClient(), heartbeatMs = 10_000) => ({ prisma, llm, fieldSpecs, heartbeatMs });

async function addDocument(type = "invoice", file = "invoice-001.pdf"): Promise<{ documentId: string; versionId: string }> {
  const documentId = `doc-${randomUUID()}`;
  const versionId = randomUUID();
  await prisma.document.create({
    data: {
      id: documentId,
      type,
      title: documentId,
      versions: { create: { id: versionId, versionNumber: 1, status: "queued", pdfPath: pdf(file) } },
    },
  });
  return { documentId, versionId };
}

async function addVersion(documentId: string, versionNumber: number, file: string): Promise<string> {
  const versionId = randomUUID();
  await prisma.documentVersion.create({
    data: { id: versionId, documentId, versionNumber, status: "queued", pdfPath: pdf(file) },
  });
  return versionId;
}

const valuesOf = (versionId: string) =>
  prisma.extractedValue.findMany({
    where: { versionId },
    orderBy: { fieldKey: "asc" },
    include: { reviews: { orderBy: { createdAt: "asc" } } },
  });

const statusOf = async (versionId: string) =>
  (await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).status;

describe("extractVersion", () => {
  it("extracts a queued version with verified evidence, stores text, prompt and raw response", async () => {
    const { versionId } = await addDocument();
    expect(await extractVersion(deps(), versionId)).toBe("succeeded");

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: "extracted", attemptId: null, attemptCount: 1 });
    expect(version.parsedText).toContain("Total Due: $5,230.29");
    const values = await valuesOf(versionId);
    expect(values).toHaveLength(5);
    const total = values.find((value) => value.fieldKey === "total_amount");
    expect(total && version.parsedText?.slice(total.evidenceStart ?? 0, total.evidenceEnd ?? 0)).toBe("Total Due: $5,230.29");

    const attempts = await prisma.extractionAttempt.findMany({ where: { versionId } });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ outcome: "succeeded", model: "fake" });
    expect(attempts[0]?.prompt).toContain("Document type: invoice");
    expect(attempts[0]?.rawResponse).toContain("INV-2025-0847");
  });

  it("two workers on the same version: one row per field, the second run is a no-op", async () => {
    const { versionId } = await addDocument();
    const outcomes = await Promise.all([extractVersion(deps(), versionId), extractVersion(deps(), versionId)]);
    expect(outcomes.sort()).toEqual(["skipped", "succeeded"]);
    expect(await valuesOf(versionId)).toHaveLength(5);
    // A late duplicate delivery after completion is also a no-op.
    expect(await extractVersion(deps(), versionId)).toBe("skipped");
    expect(await valuesOf(versionId)).toHaveLength(5);
  });

  it("a stale worker whose lease was taken over commits nothing", async () => {
    const { versionId } = await addDocument();
    const slow = extractVersion(deps(new FakeLlmClient({ delayMs: 1_500 }), 100), versionId);
    await new Promise((resolve) => setTimeout(resolve, 200));

    // The reconciler decides the first worker is dead (staleMs 0: any heartbeat counts as stale).
    const reconciled = await reconcileOnce({ prisma, enqueue: () => Promise.resolve(), staleMs: 0 });
    expect(reconciled.requeued).toEqual([versionId]);
    expect(await extractVersion(deps(), versionId)).toBe("succeeded");

    expect(await slow).toBe("fenced_out");
    expect(await valuesOf(versionId)).toHaveLength(5);
    const outcomes = (await prisma.extractionAttempt.findMany({ where: { versionId }, orderBy: { attemptNumber: "asc" } })).map(
      (attempt) => attempt.outcome,
    );
    expect(outcomes).toEqual(["abandoned", "succeeded"]);
  });

  it("an LLM error leaves the version failed with a message, and a retry then succeeds", async () => {
    const { versionId } = await addDocument();
    expect(await extractVersion(deps(new FakeLlmClient({ failWith: new Error("upstream 503") })), versionId)).toBe("failed");
    const failed = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(failed).toMatchObject({ status: "failed", attemptId: null });
    expect(failed.errorMessage).toContain("upstream 503");
    expect(await prisma.auditEvent.count({ where: { versionId, action: "extraction.failed" } })).toBe(1);
    expect(await valuesOf(versionId)).toHaveLength(0);

    // What POST /documents/:id/retry does.
    await prisma.documentVersion.update({ where: { id: versionId }, data: { status: "queued", attemptCount: 0, errorMessage: null } });
    expect(await extractVersion(deps(), versionId)).toBe("succeeded");
    expect(await statusOf(versionId)).toBe("extracted");
  });

  it("malformed model JSON is a failure that keeps the raw response for debugging", async () => {
    const { versionId } = await addDocument();
    expect(await extractVersion(deps(new FakeLlmClient({ rawOverride: "Sure! Here are the fields:" })), versionId)).toBe("failed");
    const attempt = await prisma.extractionAttempt.findFirstOrThrow({ where: { versionId } });
    expect(attempt).toMatchObject({ outcome: "failed", rawResponse: "Sure! Here are the fields:" });
    expect(attempt.errorMessage).toContain(LlmResponseError.name);
  });

  it("a corrupt PDF is a failure, not a crash", async () => {
    const { versionId } = await addDocument("invoice", "../expected-fields.json");
    expect(await extractVersion(deps(), versionId)).toBe("failed");
    expect(await statusOf(versionId)).toBe("failed");
  });

  it("stores a hallucinated quote as a gap and a field the document lacks as a gap", async () => {
    const { versionId } = await addDocument("market_report", "market-report-excerpt-001.pdf");
    await extractVersion(deps(new FakeLlmClient({ hallucinate: ["vacancy_rate"] })), versionId);
    const values = await valuesOf(versionId);
    expect(values.find((value) => value.fieldKey === "vacancy_rate")).toMatchObject({ value: null, gapReason: "evidence_not_found" });
    expect(values.find((value) => value.fieldKey === "median_household_income")?.gapReason).toMatch(/^not_found/);
  });
});

describe("reconcileOnce", () => {
  it("after a Redis flush: re-enqueues queued work, requeues dead claims, fails after the cap, leaves finished work alone", async () => {
    const done = await addDocument();
    await extractVersion(deps(), done.versionId);
    const doneValue = (await valuesOf(done.versionId))[0];
    if (!doneValue) throw new Error("expected values");
    await prisma.review.create({ data: { valueId: doneValue.id, decision: "approve" } });

    const queued = await addDocument();
    await prisma.$executeRaw`UPDATE document_versions SET created_at = now() - interval '1 minute' WHERE id = CAST(${queued.versionId} AS uuid)`;
    const dead = await addDocument();
    const exhausted = await addDocument();
    const live = await addDocument();
    await prisma.$executeRaw`UPDATE document_versions SET status = 'extracting', attempt_id = ${randomUUID()}, attempt_count = 1, heartbeat_at = now() - interval '5 minutes' WHERE id = CAST(${dead.versionId} AS uuid)`;
    await prisma.$executeRaw`UPDATE document_versions SET status = 'extracting', attempt_id = ${randomUUID()}, attempt_count = 3, heartbeat_at = now() - interval '5 minutes' WHERE id = CAST(${exhausted.versionId} AS uuid)`;
    await prisma.$executeRaw`UPDATE document_versions SET status = 'extracting', attempt_id = ${randomUUID()}, attempt_count = 1, heartbeat_at = now() WHERE id = CAST(${live.versionId} AS uuid)`;

    const enqueued: string[] = [];
    const result = await reconcileOnce({ prisma, enqueue: (id) => Promise.resolve(void enqueued.push(id)) });

    expect(result.requeued).toEqual([dead.versionId]);
    expect(result.failed).toEqual([exhausted.versionId]);
    expect(enqueued.sort()).toEqual([queued.versionId, dead.versionId].sort());
    expect(await statusOf(live.versionId)).toBe("extracting");
    expect(await statusOf(done.versionId)).toBe("extracted");
    expect(await prisma.auditEvent.count({ where: { action: "extraction.abandoned" } })).toBe(2);
    const exhaustedRow = await prisma.documentVersion.findUniqueOrThrow({ where: { id: exhausted.versionId } });
    expect(exhaustedRow.errorMessage).toMatch(/abandoned/i);

    // Everything the reconciler handed back completes; nothing reviewed was touched.
    for (const id of enqueued) expect(await extractVersion(deps(), id)).toBe("succeeded");
    expect(await prisma.review.count({ where: { valueId: doneValue.id } })).toBe(1);
    expect(await valuesOf(done.versionId)).toHaveLength(5);
  });
});

describe("re-extraction and carry-over", () => {
  it("invoice v2: three reviews carry over (correction included), due date and total go back to pending", async () => {
    const { documentId, versionId: v1 } = await addDocument();
    await extractVersion(deps(), v1);
    const reviewer = await prisma.user.create({ data: { id: `u-${randomUUID()}`, name: "User One", email: `${randomUUID()}@lomilabs.ai` } });
    for (const value of await valuesOf(v1)) {
      await prisma.review.create({
        data:
          value.fieldKey === "vendor_name"
            ? { valueId: value.id, decision: "correct", value: "Meridian Office Supplies LLC", note: "title case", reviewerId: reviewer.id }
            : { valueId: value.id, decision: "approve", reviewerId: reviewer.id },
      });
    }

    const v2 = await addVersion(documentId, 2, "invoice-001.v2.pdf");
    expect(await extractVersion(deps(), v2)).toBe("succeeded");
    const values = await valuesOf(v2);
    const carried = values.filter((value) => value.reviews.some((review) => review.carriedFromReviewId !== null));
    const pending = values.filter((value) => value.reviews.length === 0);
    expect(carried.map((value) => value.fieldKey).sort()).toEqual(["invoice_number", "issue_date", "vendor_name"]);
    expect(pending.map((value) => value.fieldKey).sort()).toEqual(["due_date", "total_amount"]);
    expect(values.find((value) => value.fieldKey === "vendor_name")?.reviews[0]).toMatchObject({
      decision: "correct",
      value: "Meridian Office Supplies LLC",
      note: "title case",
    });
    // Changed values link to v1's value so the UI can show what changed.
    const v1Due = (await valuesOf(v1)).find((value) => value.fieldKey === "due_date");
    expect(values.find((value) => value.fieldKey === "due_date")?.previousValueId).toBe(v1Due?.id);
    // A carried-over decision is still attributed to the person who made it.
    expect(carried.every((value) => value.reviews[0]?.reviewerId === reviewer.id)).toBe(true);
    const succeeded = await prisma.auditEvent.findFirstOrThrow({ where: { versionId: v2, action: "extraction.succeeded" } });
    expect(succeeded.details).toMatchObject({ version: 2, carriedOver: 3, baseVersion: 1 });
    // Nothing from v1 was deleted.
    expect(await valuesOf(v1)).toHaveLength(5);
    expect(await prisma.review.count({ where: { extractedValue: { versionId: v1 } } })).toBe(5);
  });

  it("v2 arriving while v1 is still extracting: v2 has no base, so nothing carries; v1 can still finish", async () => {
    const { documentId, versionId: v1 } = await addDocument();
    const slowV1 = extractVersion(deps(new FakeLlmClient({ delayMs: 800 })), v1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const v2 = await addVersion(documentId, 2, "invoice-001.v2.pdf");

    expect(await extractVersion(deps(), v2)).toBe("succeeded");
    const values = await valuesOf(v2);
    expect(values.every((value) => value.previousValueId === null && value.reviews.length === 0)).toBe(true);

    expect(await slowV1).toBe("succeeded");
    expect(await statusOf(v1)).toBe("extracted");
  });
});
