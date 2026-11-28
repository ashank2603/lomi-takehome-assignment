import Fastify, { type FastifyInstance } from "fastify";

export const packageId = "@lomi/api" as const;

export function buildApp(options?: { logger?: boolean }): FastifyInstance {
  const app = Fastify({ logger: options?.logger ?? false });

  app.get("/", async () => ({
    ok: true,
    service: packageId,
  }));

  app.get("/health", async () => ({
    status: "ok",
    service: packageId,
  }));

  return app;
}
