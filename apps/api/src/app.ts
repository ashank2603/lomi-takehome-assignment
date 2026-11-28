import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { documentTypesFrom, loadExpectedFields } from "./expected-fields.js";
import { registerErrorHandler } from "./http-error.js";
import { MemoryDocumentStore, type DocumentStore } from "./memory-store.js";
import { registerDocumentRoutes } from "./routes/documents.js";

export const packageId = "@lomi/api" as const;

const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface BuildAppOptions {
  logger?: boolean;
  store?: DocumentStore;
  documentTypes?: ReadonlySet<string>;
  maxUploadBytes?: number;
}

export function buildApp(options?: BuildAppOptions): FastifyInstance {
  const maxUploadBytes = options?.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const app = Fastify({
    logger: options?.logger ?? false,
    bodyLimit: maxUploadBytes + 1024 * 1024,
  });
  const store = options?.store ?? new MemoryDocumentStore();
  const documentTypes = options?.documentTypes ?? documentTypesFrom(loadExpectedFields());

  registerErrorHandler(app);
  app.register(multipart, {
    throwFileSizeLimit: true,
    limits: {
      fileSize: maxUploadBytes,
      files: 2,
      fields: 8,
      fieldSize: 8 * 1024,
    },
  });

  app.get("/", async () => ({
    ok: true,
    service: packageId,
  }));

  app.get("/health", async () => ({
    status: "ok",
    service: packageId,
  }));

  registerDocumentRoutes(app, store, documentTypes);

  return app;
}
