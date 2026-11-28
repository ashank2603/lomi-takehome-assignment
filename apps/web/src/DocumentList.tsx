import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { href } from "./App.js";
import { api, inFlight, pollWhile } from "./api.js";
import { ProgressBar, RetryButton, StatusBadge, UploadVersionButton } from "./components.js";

export function DocumentListPage() {
  const documents = useQuery({
    queryKey: ["documents"],
    queryFn: api.documents,
    refetchInterval: (query) => pollWhile(query.state.data?.documents.some((doc) => inFlight(doc.status)) ?? false),
  });

  const rows = [...(documents.data?.documents ?? [])].sort((a, b) => {
    const rank = (doc: typeof a) => (doc.status === "failed" ? 0 : doc.progress.pending > 0 ? 1 : inFlight(doc.status) ? 2 : 3);
    return rank(a) - rank(b);
  });
  const needReview = rows.reduce((sum, doc) => sum + doc.progress.pending, 0);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Documents</h1>
          <p className="muted">
            {needReview > 0 ? <strong className="need">{needReview} values need review</strong> : "Nothing waiting for review."}
          </p>
        </div>
        <UploadForm />
      </div>

      {documents.isError && <div className="banner error">Could not load documents: {documents.error.message}</div>}
      <table className="docs">
        <thead>
          <tr>
            <th>Document</th>
            <th>Type</th>
            <th>Version</th>
            <th>Status</th>
            <th>Review</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((doc) => (
            <tr key={doc.id}>
              <td>
                <a href={href({ page: "document", id: doc.id })} className="doc-title">
                  {doc.title}
                </a>
                {doc.status === "failed" && doc.errorMessage && <div className="error-inline">{doc.errorMessage}</div>}
              </td>
              <td className="muted">{doc.type.replace(/_/g, " ")}</td>
              <td>v{doc.currentVersionNumber}</td>
              <td>
                <StatusBadge status={doc.status} />
              </td>
              <td>{doc.status === "extracted" ? <ProgressBar progress={doc.progress} /> : <span className="muted">—</span>}</td>
              <td className="actions">
                {doc.status === "failed" && <RetryButton documentId={doc.id} />}
                <UploadVersionButton documentId={doc.id} />
              </td>
            </tr>
          ))}
          {rows.length === 0 && !documents.isLoading && (
            <tr>
              <td colSpan={6} className="muted center">
                No documents yet. Upload a PDF to start.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function UploadForm() {
  const client = useQueryClient();
  const types = useQuery({ queryKey: ["document-types"], queryFn: api.documentTypes, staleTime: Infinity });
  const [type, setType] = useState("");
  const upload = useMutation({
    mutationFn: (form: FormData) => api.upload(form),
    onSuccess: (created) => {
      void client.invalidateQueries({ queryKey: ["documents"] });
      window.location.hash = href({ page: "document", id: created.document.id });
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!form.get("title")) form.delete("title");
    upload.mutate(form);
  };

  return (
    <form className="upload" onSubmit={submit}>
      <select name="type" required value={type} onChange={(event) => setType(event.target.value)}>
        <option value="" disabled>
          Type…
        </option>
        {types.data?.types.map((entry) => (
          <option key={entry.type} value={entry.type}>
            {entry.type.replace(/_/g, " ")}
          </option>
        ))}
      </select>
      <input name="title" placeholder="Title (optional)" />
      <input name="file" type="file" accept="application/pdf" required />
      <button className="btn primary" disabled={upload.isPending}>
        {upload.isPending ? "Uploading…" : "Upload PDF"}
      </button>
      {upload.error && <span className="error-inline">{upload.error.message}</span>}
    </form>
  );
}
