import type { DocumentDetail } from "@lomi/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { href } from "./App.js";
import { api, inFlight, pollWhile } from "./api.js";
import { RetryButton, StatusBadge, UploadVersionButton } from "./components.js";
import { DocumentText } from "./DocumentText.js";
import { attentionOf, byAttention } from "./format.js";
import { ValueCard } from "./ValueCard.js";

export function DocumentDetailPage({ id, version }: { id: string; version: number | undefined }) {
  const detail = useQuery({
    queryKey: ["document", id, version ?? "current"],
    queryFn: () => api.document(id, version),
    refetchInterval: (query) => {
      const data = query.state.data;
      return pollWhile(data ? data.versions.some((v) => inFlight(v.status)) : false);
    },
  });
  const [selected, setSelected] = useState<string | null>(null);

  if (detail.isLoading) return <div className="page muted">Loading…</div>;
  if (detail.isError) return <div className="page banner error">{detail.error.message}</div>;
  const doc = detail.data;
  if (!doc) return null;

  return (
    <div className="page">
      <a href="#/" className="back">
        ← All documents
      </a>
      <div className="page-head">
        <div>
          <h1>{doc.title}</h1>
          <div className="meta">
            <span className="muted">{doc.type.replace(/_/g, " ")}</span>
            <VersionPicker doc={doc} />
            <StatusBadge status={doc.version.status} />
          </div>
        </div>
        <div className="actions">
          <UploadVersionButton documentId={doc.id} />
        </div>
      </div>

      {!doc.version.isCurrent && (
        <div className="banner info">
          Viewing v{doc.version.number} — read-only history.{" "}
          <a href={href({ page: "document", id: doc.id })}>Go to current (v{doc.currentVersionNumber}) →</a>
        </div>
      )}

      <Body doc={doc} selected={selected} onSelect={setSelected} />
      <Attempts documentId={doc.id} version={doc.version.number} status={doc.version.status} />
    </div>
  );
}

function Body({ doc, selected, onSelect }: { doc: DocumentDetail; selected: string | null; onSelect: (id: string | null) => void }) {
  const status = doc.version.status;
  if (status === "queued" || status === "extracting") {
    return (
      <div className="banner info">
        <span className="spinner" aria-hidden /> {status === "queued" ? "Waiting for a worker…" : "Extracting values with the LLM…"} This page updates by
        itself.
      </div>
    );
  }
  if (status === "failed") {
    return (
      <div className="banner error">
        <strong>Extraction failed.</strong> {doc.version.errorMessage ?? "Unknown error."}{" "}
        {doc.version.isCurrent && <RetryButton documentId={doc.id} />}
      </div>
    );
  }

  const values = [...doc.values].sort(byAttention);
  const count = (kind: ReturnType<typeof attentionOf>) => values.filter((value) => attentionOf(value) === kind).length;
  const toReview = count("changed") + count("gap") + count("pending");
  const warnings = values.filter((value) => value.warning !== null && value.reviewState === "pending").length;
  const readOnly = !doc.version.isCurrent;
  const firstDone = values.findIndex((value) => ["done", "carried"].includes(attentionOf(value)));

  return (
    <>
      <div className={`summary ${toReview > 0 ? "attention" : "clear"}`}>
        {toReview > 0 ? <strong>{toReview} need your review</strong> : <strong>All values reviewed</strong>}
        {count("changed") > 0 && <span>{count("changed")} changed since v{doc.version.number - 1}</span>}
        {count("gap") > 0 && <span>{count("gap")} gaps</span>}
        {warnings > 0 && <span>{warnings} warnings</span>}
        {count("carried") > 0 && <span>{count("carried")} carried over</span>}
        {count("done") > 0 && <span>{count("done")} reviewed</span>}
      </div>
      <div className="workspace">
        <section className="values">
          {values.map((value, index) => (
            <div key={value.id}>
              {index === firstDone && firstDone > 0 && <h3 className="divider">Reviewed</h3>}
              <ValueCard
                value={value}
                documentId={doc.id}
                readOnly={readOnly}
                selected={selected === value.id}
                onSelect={() => onSelect(selected === value.id ? null : value.id)}
              />
            </div>
          ))}
        </section>
        <section className="text-pane">
          <h3>Document text · v{doc.version.number}</h3>
          <DocumentText text={doc.version.parsedText ?? ""} values={doc.values} selected={selected} onSelect={onSelect} />
        </section>
      </div>
    </>
  );
}

function VersionPicker({ doc }: { doc: DocumentDetail }) {
  if (doc.versions.length <= 1) return <span>v{doc.version.number}</span>;
  return (
    <select
      className="version-picker"
      value={doc.version.number}
      onChange={(event) => {
        const n = Number(event.target.value);
        window.location.hash = href(n === doc.currentVersionNumber ? { page: "document", id: doc.id } : { page: "document", id: doc.id, version: n });
      }}
    >
      {[...doc.versions].reverse().map((v) => (
        <option key={v.number} value={v.number}>
          v{v.number} {v.number === doc.currentVersionNumber ? "(current)" : ""} — {v.status}
        </option>
      ))}
    </select>
  );
}

function Attempts({ documentId, version, status }: { documentId: string; version: number; status: string }) {
  const [open, setOpen] = useState(false);
  const attempts = useQuery({
    queryKey: ["attempts", documentId, version, status],
    queryFn: () => api.attempts(documentId, version),
    enabled: open,
  });
  return (
    <details className="debug" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Debug: extraction attempts for v{version}</summary>
      {attempts.isLoading && <p className="muted">Loading…</p>}
      {attempts.data?.attempts.length === 0 && <p className="muted">No attempts yet.</p>}
      {attempts.data?.attempts.map((attempt) => (
        <div key={attempt.id} className="attempt">
          <div className="attempt-head">
            <strong>#{attempt.attemptNumber}</strong> <span className={`badge outcome-${attempt.outcome}`}>{attempt.outcome}</span>
            <span className="muted">{attempt.model ?? ""}</span>
            <span className="muted">{new Date(attempt.createdAt).toLocaleTimeString()}</span>
            {attempt.finishedAt && (
              <span className="muted">{((Date.parse(attempt.finishedAt) - Date.parse(attempt.createdAt)) / 1000).toFixed(1)}s</span>
            )}
          </div>
          {attempt.errorMessage && <div className="error-inline">{attempt.errorMessage}</div>}
          {attempt.prompt && (
            <details>
              <summary>Prompt</summary>
              <pre>{attempt.prompt}</pre>
            </details>
          )}
          {attempt.rawResponse && (
            <details>
              <summary>Raw response</summary>
              <pre>{prettyJson(attempt.rawResponse)}</pre>
            </details>
          )}
        </div>
      ))}
    </details>
  );
}

function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
