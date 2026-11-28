export type ReviewDecision = "approve" | "correct";
export type ReviewState = "pending" | "approved" | "corrected" | "carried_over";

export interface ReviewLike {
  decision: ReviewDecision;
  value: string | null;
  carriedFromReviewId: string | null;
}

export interface ProgressCounts {
  pending: number;
  approved: number;
  corrected: number;
  carriedOver: number;
}

/** Reviews must be ordered oldest first. The latest one decides the state. */
export function deriveReviewState(reviews: readonly ReviewLike[]): ReviewState {
  const latest = reviews[reviews.length - 1];
  if (!latest) return "pending";
  if (latest.carriedFromReviewId !== null) return "carried_over";
  return latest.decision === "approve" ? "approved" : "corrected";
}

/** The value a downstream consumer should trust: the latest correction, else the extraction. */
export function trustedValue(extracted: string | null, reviews: readonly ReviewLike[]): string | null {
  const latest = reviews[reviews.length - 1];
  return latest?.decision === "correct" ? latest.value : extracted;
}

export function computeProgress(values: readonly { reviews: readonly ReviewLike[] }[]): ProgressCounts {
  const counts: ProgressCounts = { pending: 0, approved: 0, corrected: 0, carriedOver: 0 };
  for (const value of values) {
    const state = deriveReviewState(value.reviews);
    if (state === "pending") counts.pending += 1;
    else if (state === "approved") counts.approved += 1;
    else if (state === "corrected") counts.corrected += 1;
    else counts.carriedOver += 1;
  }
  return counts;
}
