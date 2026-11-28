import type {
  ApiErrorBody,
  AuditListResponse,
  ConfigResponse,
  AttemptListResponse,
  DocumentDetail,
  DocumentListResponse,
  DocumentTypesResponse,
  ReviewRequest,
  ReviewResponse,
  UploadResponse,
  VersionStatus,
} from "@lomi/contracts";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, { credentials: "same-origin", ...init });
  if (response.status === 401 && typeof window !== "undefined" && window.location.pathname !== "/sign-in") {
    window.location.assign(`/sign-in?next=${encodeURIComponent(window.location.pathname)}`);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = (body as ApiErrorBody | null)?.error?.message ?? `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }
  return body as T;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  config: () => call<ConfigResponse>("/config"),
  documents: () => call<DocumentListResponse>("/documents"),
  document: (id: string, version?: number) =>
    call<DocumentDetail>(version === undefined ? `/documents/${id}` : `/documents/${id}/versions/${version}`),
  audit: (id: string) => call<AuditListResponse>(`/documents/${id}/audit`),
  attempts: (id: string, version: number) => call<AttemptListResponse>(`/documents/${id}/versions/${version}/attempts`),
  documentTypes: () => call<DocumentTypesResponse>("/document-types"),
  review: (valueId: string, review: ReviewRequest) => call<ReviewResponse>(`/values/${valueId}/review`, json(review)),
  retry: (id: string) => call<unknown>(`/documents/${id}/retry`, { method: "POST" }),
  upload: (form: FormData) => call<UploadResponse>("/documents", { method: "POST", body: form }),
  uploadVersion: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return call<UploadResponse>(`/documents/${id}/versions`, { method: "POST", body: form });
  },
};

export const inFlight = (status: VersionStatus) => status === "queued" || status === "extracting";

/** Poll every 2s only while something is being extracted; otherwise stay quiet. */
export const pollWhile = (busy: boolean): number | false => (busy ? 2000 : false);
