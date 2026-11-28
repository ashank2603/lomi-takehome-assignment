import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import type { ExtractEnqueuer } from "@lomi/queue";
import type { IncomingHttpHeaders } from "node:http";
import type { Actor } from "./actor.js";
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
  /**
   * Serve extraction attempts (prompts, raw model responses). Off in production:
   * they are for debugging and can contain whole documents. Default: on.
   */
  debugPanel?: boolean;
  /**
   * Authentication. Without it every request acts as an anonymous actor (unit
   * tests); with it, document and value routes return 401 without a session.
   */
  auth?: {
    handler: (request: Request) => Promise<Response>;
    actorFromHeaders: (headers: IncomingHttpHeaders) => Promise<Actor | null>;
  };
}

declare module "fastify" {
  interface FastifyRequest {
    actor: Actor;
  }
}

const ANONYMOUS: Actor = { id: null, name: "Anonymous (auth disabled)", email: null };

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

  const debugPanel = options?.debugPanel ?? true;
  app.get("/config", async () => ({ debugPanel }));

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

  const auth = options?.auth;
  if (auth) {
    // Better Auth speaks Fetch Request/Response; bridge Fastify to it. The raw
    // body is passed through untouched (an empty sign-out body is valid).
    app.register(async (authScope) => {
      authScope.removeAllContentTypeParsers();
      authScope.addContentTypeParser("*", { parseAs: "string" }, (_request, body, done) => done(null, body));
      authScope.route({
      method: ["GET", "POST"],
      url: "/auth/*",
      handler: async (request, reply) => {
        const url = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);
        const headers = new Headers();
        for (const [key, value] of Object.entries(request.headers)) {
          if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
        const response = await auth.handler(
          new Request(url, {
            method: request.method,
            headers,
            ...(typeof request.body === "string" && request.body.length > 0 ? { body: request.body } : {}),
          }),
        );
        reply.status(response.status);
        response.headers.forEach((value, key) => {
          if (key !== "set-cookie") reply.header(key, value);
        });
        const cookies = response.headers.getSetCookie();
        if (cookies.length > 0) reply.header("set-cookie", cookies);
        return reply.send(response.body ? await response.text() : null);
      },
      });
    });
  }

  if (options?.store) {
    const store = options.store;
    const enqueuer = options.enqueuer;
    app.decorateRequest("actor", null as unknown as Actor);
    app.register(async (scope) => {
      scope.addHook("preHandler", async (request, reply) => {
        if (!auth) {
          request.actor = ANONYMOUS;
          return;
        }
        const actor = await auth.actorFromHeaders(request.headers);
        if (!actor) {
          return reply.status(401).send({ error: { code: "unauthenticated", message: "Sign in to continue" } });
        }
        request.actor = actor;
      });
      registerDocumentRoutes(scope, store, documentTypes, debugPanel, async (versionId) => {
      if (!enqueuer) return;
      try {
        await enqueuer.enqueue(versionId);
      } catch (error) {
        // The version row is already committed as queued. The worker's reconciler
        // re-enqueues queued rows from Postgres, so a Redis outage only delays it.
        app.log.warn({ err: error, versionId }, "enqueue failed; reconciler will pick it up");
      }
    });
    });
  }

  return app;
}
