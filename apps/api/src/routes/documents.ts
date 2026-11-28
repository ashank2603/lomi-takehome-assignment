import "@fastify/multipart";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { reviewRequestSchema, type UploadResponse } from "@lomi/contracts";
import { sendError } from "../http-error.js";
import type { DocumentStore } from "../store.js";

const MAX_TITLE_LENGTH = 200;

interface UploadedFile {
  filename: string;
  bytes: Buffer;
}

type ReadUploadResult =
  | { ok: true; file?: UploadedFile; type?: string; title?: string }
  | { ok: false; statusCode: 400 | 413; errorCode: string; message: string };

export function registerDocumentRoutes(
  app: FastifyInstance,
  store: DocumentStore,
  documentTypes: ReadonlySet<string>,
  debugPanel: boolean,
  enqueue: (versionId: string) => Promise<void> = () => Promise.resolve(),
): void {
  app.post("/documents", async (request, reply) => {
    const upload = await readUpload(request);
    if (!upload.ok) return sendError(reply, upload.statusCode, upload.errorCode, upload.message);
    const type = upload.type?.trim() ?? "";
    if (!documentTypes.has(type)) {
      return sendError(
        reply,
        400,
        "invalid_type",
        `Document type must be one of: ${[...documentTypes].join(", ")}`,
      );
    }
    const pdf = takePdf(upload.file);
    if (!pdf.ok) return sendError(reply, 400, pdf.errorCode, pdf.message);

    const created = await store.createDocument({
      type,
      title: titleFrom(upload.title, pdf.file.filename),
      bytes: pdf.file.bytes,
    }, request.actor);
    await enqueue(created.version.id);
    const body: UploadResponse = created;
    return reply.status(201).send(body);
  });

  app.post<{ Params: { id: string } }>("/documents/:id/versions", async (request, reply) => {
    const upload = await readUpload(request);
    if (!upload.ok) return sendError(reply, upload.statusCode, upload.errorCode, upload.message);
    const pdf = takePdf(upload.file);
    if (!pdf.ok) return sendError(reply, 400, pdf.errorCode, pdf.message);

    const result = await store.addVersion(request.params.id, pdf.file.bytes, request.actor);
    if (!result.ok) return sendError(reply, result.statusCode, result.errorCode, result.message);
    await enqueue(result.version.id);
    const body: UploadResponse = { document: result.document, version: result.version };
    return reply.status(201).send(body);
  });

  app.get("/documents", async () => ({ documents: await store.listDocuments() }));

  app.get<{ Params: { id: string } }>("/documents/:id/audit", async (request, reply) => {
    const events = await store.listAudit(request.params.id);
    if (!events) return sendError(reply, 404, "not_found", "Document not found");
    return { events };
  });

  app.get("/me", async (request) => ({ actor: request.actor }));

  app.get<{ Params: { id: string; n: string } }>("/documents/:id/versions/:n/attempts", async (request, reply) => {
    // Prompts and raw responses are debugging data; production does not serve them.
    if (!debugPanel) return sendError(reply, 404, "not_found", "Not found");
    const versionNumber = parseVersionNumber(request.params.n);
    if (versionNumber === null) {
      return sendError(reply, 400, "invalid_request", "Version number must be a positive integer");
    }
    const attempts = await store.listAttempts(request.params.id, versionNumber);
    if (!attempts) return sendError(reply, 404, "not_found", "Version not found");
    return { attempts };
  });

  app.get<{ Params: { id: string } }>("/documents/:id", async (request, reply) => {
    const result = await store.getDocument(request.params.id);
    if (result === "missing_document") return sendError(reply, 404, "not_found", "Document not found");
    if (result === "missing_version") return sendError(reply, 404, "not_found", "Version not found");
    return result;
  });

  app.get<{ Params: { id: string; n: string } }>(
    "/documents/:id/versions/:n",
    async (request, reply) => {
      const versionNumber = parseVersionNumber(request.params.n);
      if (versionNumber === null) {
        return sendError(reply, 400, "invalid_request", "Version number must be a positive integer");
      }
      const result = await store.getDocument(request.params.id, versionNumber);
      if (result === "missing_document") return sendError(reply, 404, "not_found", "Document not found");
      if (result === "missing_version") return sendError(reply, 404, "not_found", "Version not found");
      return result;
    },
  );

  app.get<{ Params: { id: string } }>("/documents/:id/progress", async (request, reply) => {
    const progress = await store.getProgress(request.params.id);
    if (!progress) return sendError(reply, 404, "not_found", "Document not found");
    return progress;
  });

  app.post<{ Params: { id: string } }>("/documents/:id/retry", async (request, reply) => {
    const result = await store.retry(request.params.id, request.actor);
    if (!result.ok) return sendError(reply, result.statusCode, result.errorCode, result.message);
    await enqueue(result.version.id);
    return { documentId: result.documentId, version: result.version };
  });

  app.post<{ Params: { id: string } }>("/values/:id/review", async (request, reply) => {
    const parsed = reviewRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(
        reply,
        400,
        "invalid_request",
        "Review must approve the value or correct it with a new value",
      );
    }
    const result = await store.reviewValue(request.params.id, parsed.data, request.actor);
    if (!result.ok) return sendError(reply, result.statusCode, result.errorCode, result.message);
    return { value: result.value };
  });
}

function takePdf(
  file: UploadedFile | undefined,
): { ok: true; file: UploadedFile } | { ok: false; errorCode: "invalid_file"; message: string } {
  if (!file || file.bytes.length === 0) {
    return { ok: false, errorCode: "invalid_file", message: "A PDF file is required" };
  }
  if (file.bytes.length < 5 || file.bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return { ok: false, errorCode: "invalid_file", message: "File is not a PDF" };
  }
  return { ok: true, file };
}

function titleFrom(title: string | undefined, filename: string): string {
  const provided = title?.trim() ?? "";
  if (provided.length > 0) return provided.slice(0, MAX_TITLE_LENGTH);
  const base = filename.split(/[/\\]/).pop()?.trim() ?? "";
  const stem = base.replace(/\.pdf$/i, "").trim();
  if (stem.length > 0) return stem.slice(0, MAX_TITLE_LENGTH);
  return "Untitled";
}

function parseVersionNumber(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

async function readUpload(request: FastifyRequest): Promise<ReadUploadResult> {
  if (!request.isMultipart()) {
    return { ok: false, statusCode: 400, errorCode: "invalid_request", message: "Expected multipart form data" };
  }

  let file: UploadedFile | undefined;
  let type: string | undefined;
  let title: string | undefined;
  let failure: ReadUploadResult | undefined;

  try {
    for await (const part of request.parts()) {
      if (part.type === "file") {
        const bytes = await part.toBuffer();
        if (failure || part.fieldname !== "file") continue;
        if (file) {
          failure = { ok: false, statusCode: 400, errorCode: "invalid_file", message: "Only one PDF can be uploaded" };
          continue;
        }
        file = { filename: part.filename, bytes };
        continue;
      }
      if (failure || typeof part.value !== "string") continue;
      if (part.fieldname === "type") type = part.value;
      if (part.fieldname === "title") title = part.value;
    }
  } catch (error) {
    if (isFileTooLarge(error)) {
      return { ok: false, statusCode: 413, errorCode: "file_too_large", message: "PDF exceeds the upload size limit" };
    }
    if (isFilesLimit(error)) {
      return { ok: false, statusCode: 400, errorCode: "invalid_file", message: "Only one PDF can be uploaded" };
    }
    throw error;
  }

  if (failure) return failure;
  return { ok: true, ...(file ? { file } : {}), ...(type !== undefined ? { type } : {}), ...(title !== undefined ? { title } : {}) };
}

function isFileTooLarge(error: unknown): boolean {
  return hasCode(error, "FST_REQ_FILE_TOO_LARGE") || hasCode(error, "FST_ERR_CTP_BODY_TOO_LARGE");
}

function isFilesLimit(error: unknown): boolean {
  return hasCode(error, "FST_FILES_LIMIT");
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
