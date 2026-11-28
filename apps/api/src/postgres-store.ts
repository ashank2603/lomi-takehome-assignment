import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  ActorView,
  AttemptView,
  AuditEventView,
  DocumentDetail,
  DocumentListItem,
  LinkedValueView,
  ProgressCounts,
  ReviewDecision,
  ReviewRequest,
  ReviewState,
  ReviewView,
  ValueView,
  VersionStatus,
  VersionSummary,
  VersionView,
} from "@lomi/contracts";
import { Prisma, type PrismaClient } from "@lomi/db";
import type {
  AddVersionResult,
  CreateDocumentInput,
  CreatedDocument,
  DocumentStore,
  ExtractionValueInput,
  RetryResult,
  ReviewResult,
  StoreFailure,
} from "./store.js";
import { SYSTEM_SEED, type Actor } from "./actor.js";

type Tx = Prisma.TransactionClient;

/** Appends to the audit trail inside the caller's transaction. */
async function audit(
  tx: Tx,
  actor: Actor,
  action: string,
  refs: { documentId?: string; versionId?: string; valueId?: string },
  details: Record<string, unknown> = {},
): Promise<void> {
  await tx.auditEvent.create({
    data: {
      actorId: actor.id,
      actorLabel: actor.email ? `${actor.name} <${actor.email}>` : actor.name,
      action,
      documentId: refs.documentId ?? null,
      versionId: refs.versionId ?? null,
      valueId: refs.valueId ?? null,
      details: details as Prisma.InputJsonValue,
    },
  });
}

const actorSelect = { select: { id: true, name: true, email: true } } as const;
const reviewerInclude = { reviewer: actorSelect } as const;

const documentDetailInclude = {
  versions: {
    orderBy: { versionNumber: "asc" as const },
    include: {
      uploadedBy: actorSelect,
      values: {
        orderBy: [{ createdAt: "asc" as const }, { fieldKey: "asc" as const }],
        include: {
          reviews: { orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }], include: reviewerInclude },
          previousValue: {
            include: {
              reviews: { orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }], include: reviewerInclude },
              version: { select: { versionNumber: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.DocumentInclude;

type StoredDocument = Prisma.DocumentGetPayload<{ include: typeof documentDetailInclude }>;
type StoredVersion = StoredDocument["versions"][number];
type StoredValue = StoredVersion["values"][number];
type StoredReview = StoredValue["reviews"][number];

const valueViewInclude = {
  reviews: { orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }], include: reviewerInclude },
  version: { select: { versionNumber: true } },
  previousValue: {
    include: {
      reviews: { orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }], include: reviewerInclude },
      version: { select: { versionNumber: true } },
    },
  },
} satisfies Prisma.ExtractedValueInclude;

type ValueWithPrevious = Prisma.ExtractedValueGetPayload<{ include: typeof valueViewInclude }>;

/**
 * Postgres is the system of record. Uploaded PDFs live on disk; the version row
 * stores the path. Extracted values are inserted once and never updated.
 */
export class PostgresDocumentStore implements DocumentStore {
  private readonly pdfDir: string;

  constructor(
    private readonly prisma: PrismaClient,
    pdfDir: string,
  ) {
    this.pdfDir = resolve(pdfDir);
  }

  async createDocument(input: CreateDocumentInput, actor: Actor = SYSTEM_SEED): Promise<CreatedDocument> {
    const documentId = randomUUID();
    const versionId = randomUUID();
    const pdfPath = await this.writePdf(versionId, input.bytes);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.document.create({
          data: {
            id: documentId,
            type: input.type,
            title: input.title,
            versions: {
              create: {
                id: versionId,
                versionNumber: 1,
                status: "queued",
                pdfPath,
                attemptCount: 0,
                uploadedById: actor.id,
              },
            },
          },
        });
        await audit(tx, actor, "document.uploaded", { documentId, versionId }, { title: input.title, type: input.type, version: 1, bytes: input.bytes.length });
      });
    } catch (error) {
      await this.removePdf(pdfPath);
      throw error;
    }
    return {
      document: { id: documentId, type: input.type, title: input.title },
      version: { id: versionId, number: 1, status: "queued" },
    };
  }

  /**
   * Seed seam: creates a document under a fixed id with version 1, once.
   * Returns the new version id, or null when the document already exists.
   */
  async seedDocument(input: CreateDocumentInput & { id: string }): Promise<string | null> {
    const existing = await this.prisma.document.findUnique({ where: { id: input.id }, select: { id: true } });
    if (existing) return null;

    const versionId = randomUUID();
    const pdfPath = await this.writePdf(versionId, input.bytes);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.document.create({
          data: {
            id: input.id,
            type: input.type,
            title: input.title,
            versions: {
              create: { id: versionId, versionNumber: 1, status: "queued", pdfPath, attemptCount: 0 },
            },
          },
        });
        await audit(tx, SYSTEM_SEED, "document.uploaded", { documentId: input.id, versionId }, { title: input.title, type: input.type, version: 1, seed: true });
      });
      return versionId;
    } catch (error) {
      await this.removePdf(pdfPath);
      // Another API instance seeded it first.
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async addVersion(documentId: string, bytes: Buffer, actor: Actor = SYSTEM_SEED): Promise<AddVersionResult> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: { id: true, type: true, title: true },
    });
    if (!document) return failure(404, "not_found", "Document not found");

    const versionId = randomUUID();
    const pdfPath = await this.writePdf(versionId, bytes);
    try {
      const versionNumber = await this.insertNextVersion(documentId, versionId, pdfPath, actor);
      return {
        ok: true,
        document: { id: document.id, type: document.type, title: document.title },
        version: { id: versionId, number: versionNumber, status: "queued" },
      };
    } catch (error) {
      await this.removePdf(pdfPath);
      throw error;
    }
  }

  async listDocuments(): Promise<DocumentListItem[]> {
    const documents = await this.prisma.document.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        versions: {
          orderBy: { versionNumber: "desc" },
          take: 1,
          include: {
            values: {
              include: {
                reviews: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
              },
            },
          },
        },
      },
    });

    return documents.map((document) => {
      const current = document.versions[0];
      if (!current) throw new Error(`Document ${document.id} has no versions`);
      return {
        id: document.id,
        type: document.type,
        title: document.title,
        createdAt: document.createdAt.toISOString(),
        currentVersionNumber: current.versionNumber,
        status: asVersionStatus(current.status),
        errorMessage: current.errorMessage,
        progress: progressOf(current.values),
      };
    });
  }

  async getDocument(
    documentId: string,
    versionNumber?: number,
  ): Promise<DocumentDetail | "missing_document" | "missing_version"> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: documentDetailInclude,
    });
    if (!document) return "missing_document";
    const current = document.versions[document.versions.length - 1];
    if (!current) throw new Error(`Document ${document.id} has no versions`);
    const version =
      versionNumber === undefined
        ? current
        : document.versions.find((candidate) => candidate.versionNumber === versionNumber);
    if (!version) return "missing_version";
    return this.toDetail(document, version, current);
  }

  async getProgress(documentId: string): Promise<ProgressCounts | null> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: {
        versions: {
          orderBy: { versionNumber: "desc" },
          take: 1,
          include: {
            values: {
              include: { reviews: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
            },
          },
        },
      },
    });
    if (!document) return null;
    const current = document.versions[0];
    if (!current) throw new Error(`Document ${document.id} has no versions`);
    return progressOf(current.values);
  }

  async reviewValue(valueId: string, review: ReviewRequest, actor: Actor = SYSTEM_SEED): Promise<ReviewResult> {
    if (!isUuid(valueId)) return failure(404, "not_found", "Value not found");
    const value = await this.prisma.extractedValue.findUnique({
      where: { id: valueId },
      include: { version: true },
    });
    if (!value) return failure(404, "not_found", "Value not found");

    const current = await this.prisma.documentVersion.findFirst({
      where: { documentId: value.version.documentId },
      orderBy: { versionNumber: "desc" },
    });
    if (!current || current.id !== value.versionId) {
      return failure(409, "conflict", "Only the current version can be reviewed");
    }
    if (value.version.status !== "extracted") {
      return failure(409, "conflict", "Values can be reviewed once extraction has finished");
    }

    const fields = reviewFields(review);
    await this.prisma.$transaction(async (tx) => {
      const created = await tx.review.create({
        data: {
          valueId: value.id,
          decision: review.decision,
          value: fields.value,
          note: fields.note,
          carriedFromReviewId: null,
          reviewerId: actor.id,
        },
      });
      await audit(
        tx,
        actor,
        review.decision === "approve" ? "value.approved" : "value.corrected",
        { documentId: value.version.documentId, versionId: value.versionId, valueId: value.id },
        { reviewId: created.id, fieldKey: value.fieldKey, extracted: value.value, corrected: fields.value, note: fields.note },
      );
    });

    return { ok: true, value: await this.loadValueView(value.id) };
  }

  async retry(documentId: string, actor: Actor = SYSTEM_SEED): Promise<RetryResult> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: { id: true },
    });
    if (!document) return failure(404, "not_found", "Document not found");

    const current = await this.prisma.documentVersion.findFirst({
      where: { documentId },
      orderBy: { versionNumber: "desc" },
    });
    if (!current) throw new Error(`Document ${documentId} has no versions`);
    if (current.status !== "failed") {
      return failure(409, "conflict", "Only a failed version can be retried");
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.documentVersion.updateMany({
        where: { id: current.id, status: "failed" },
        data: {
          status: "queued",
          errorMessage: null,
          attemptCount: 0,
          attemptId: null,
          heartbeatAt: null,
        },
      });
      if (result.count === 1) {
        await audit(tx, actor, "extraction.retry_requested", { documentId, versionId: current.id }, {
          version: current.versionNumber,
          previousError: current.errorMessage,
        });
      }
      return result;
    });
    if (updated.count !== 1) {
      return failure(409, "conflict", "Only a failed version can be retried");
    }

    return {
      ok: true,
      documentId,
      version: { id: current.id, number: current.versionNumber, status: "queued" },
    };
  }

  async listAudit(documentId: string): Promise<AuditEventView[] | null> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: { versions: { select: { id: true, versionNumber: true, values: { select: { id: true, fieldKey: true } } } } },
    });
    if (!document) return null;
    const versionNumbers = new Map(document.versions.map((version) => [version.id, version.versionNumber]));
    const fieldKeys = new Map(document.versions.flatMap((version) => version.values.map((value) => [value.id, value.fieldKey] as const)));
    const events = await this.prisma.auditEvent.findMany({
      where: { documentId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { actor: actorSelect },
      take: 500,
    });
    return events.map((event) => ({
      id: event.id,
      action: event.action,
      actor: event.actor ? toActor(event.actor) : { id: null, name: event.actorLabel, email: null },
      versionNumber: event.versionId ? (versionNumbers.get(event.versionId) ?? null) : null,
      fieldKey: event.valueId ? (fieldKeys.get(event.valueId) ?? null) : null,
      details: (event.details ?? {}) as Record<string, unknown>,
      createdAt: event.createdAt.toISOString(),
    }));
  }

  private async fileSize(path: string): Promise<number | null> {
    try {
      return (await stat(path)).size;
    } catch {
      return null;
    }
  }

  async listAttempts(documentId: string, versionNumber: number): Promise<AttemptView[] | null> {
    const version = await this.prisma.documentVersion.findUnique({
      where: { documentId_versionNumber: { documentId, versionNumber } },
      include: { attempts: { orderBy: [{ attemptNumber: "asc" }, { createdAt: "asc" }] } },
    });
    if (!version) return null;
    return version.attempts.map((attempt) => ({
      id: attempt.id,
      attemptNumber: attempt.attemptNumber,
      model: attempt.model,
      outcome: attempt.outcome,
      errorMessage: attempt.errorMessage,
      prompt: attempt.prompt,
      rawResponse: attempt.rawResponse,
      createdAt: attempt.createdAt.toISOString(),
      finishedAt: attempt.finishedAt?.toISOString() ?? null,
    }));
  }

  /**
   * Test seam only: writes a finished extraction without the worker's fencing.
   * The worker commits through its own fenced transaction. Existing value rows are left
   * untouched (`ON CONFLICT DO NOTHING`). The table also rejects updates.
   */
  async saveExtraction(versionId: string, parsedText: string, fields: ExtractionValueInput[]): Promise<void> {
    const seen = new Set<string>();
    for (const field of fields) {
      if (seen.has(field.fieldKey)) {
        throw new Error(`Duplicate field ${field.fieldKey} on version ${versionId}`);
      }
      seen.add(field.fieldKey);
    }

    const version = await this.prisma.documentVersion.findUnique({
      where: { id: versionId },
      select: { id: true },
    });
    if (!version) throw new Error(`Unknown version ${versionId}`);

    const base = Date.now();
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.documentVersion.updateMany({
        where: { id: versionId },
        data: {
          parsedText,
          status: "extracted",
          errorMessage: null,
          attemptId: null,
          heartbeatAt: null,
          extractedAt: new Date(),
        },
      });
      if (updated.count !== 1) throw new Error(`Unknown version ${versionId}`);

      for (const [index, field] of fields.entries()) {
        const inserted = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO extracted_values (
            id,
            version_id,
            field_key,
            value,
            gap_reason,
            evidence,
            warning,
            previous_value_id,
            created_at
          )
          VALUES (
            gen_random_uuid(),
            CAST(${versionId} AS uuid),
            ${field.fieldKey},
            ${field.value},
            ${field.gapReason},
            ${field.evidence},
            ${field.warning ?? null},
            CAST(${field.previousValueId ?? null} AS uuid),
            ${new Date(base + index)}
          )
          ON CONFLICT (version_id, field_key) DO NOTHING
          RETURNING id::text AS id
        `;
        const valueId = inserted[0]?.id;
        if (valueId === undefined) continue;

        for (const [reviewIndex, review] of (field.reviews ?? []).entries()) {
          await tx.review.create({
            data: {
              valueId,
              decision: review.decision,
              value: review.value,
              note: review.note,
              carriedFromReviewId: review.carriedFromReviewId,
              createdAt: new Date(base + index * 1000 + reviewIndex + 1),
            },
          });
        }
      }
    });
  }

  async setStatus(versionId: string, status: VersionStatus, errorMessage: string | null = null): Promise<void> {
    const updated = await this.prisma.documentVersion.updateMany({
      where: { id: versionId },
      data: { status, errorMessage },
    });
    if (updated.count !== 1) throw new Error(`Unknown version ${versionId}`);
  }

  async pdfBytes(versionId: string): Promise<Buffer | null> {
    const version = await this.prisma.documentVersion.findUnique({
      where: { id: versionId },
      select: { pdfPath: true },
    });
    if (!version) return null;
    try {
      return await readFile(version.pdfPath);
    } catch (error) {
      if (isNodeError(error, "ENOENT")) return null;
      throw error;
    }
  }

  private async insertNextVersion(documentId: string, versionId: string, pdfPath: string, actor: Actor): Promise<number> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const latest = await tx.documentVersion.findFirst({
            where: { documentId },
            orderBy: { versionNumber: "desc" },
            select: { versionNumber: true },
          });
          const versionNumber = (latest?.versionNumber ?? 0) + 1;
          await tx.documentVersion.create({
            data: {
              id: versionId,
              documentId,
              versionNumber,
              status: "queued",
              pdfPath,
              attemptCount: 0,
              uploadedById: actor.id,
            },
          });
          await audit(tx, actor, "version.uploaded", { documentId, versionId }, { version: versionNumber, bytes: (await this.fileSize(pdfPath)) });
          return versionNumber;
        });
      } catch (error) {
        if (!isUniqueViolation(error) || attempt === 2) throw error;
      }
    }
    throw new Error(`Could not allocate a version for ${documentId}`);
  }

  private async loadValueView(valueId: string): Promise<ValueView> {
    const value = await this.prisma.extractedValue.findUnique({
      where: { id: valueId },
      include: valueViewInclude,
    });
    if (!value) throw new Error(`Value ${valueId} disappeared after review`);
    return toValueView(value, value.version.versionNumber);
  }

  private toDetail(document: StoredDocument, version: StoredVersion, current: StoredVersion): DocumentDetail {
    const versions: VersionSummary[] = document.versions.map((stored) => ({
      number: stored.versionNumber,
      status: asVersionStatus(stored.status),
    }));
    return {
      id: document.id,
      type: document.type,
      title: document.title,
      createdAt: document.createdAt.toISOString(),
      currentVersionNumber: current.versionNumber,
      versions,
      version: toVersionView(version, current.id),
      values: version.values.map((value) => toValueView(value, version.versionNumber)),
    };
  }

  private async writePdf(versionId: string, bytes: Buffer): Promise<string> {
    await mkdir(this.pdfDir, { recursive: true });
    const pdfPath = join(this.pdfDir, `${versionId}.pdf`);
    await writeFile(pdfPath, bytes);
    return pdfPath;
  }

  private async removePdf(pdfPath: string): Promise<void> {
    await rm(pdfPath, { force: true });
  }
}

function toVersionView(version: StoredVersion, currentId: string): VersionView {
  return {
    id: version.id,
    number: version.versionNumber,
    status: asVersionStatus(version.status),
    isCurrent: version.id === currentId,
    parsedText: version.parsedText,
    errorMessage: version.errorMessage,
    attemptCount: version.attemptCount,
    createdAt: version.createdAt.toISOString(),
    uploadedBy: version.uploadedBy ? toActor(version.uploadedBy) : { id: null, name: "System (seed)", email: null },
  };
}

function toValueView(value: StoredValue | ValueWithPrevious, versionNumber: number): ValueView {
  const previous = value.previousValue;
  return {
    ...toLinkedValue(value, versionNumber),
    previous: previous ? toLinkedValue(previous, previous.version.versionNumber) : null,
  };
}

function toLinkedValue(
  value: {
    id: string;
    fieldKey: string;
    value: string | null;
    gapReason: string | null;
    evidence: string | null;
    evidenceStart: number | null;
    evidenceEnd: number | null;
    warning: string | null;
    reviews: readonly StoredReview[];
  },
  versionNumber: number,
): LinkedValueView {
  return {
    id: value.id,
    versionNumber,
    fieldKey: value.fieldKey,
    value: value.value,
    gapReason: value.gapReason,
    evidence: value.evidence,
    evidenceStart: value.evidenceStart,
    evidenceEnd: value.evidenceEnd,
    warning: value.warning,
    reviewState: derivedReviewState(value.reviews),
    trustedValue: trustedValue(value.value, value.reviews),
    reviews: value.reviews.map(toReviewView),
  };
}

const UNKNOWN_REVIEWER: ActorView = { id: null, name: "Unknown reviewer", email: null };

function toActor(user: { id: string; name: string; email: string }): ActorView {
  return { id: user.id, name: user.name, email: user.email };
}

function toReviewView(review: StoredReview): ReviewView {
  return {
    id: review.id,
    reviewer: review.reviewer ? toActor(review.reviewer) : UNKNOWN_REVIEWER,
    decision: review.decision,
    value: review.value,
    note: review.note,
    carriedFromReviewId: review.carriedFromReviewId,
    createdAt: review.createdAt.toISOString(),
  };
}

function derivedReviewState(
  reviews: readonly { carriedFromReviewId: string | null; decision: ReviewDecision }[],
): ReviewState {
  const latest = reviews[reviews.length - 1];
  if (!latest) return "pending";
  if (latest.carriedFromReviewId !== null) return "carried_over";
  if (latest.decision === "approve") return "approved";
  return "corrected";
}

function trustedValue(
  extracted: string | null,
  reviews: readonly { decision: ReviewDecision; value: string | null }[],
): string | null {
  const latest = reviews[reviews.length - 1];
  if (latest?.decision === "correct") return latest.value;
  return extracted;
}

function progressOf(
  values: readonly { reviews: readonly { carriedFromReviewId: string | null; decision: ReviewDecision }[] }[],
): ProgressCounts {
  const counts: ProgressCounts = { pending: 0, approved: 0, corrected: 0, carriedOver: 0 };
  for (const value of values) {
    const state = derivedReviewState(value.reviews);
    switch (state) {
      case "pending":
        counts.pending += 1;
        break;
      case "approved":
        counts.approved += 1;
        break;
      case "corrected":
        counts.corrected += 1;
        break;
      case "carried_over":
        counts.carriedOver += 1;
        break;
      default: {
        const unexpected: never = state;
        throw new Error(`Unexpected review state ${String(unexpected)}`);
      }
    }
  }
  return counts;
}

function reviewFields(review: ReviewRequest): { value: string | null; note: string | null } {
  if (review.decision === "correct") {
    return { value: review.value, note: review.note ?? null };
  }
  return { value: null, note: null };
}

function asVersionStatus(status: string): VersionStatus {
  switch (status) {
    case "queued":
    case "extracting":
    case "extracted":
    case "failed":
      return status;
    default:
      throw new Error(`Unexpected version status ${status}`);
  }
}

function failure(statusCode: 404 | 409, errorCode: StoreFailure["errorCode"], message: string): StoreFailure {
  return { ok: false, statusCode, errorCode, message };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function isNodeError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
