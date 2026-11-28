import type { ReviewView, ValueView } from "@lomi/contracts";

export const humanize = (key: string) => key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export function gapText(reason: string | null): string {
  if (!reason) return "No value";
  if (reason.startsWith("not_found:")) return `Not stated in the document — ${reason.slice("not_found:".length).trim()}`;
  switch (reason) {
    case "evidence_not_found":
      return "The model's quote does not appear in this version's text, so its value was discarded (possible hallucination).";
    case "evidence_too_short":
      return "The model's quote was too short to verify, so its value was discarded.";
    case "evidence_missing":
      return "The model gave a value without a quote, so it was discarded.";
    case "model_omitted_field":
      return "The model did not return this field.";
    case "model_returned_no_value":
      return "The model said it found this field but returned no value.";
    default:
      return reason;
  }
}

export function warningText(warning: string | null): string | null {
  if (!warning) return null;
  if (warning === "value_not_in_evidence") return "The value does not appear in its quote — check it.";
  if (warning === "value_not_a_date") return "The value is not a recognisable date.";
  if (warning === "value_not_numeric") return "The value is not a number.";
  return warning;
}

export function reviewText(review: ReviewView | undefined): string {
  if (!review) return "not reviewed";
  const carried = review.carriedFromReviewId ? " (carried over)" : "";
  const by = ` by ${review.reviewer.name}`;
  if (review.decision === "approve") return `approved${by}${carried}`;
  return `corrected to “${review.value ?? ""}”${by}${review.note ? ` — ${review.note}` : ""}${carried}`;
}

export function timeAgo(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(iso).toLocaleDateString();
}

export type Attention = "changed" | "gap" | "pending" | "done" | "carried";

export function attentionOf(value: ValueView): Attention {
  if (value.reviewState === "carried_over") return "carried";
  if (value.reviewState !== "pending") return "done";
  if (value.value === null) return "gap";
  if (value.previous && value.previous.value !== value.value) return "changed";
  return "pending";
}

const ORDER: Record<Attention, number> = { changed: 0, gap: 1, pending: 2, done: 3, carried: 4 };
export const byAttention = (a: ValueView, b: ValueView) => ORDER[attentionOf(a)] - ORDER[attentionOf(b)];
