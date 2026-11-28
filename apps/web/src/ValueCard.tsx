import type { ValueView } from "@lomi/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api } from "./api.js";
import { attentionOf, gapText, humanize, reviewText, warningText } from "./format.js";

const LABEL = {
  changed: "Changed",
  gap: "Gap",
  pending: "Needs review",
  done: "",
  carried: "Carried over",
} as const;

export function ValueCard(props: { value: ValueView; documentId: string; readOnly: boolean; selected: boolean; onSelect: () => void }) {
  const { value, readOnly, selected, onSelect } = props;
  const client = useQueryClient();
  const [correcting, setCorrecting] = useState(false);
  const review = useMutation({
    mutationFn: (body: Parameters<typeof api.review>[1]) => api.review(value.id, body),
    onSuccess: () => {
      setCorrecting(false);
      void client.invalidateQueries();
    },
  });

  const attention = attentionOf(value);
  const latest = value.reviews[value.reviews.length - 1];
  const stateLabel = attention === "done" ? (value.reviewState === "approved" ? "Approved" : "Corrected") : LABEL[attention];
  const warning = warningText(value.warning);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const corrected = String(form.get("value") ?? "").trim();
    const note = String(form.get("note") ?? "").trim();
    review.mutate({ decision: "correct", value: corrected, ...(note ? { note } : {}) });
  };

  return (
    <article className={`card att-${attention} ${selected ? "selected" : ""}`} onClick={onSelect}>
      <div className="card-head">
        <span className="field">{humanize(value.fieldKey)}</span>
        <span className={`badge att-${attention}`}>{stateLabel}</span>
      </div>

      {value.value === null ? (
        <div className="gap">
          <div className="gap-value">No value</div>
          <div className="gap-reason">{gapText(value.gapReason)}</div>
          {value.evidence && (
            <blockquote className="rejected" title="Rejected quote">
              {value.evidence}
            </blockquote>
          )}
        </div>
      ) : (
        <>
          <div className="value-row">
            <span className="value">{value.trustedValue ?? value.value}</span>
            {value.reviewState !== "pending" && latest?.decision === "correct" && (
              <span className="muted extracted">extracted: {value.value}</span>
            )}
          </div>
          {value.evidence && <blockquote>{value.evidence}</blockquote>}
        </>
      )}

      {warning && value.reviewState === "pending" && <div className="warning">⚠ {warning}</div>}
      {latest && latest.decision === "correct" && latest.note && <div className="note">Note: {latest.note}</div>}
      {value.reviewState === "carried_over" && latest && (
        <div className="muted small">Kept from v{value.previous?.versionNumber ?? "?"}: the quote is unchanged in this version.</div>
      )}

      {value.previous && attention !== "carried" && (
        <div className="previous">
          <span className="muted">Previously in v{value.previous.versionNumber}:</span>{" "}
          <strong>{value.previous.value ?? "no value"}</strong> — {reviewText(value.previous.reviews[value.previous.reviews.length - 1])}
          {value.previous.evidence && <blockquote className="prev-quote">{value.previous.evidence}</blockquote>}
        </div>
      )}

      {!readOnly && (
        <div className="card-actions" onClick={(event) => event.stopPropagation()}>
          {correcting ? (
            <form onSubmit={submit} className="correct-form">
              <input name="value" defaultValue={value.trustedValue ?? value.value ?? ""} required autoFocus placeholder="Correct value" />
              <input name="note" placeholder="Note (optional)" />
              <button className="btn primary small" disabled={review.isPending}>
                Save correction
              </button>
              <button type="button" className="btn ghost small" onClick={() => setCorrecting(false)}>
                Cancel
              </button>
            </form>
          ) : (
            <>
              <button className="btn approve small" disabled={review.isPending} onClick={() => review.mutate({ decision: "approve" })}>
                {value.value === null ? "Confirm missing" : "Approve"}
              </button>
              <button className="btn ghost small" disabled={review.isPending} onClick={() => setCorrecting(true)}>
                Correct
              </button>
            </>
          )}
          {review.error && <span className="error-inline">{review.error.message}</span>}
        </div>
      )}
    </article>
  );
}
