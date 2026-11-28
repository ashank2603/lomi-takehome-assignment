import type { ProgressCounts, VersionStatus } from "@lomi/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { api } from "./api.js";

export function StatusBadge({ status }: { status: VersionStatus }) {
  return (
    <span className={`badge status-${status}`}>
      {(status === "queued" || status === "extracting") && <span className="spinner" aria-hidden />}
      {status}
    </span>
  );
}

export function ProgressBar({ progress }: { progress: ProgressCounts }) {
  const total = progress.pending + progress.approved + progress.corrected + progress.carriedOver;
  if (total === 0) return <span className="muted">—</span>;
  const pct = (n: number) => `${(n / total) * 100}%`;
  return (
    <div className="progress" title={`${progress.approved} approved · ${progress.corrected} corrected · ${progress.carriedOver} carried over · ${progress.pending} pending`}>
      <div className="progress-track">
        <span className="seg approved" style={{ width: pct(progress.approved) }} />
        <span className="seg corrected" style={{ width: pct(progress.corrected) }} />
        <span className="seg carried" style={{ width: pct(progress.carriedOver) }} />
      </div>
      {progress.pending > 0 ? (
        <strong className="need">{progress.pending} to review</strong>
      ) : (
        <span className="ok">all reviewed</span>
      )}
    </div>
  );
}

export function RetryButton({ documentId }: { documentId: string }) {
  const client = useQueryClient();
  const retry = useMutation({
    mutationFn: () => api.retry(documentId),
    onSettled: () => client.invalidateQueries(),
  });
  return (
    <button className="btn small" disabled={retry.isPending} onClick={() => retry.mutate()}>
      {retry.isPending ? "Retrying…" : "Retry"}
    </button>
  );
}

export function UploadVersionButton({ documentId, label = "Upload new version" }: { documentId: string; label?: string }) {
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) => api.uploadVersion(documentId, file),
    onSettled: () => client.invalidateQueries(),
  });
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="application/pdf"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) upload.mutate(file);
          event.target.value = "";
        }}
      />
      <button className="btn small ghost" disabled={upload.isPending} onClick={() => input.current?.click()}>
        {upload.isPending ? "Uploading…" : label}
      </button>
      {upload.error && <span className="error-inline">{upload.error.message}</span>}
    </>
  );
}
