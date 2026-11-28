import { z } from "zod";

export const packageId = "@lomi/contracts" as const;

export const versionStatuses = ["queued", "extracting", "extracted", "failed"] as const;
export type VersionStatus = (typeof versionStatuses)[number];

export const reviewStates = ["pending", "approved", "corrected", "carried_over"] as const;
export type ReviewState = (typeof reviewStates)[number];

export const reviewDecisions = ["approve", "correct"] as const;
export type ReviewDecision = (typeof reviewDecisions)[number];

export const reviewRequestSchema = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("approve"),
  }),
  z.object({
    decision: z.literal("correct"),
    value: z.string().trim().min(1),
    note: z.string().trim().min(1).optional(),
  }),
]);

export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

export interface ProgressCounts {
  pending: number;
  approved: number;
  corrected: number;
  carriedOver: number;
}

/** Who did something. id/email are null when the system acted (seed, worker). */
export interface ActorView {
  id: string | null;
  name: string;
  email: string | null;
}

export interface ReviewView {
  id: string;
  /** For a carried-over review this is the original reviewer. */
  reviewer: ActorView;
  decision: ReviewDecision;
  value: string | null;
  note: string | null;
  carriedFromReviewId: string | null;
  createdAt: string;
}

export interface LinkedValueView {
  id: string;
  versionNumber: number;
  fieldKey: string;
  value: string | null;
  gapReason: string | null;
  evidence: string | null;
  /** [start, end) of the quote in this version's parsedText; null for gaps. */
  evidenceStart: number | null;
  evidenceEnd: number | null;
  warning: string | null;
  reviewState: ReviewState;
  trustedValue: string | null;
  reviews: ReviewView[];
}

export interface ValueView extends LinkedValueView {
  previous: LinkedValueView | null;
}

export interface VersionSummary {
  number: number;
  status: VersionStatus;
}

export interface VersionView {
  id: string;
  number: number;
  status: VersionStatus;
  isCurrent: boolean;
  parsedText: string | null;
  errorMessage: string | null;
  attemptCount: number;
  createdAt: string;
  uploadedBy: ActorView;
}

export interface DocumentDetail {
  id: string;
  type: string;
  title: string;
  createdAt: string;
  currentVersionNumber: number;
  versions: VersionSummary[];
  version: VersionView;
  values: ValueView[];
}

export interface DocumentListItem {
  id: string;
  type: string;
  title: string;
  createdAt: string;
  currentVersionNumber: number;
  status: VersionStatus;
  errorMessage: string | null;
  progress: ProgressCounts;
}

export interface DocumentListResponse {
  documents: DocumentListItem[];
}

export interface UploadResponse {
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

export interface RetryResponse {
  documentId: string;
  version: {
    id: string;
    number: number;
    status: "queued";
  };
}

export interface ReviewResponse {
  value: ValueView;
}

export interface AttemptView {
  id: string;
  attemptNumber: number;
  model: string | null;
  outcome: "running" | "succeeded" | "failed" | "fenced_out" | "abandoned";
  errorMessage: string | null;
  prompt: string | null;
  rawResponse: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AttemptListResponse {
  attempts: AttemptView[];
}

export interface DocumentTypesResponse {
  types: { type: string; fields: { field: string; type: string }[] }[];
}

export const auditActions = [
  "document.uploaded",
  "version.uploaded",
  "value.approved",
  "value.corrected",
  "extraction.retry_requested",
  "extraction.succeeded",
  "extraction.failed",
  "extraction.abandoned",
] as const;
export type AuditAction = (typeof auditActions)[number];

export interface AuditEventView {
  id: string;
  action: AuditAction | string;
  actor: ActorView;
  versionNumber: number | null;
  fieldKey: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface AuditListResponse {
  events: AuditEventView[];
}

export interface ConfigResponse {
  /** Whether extraction attempts (prompts, raw responses) are shown. Off in production. */
  debugPanel: boolean;
}
