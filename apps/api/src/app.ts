import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import type { ExtractEnqueuer } from "@lomi/queue";
import { documentTypesFrom, loadExpectedFields, type FieldSpec } from "./expected-fields.js";
import { registerErrorHandler } from "./http-error.js";
import { registerDocumentRoutes } from "./routes/documents.js";
import type { DocumentStore } from "./store.js";

export const packageId = "@lomi/api" as const;

const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface BuildAppOptions {
  logger?: boolean;
  store?: DocumentStore;
  documentTypes?: ReadonlySet<string>;
  fieldSpecs?: Record<string, FieldSpec[]>;
  maxUploadBytes?: number;
  /** Hands committed versions to the queue. Defaults to a no-op; the reconciler covers gaps. */
  enqueuer?: ExtractEnqueuer;
  /** Reports whether Postgres and Redis answer. Without it /health only proves the process is up. */
  checkDependencies?: () => Promise<Record<string, boolean>>;
}

export function buildApp(options?: BuildAppOptions): FastifyInstance {
  const maxUploadBytes = options?.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const app = Fastify({
    logger: options?.logger ?? false,
    bodyLimit: maxUploadBytes + 1024 * 1024,
  });
  const fieldSpecs = options?.fieldSpecs ?? loadExpectedFields();
  const documentTypes = options?.documentTypes ?? documentTypesFrom(fieldSpecs);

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

  app.get("/document-types", async () => ({
    types: Object.entries(fieldSpecs).map(([type, fields]) => ({ type, fields })),
  }));

  const checkDependencies = options?.checkDependencies;
  app.get("/health", async (_request, reply) => {
    const dependencies = checkDependencies ? await checkDependencies() : {};
    const healthy = Object.values(dependencies).every(Boolean);
    return reply.status(healthy ? 200 : 503).send({
      status: healthy ? "ok" : "degraded",
      service: packageId,
      dependencies,
    });
  });

  if (options?.store) {
    const enqueuer = options.enqueuer;
    registerDocumentRoutes(app, options.store, documentTypes, async (versionId) => {
      if (!enqueuer) return;
      try {
        await enqueuer.enqueue(versionId);
      } catch (error) {
        // The version row is already committed as queued. The worker's reconciler
        // re-enqueues queued rows from Postgres, so a Redis outage only delays it.
        app.log.warn({ err: error, versionId }, "enqueue failed; reconciler will pick it up");
      }
    });
  }

  return app;
}
