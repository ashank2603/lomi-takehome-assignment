import { normalize } from "./normalize.js";
import type { ReviewDecision } from "./review-state.js";

export interface PreviousValue {
  id: string;
  fieldKey: string;
  value: string | null;
  evidence: string | null;
  /** Oldest first; only the latest is carried. */
  reviews: readonly { id: string; decision: ReviewDecision; value: string | null; note: string | null }[];
}

export interface NewValue {
  fieldKey: string;
  value: string | null;
  evidence: string | null;
}

export interface CarriedReview {
  decision: ReviewDecision;
  value: string | null;
  note: string | null;
  carriedFromReviewId: string;
}

export type CarryKind = "new" | "unchanged" | "changed";

export interface CarryDecision {
  kind: CarryKind;
  previousValueId: string | null;
  carriedReview: CarriedReview | null;
}

/**
 * Decides whether a field's review survives a new version.
 *
 * A field is unchanged when BOTH hold:
 *  1. the previous version's evidence quote (normalized) still occurs in the new
 *     version's text — position-independent, so text moving around does not count
 *     as a change, while an edited line makes the old quote disappear;
 *  2. the new extracted value equals the previous one (normalized) — so a short
 *     quote that happens to survive elsewhere cannot carry a review onto a
 *     different value.
 *
 * Condition 1 compares the OLD quote with the NEW text rather than old quote with
 * new quote, so the model citing the same line slightly differently between runs
 * does not drop a good review.
 *
 * Gaps never carry: there is no evidence to compare. Unchanged fields that were
 * never reviewed stay pending; there is nothing to copy.
 */
export function decideCarryOver(
  previous: PreviousValue | undefined,
  next: NewValue,
  newTextNormalized: string,
): CarryDecision {
  if (!previous) return { kind: "new", previousValueId: null, carriedReview: null };

  const changed: CarryDecision = { kind: "changed", previousValueId: previous.id, carriedReview: null };
  if (previous.value === null || previous.evidence === null) return changed;
  if (next.value === null || next.evidence === null) return changed;

  const quoteSurvives = newTextNormalized.includes(normalize(previous.evidence));
  const sameValue = normalize(next.value) === normalize(previous.value);
  if (!quoteSurvives || !sameValue) return changed;

  const latest = previous.reviews[previous.reviews.length - 1];
  return {
    kind: "unchanged",
    previousValueId: previous.id,
    carriedReview: latest
      ? { decision: latest.decision, value: latest.value, note: latest.note, carriedFromReviewId: latest.id }
      : null,
  };
}
