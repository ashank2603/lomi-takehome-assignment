import { randomUUID } from "node:crypto";
import type {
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

export interface CreateDocumentInput {
  type: string;
  title: string;
  bytes: Buffer;
}

export interface CreatedDocument {
  document: {
    id: string;
    type: string;
    title: string;
  };
  version: {
    id: string;
    number: number;
    status: "queued";
  };
}

export interface ExtractionReviewInput {
  decision: ReviewDecision;
  value: string | null;
  note: string | null;
  carriedFromReviewId: string | null;
}

export interface ExtractionValueInput {
  fieldKey: string;
  value: string | null;
  evidence: string | null;
  gapReason: string | null;
  previousValueId?: string | null;
  reviewState?: ReviewState;
  reviews?: ExtractionReviewInput[];
}

export type StoreFailure = {
  ok: false;
  statusCode: 404 | 409;
  errorCode: "not_found" | "conflict";
  message: string;
};

export type AddVersionResult =
  | {
      ok: true;
      document: { id: string; type: string; title: string };
      version: { id: string; number: number; status: "queued" };
    }
  | StoreFailure;

export type ReviewResult = { ok: true; value: ValueView } | StoreFailure;

export type RetryResult =
  | {
      ok: true;
      documentId: string;
      version: { id: string; number: number; status: "queued" };
    }
  | StoreFailure;

export interface DocumentStore {
  createDocument(input: CreateDocumentInput): CreatedDocument;
  addVersion(documentId: string, bytes: Buffer): AddVersionResult;
  listDocuments(): DocumentListItem[];
  getDocument(documentId: string, versionNumber?: number): DocumentDetail | "missing_document" | "missing_version";
  getProgress(documentId: string): ProgressCounts | null;
  reviewValue(valueId: string, review: ReviewRequest): ReviewResult;
  retry(documentId: string): RetryResult;
}

interface StoredDocument {
  id: string;
  type: string;
  title: string;
  createdAt: string;
  createdSeq: number;
}

interface StoredVersion {
  id: string;
  documentId: string;
  number: number;
  status: VersionStatus;
  pdfBytes: Buffer;
  parsedText: string | null;
  errorMessage: string | null;
  attemptCount: number;
  createdAt: string;
}

interface StoredValue {
  id: string;
  versionId: string;
  fieldKey: string;
  value: string | null;
  gapReason: string | null;
  evidence: string | null;
  reviewState: ReviewState;
  previousValueId: string | null;
}

interface StoredReview {
  id: string;
  valueId: string;
  decision: ReviewDecision;
  value: string | null;
  note: string | null;
  carriedFromReviewId: string | null;
  createdAt: string;
}

/**
 * Process-local stand-in for Postgres. An upload stores the PDF and a
 * `queued` version, then returns. This process does not parse or call an LLM.
 */
export class MemoryDocumentStore implements DocumentStore {
  private readonly documents = new Map<string, StoredDocument>();
  private readonly versions = new Map<string, StoredVersion>();
  private readonly versionIdsByDocument = new Map<string, string[]>();
  private readonly values = new Map<string, StoredValue>();
  private readonly reviewsByValue = new Map<string, StoredReview[]>();
  private createdSeq = 0;

  createDocument(input: CreateDocumentInput): CreatedDocument {
    const documentId = randomUUID();
    const document: StoredDocument = {
      id: documentId,
      type: input.type,
      title: input.title,
      createdAt: new Date().toISOString(),
      createdSeq: this.createdSeq++,
    };
    this.documents.set(documentId, document);
    const version = this.insertVersion(documentId, Buffer.from(input.bytes));
    return {
      document: { id: document.id, type: document.type, title: document.title },
      version: { id: version.id, number: version.number, status: "queued" },
    };
  }

  addVersion(documentId: string, bytes: Buffer): AddVersionResult {
    const document = this.documents.get(documentId);
    if (!document) {
      return { ok: false, statusCode: 404, errorCode: "not_found", message: "Document not found" };
    }
    const version = this.insertVersion(documentId, Buffer.from(bytes));
    return {
      ok: true,
      document: { id: document.id, type: document.type, title: document.title },
      version: { id: version.id, number: version.number, status: "queued" },
    };
  }

  listDocuments(): DocumentListItem[] {
    return [...this.documents.values()]
      .sort((left, right) => right.createdSeq - left.createdSeq)
      .map((document) => {
        const current = this.currentVersion(document.id);
        return {
          id: document.id,
          type: document.type,
          title: document.title,
          createdAt: document.createdAt,
          currentVersionNumber: current.number,
          status: current.status,
          errorMessage: current.errorMessage,
          progress: progressOf(this.valuesFor(current.id)),
        };
      });
  }

  getDocument(
    documentId: string,
    versionNumber?: number,
  ): DocumentDetail | "missing_document" | "missing_version" {
    const document = this.documents.get(documentId);
    if (!document) return "missing_document";
    const current = this.currentVersion(document.id);
    const version =
      versionNumber === undefined ? current : this.versionByNumber(document.id, versionNumber);
    if (!version) return "missing_version";
    return this.toDetail(document, version, current);
  }

  getProgress(documentId: string): ProgressCounts | null {
    const document = this.documents.get(documentId);
    if (!document) return null;
    return progressOf(this.valuesFor(this.currentVersion(document.id).id));
  }

  reviewValue(valueId: string, review: ReviewRequest): ReviewResult {
    const value = this.values.get(valueId);
    if (!value) {
      return { ok: false, statusCode: 404, errorCode: "not_found", message: "Value not found" };
    }
    const version = this.versions.get(value.versionId);
    if (!version) {
      return { ok: false, statusCode: 404, errorCode: "not_found", message: "Value not found" };
    }
    const current = this.currentVersion(version.documentId);
    if (version.id !== current.id) {
      return {
        ok: false,
        statusCode: 409,
        errorCode: "conflict",
        message: "Only the current version can be reviewed",
      };
    }
    if (version.status !== "extracted") {
      return {
        ok: false,
        statusCode: 409,
        errorCode: "conflict",
        message: "Values can be reviewed once extraction has finished",
      };
    }

    const record: StoredReview = {
      id: randomUUID(),
      valueId: value.id,
      decision: review.decision,
      value: review.decision === "correct" ? review.value : null,
      note: review.decision === "correct" ? (review.note ?? null) : null,
      carriedFromReviewId: null,
      createdAt: new Date().toISOString(),
    };
    const reviews = this.reviewsByValue.get(value.id) ?? [];
    reviews.push(record);
    this.reviewsByValue.set(value.id, reviews);
    value.reviewState = review.decision === "approve" ? "approved" : "corrected";

    return { ok: true, value: this.toValueView(value) };
  }

  retry(documentId: string): RetryResult {
    const document = this.documents.get(documentId);
    if (!document) {
      return { ok: false, statusCode: 404, errorCode: "not_found", message: "Document not found" };
    }
    const version = this.currentVersion(document.id);
    if (version.status !== "failed") {
      return {
        ok: false,
        statusCode: 409,
        errorCode: "conflict",
        message: "Only a failed version can be retried",
      };
    }
    version.status = "queued";
    version.errorMessage = null;
    version.attemptCount = 0;
    return {
      ok: true,
      documentId: document.id,
      version: { id: version.id, number: version.number, status: "queued" },
    };
  }

  /**
   * Worker seam. A second save updates each field in place. A field that
   * already has a review is left untouched, including that review.
   */
  saveExtraction(versionId: string, parsedText: string, fields: ExtractionValueInput[]): void {
    const version = this.versions.get(versionId);
    if (!version) throw new Error(`Unknown version ${versionId}`);

    const seen = new Set<string>();
    for (const field of fields) {
      if (seen.has(field.fieldKey)) {
        throw new Error(`Duplicate field ${field.fieldKey} on version ${versionId}`);
      }
      seen.add(field.fieldKey);
    }

    version.parsedText = parsedText;
    version.status = "extracted";
    version.errorMessage = null;

    for (const field of fields) {
      const existing = this.valueByKey(versionId, field.fieldKey);
      if (existing) {
        if ((this.reviewsByValue.get(existing.id) ?? []).length > 0) continue;
        existing.value = field.value;
        existing.evidence = field.evidence;
        existing.gapReason = field.gapReason;
        existing.previousValueId = field.previousValueId ?? null;
        existing.reviewState = field.reviewState ?? "pending";
        continue;
      }

      const value: StoredValue = {
        id: randomUUID(),
        versionId,
        fieldKey: field.fieldKey,
        value: field.value,
        gapReason: field.gapReason,
        evidence: field.evidence,
        reviewState: field.reviewState ?? "pending",
        previousValueId: field.previousValueId ?? null,
      };
      this.values.set(value.id, value);
      for (const review of field.reviews ?? []) {
        const reviews = this.reviewsByValue.get(value.id) ?? [];
        reviews.push({
          id: randomUUID(),
          valueId: value.id,
          decision: review.decision,
          value: review.value,
          note: review.note,
          carriedFromReviewId: review.carriedFromReviewId,
          createdAt: new Date().toISOString(),
        });
        this.reviewsByValue.set(value.id, reviews);
      }
    }
  }

  setStatus(versionId: string, status: VersionStatus, errorMessage: string | null = null): void {
    const version = this.versions.get(versionId);
    if (!version) throw new Error(`Unknown version ${versionId}`);
    version.status = status;
    version.errorMessage = errorMessage;
  }

  pdfBytes(versionId: string): Buffer | null {
    return this.versions.get(versionId)?.pdfBytes ?? null;
  }

  private insertVersion(documentId: string, bytes: Buffer): StoredVersion {
    const existing = this.versionIdsByDocument.get(documentId) ?? [];
    const number = existing.length + 1;
    const version: StoredVersion = {
      id: randomUUID(),
      documentId,
      number,
      status: "queued",
      pdfBytes: bytes,
      parsedText: null,
      errorMessage: null,
      attemptCount: 0,
      createdAt: new Date().toISOString(),
    };
    this.versions.set(version.id, version);
    existing.push(version.id);
    this.versionIdsByDocument.set(documentId, existing);
    return version;
  }

  private currentVersion(documentId: string): StoredVersion {
    const ids = this.versionIdsByDocument.get(documentId);
    const id = ids?.[ids.length - 1];
    const version = id ? this.versions.get(id) : undefined;
    if (!version) throw new Error(`Document ${documentId} has no versions`);
    return version;
  }

  private versionByNumber(documentId: string, number: number): StoredVersion | undefined {
    const ids = this.versionIdsByDocument.get(documentId) ?? [];
    for (const id of ids) {
      const version = this.versions.get(id);
      if (version?.number === number) return version;
    }
    return undefined;
  }

  private valuesFor(versionId: string): StoredValue[] {
    const values: StoredValue[] = [];
    for (const value of this.values.values()) {
      if (value.versionId === versionId) values.push(value);
    }
    return values;
  }

  private valueByKey(versionId: string, fieldKey: string): StoredValue | undefined {
    for (const value of this.values.values()) {
      if (value.versionId === versionId && value.fieldKey === fieldKey) return value;
    }
    return undefined;
  }

  private toDetail(document: StoredDocument, version: StoredVersion, current: StoredVersion): DocumentDetail {
    const versions: VersionSummary[] = (this.versionIdsByDocument.get(document.id) ?? []).flatMap((id) => {
      const stored = this.versions.get(id);
      return stored ? [{ number: stored.number, status: stored.status }] : [];
    });
    return {
      id: document.id,
      type: document.type,
      title: document.title,
      createdAt: document.createdAt,
      currentVersionNumber: current.number,
      versions,
      version: this.toVersionView(version, current),
      values: this.valuesFor(version.id).map((value) => this.toValueView(value)),
    };
  }

  private toVersionView(version: StoredVersion, current: StoredVersion): VersionView {
    return {
      id: version.id,
      number: version.number,
      status: version.status,
      isCurrent: version.id === current.id,
      parsedText: version.parsedText,
      errorMessage: version.errorMessage,
      attemptCount: version.attemptCount,
      createdAt: version.createdAt,
    };
  }

  private toValueView(value: StoredValue): ValueView {
    const previous = value.previousValueId ? this.values.get(value.previousValueId) : undefined;
    return {
      ...this.toLinkedValue(value),
      previous: previous ? this.toLinkedValue(previous) : null,
    };
  }

  private toLinkedValue(value: StoredValue): LinkedValueView {
    const version = this.versions.get(value.versionId);
    const reviews = this.reviewsByValue.get(value.id) ?? [];
    return {
      id: value.id,
      versionNumber: version?.number ?? 0,
      fieldKey: value.fieldKey,
      value: value.value,
      gapReason: value.gapReason,
      evidence: value.evidence,
      reviewState: value.reviewState,
      trustedValue: trustedValue(value.value, reviews),
      reviews: reviews.map(toReviewView),
    };
  }
}

function trustedValue(extracted: string | null, reviews: readonly StoredReview[]): string | null {
  const latest = reviews[reviews.length - 1];
  if (latest?.decision === "correct") return latest.value;
  return extracted;
}

function toReviewView(review: StoredReview): ReviewView {
  return {
    id: review.id,
    decision: review.decision,
    value: review.value,
    note: review.note,
    carriedFromReviewId: review.carriedFromReviewId,
    createdAt: review.createdAt,
  };
}

function progressOf(values: readonly StoredValue[]): ProgressCounts {
  const counts: ProgressCounts = { pending: 0, approved: 0, corrected: 0, carriedOver: 0 };
  for (const value of values) {
    switch (value.reviewState) {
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
        const unexpected: never = value.reviewState;
        throw new Error(`Unexpected review state ${String(unexpected)}`);
      }
    }
  }
  return counts;
}
