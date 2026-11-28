import type { Actor } from "./actor.js";
import type {
  AttemptView,
  AuditEventView,
  DocumentDetail,
  DocumentListItem,
  ProgressCounts,
  ReviewDecision,
  ReviewRequest,
  ValueView,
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
  warning?: string | null;
  previousValueId?: string | null;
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
  createDocument(input: CreateDocumentInput, actor: Actor): Promise<CreatedDocument>;
  addVersion(documentId: string, bytes: Buffer, actor: Actor): Promise<AddVersionResult>;
  listDocuments(): Promise<DocumentListItem[]>;
  getDocument(
    documentId: string,
    versionNumber?: number,
  ): Promise<DocumentDetail | "missing_document" | "missing_version">;
  getProgress(documentId: string): Promise<ProgressCounts | null>;
  reviewValue(valueId: string, review: ReviewRequest, actor: Actor): Promise<ReviewResult>;
  retry(documentId: string, actor: Actor): Promise<RetryResult>;
  listAudit(documentId: string): Promise<AuditEventView[] | null>;
  listAttempts(documentId: string, versionNumber: number): Promise<AttemptView[] | null>;
}
