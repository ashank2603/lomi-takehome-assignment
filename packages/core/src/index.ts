export const packageId = "@lomi/core" as const;

export { normalize, normalizeWithMap, type NormalizedText } from "./normalize.js";
export {
  MIN_EVIDENCE_LENGTH,
  parseDate,
  parseNumber,
  validateEvidence,
  valueWarning,
  type EvidenceCheck,
  type FieldType,
} from "./evidence.js";
export {
  decideCarryOver,
  type CarriedReview,
  type CarryDecision,
  type CarryKind,
  type NewValue,
  type PreviousValue,
} from "./carry-over.js";
export {
  computeProgress,
  deriveReviewState,
  trustedValue,
  type ProgressCounts,
  type ReviewDecision,
  type ReviewLike,
  type ReviewState,
} from "./review-state.js";
export { decideStaleExtraction, extractionTiming, type StaleAction } from "./reconcile.js";
