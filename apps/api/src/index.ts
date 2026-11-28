import { createPrismaClient } from "@lomi/db";
import { bullmqEnqueuer, createExtractQueue, isQueueReachable } from "@lomi/queue";
import { buildApp } from "./app.js";
import { actorFromHeaders, createAuth, seedUsers } from "./auth.js";
import { PostgresDocumentStore } from "./postgres-store.js";
import { defaultFixturesDir, seedFixtures } from "./seed.js";

const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? "0.0.0.0";
const pdfDir = process.env.PDF_STORAGE_DIR ?? "data/pdfs";
const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

const prisma = createPrismaClient();
const store = new PostgresDocumentStore(prisma, pdfDir);
const queue = createExtractQueue(redisUrl);
const enqueuer = bullmqEnqueuer(queue);

const publicUrl = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
const secret = process.env.BETTER_AUTH_SECRET ?? "";
if (secret.length < 32) {
  console.warn("BETTER_AUTH_SECRET is missing or shorter than 32 characters; set a strong secret outside local development.");
}
const auth = createAuth(prisma, {
  secret: secret || "local-development-secret-change-me-0123456789",
  baseURL: publicUrl,
  trustedOrigins: [publicUrl, ...(process.env.TRUSTED_ORIGINS ?? "").split(",").filter(Boolean)],
});

const app = buildApp({
  logger: true,
  debugPanel: process.env.DEBUG_PANEL === undefined ? process.env.NODE_ENV !== "production" : process.env.DEBUG_PANEL === "1",
  store,
  enqueuer,
  auth: {
    handler: (request) => auth.handler(request),
    actorFromHeaders: (headers) => actorFromHeaders(auth, headers),
  },
  checkDependencies: async () => ({
    postgres: await prisma.$queryRaw`SELECT 1`.then(
      () => true,
      () => false,
    ),
    redis: await isQueueReachable(queue),
  }),
});

const shutdown = async (exitCode: number) => {
  await app.close();
  await enqueuer.close();
  await prisma.$disconnect();
  process.exit(exitCode);
};

try {
  const seededUsers = await seedUsers(auth, process.env.FIXTURES_DIR ?? defaultFixturesDir());
  if (seededUsers.length > 0) app.log.info({ users: seededUsers }, "seeded user accounts");
  if (process.env.SEED_FIXTURES !== "0") {
    const seeded = await seedFixtures(store);
    for (const versionId of seeded) {
      await enqueuer.enqueue(versionId).catch((error: unknown) => {
        app.log.warn({ err: error, versionId }, "enqueue of seeded version failed; reconciler will pick it up");
      });
    }
    app.log.info({ seeded: seeded.length }, "fixture seed complete");
  }
  await app.listen({ port, host });
} catch (error) {
  app.log.error(error);
  await shutdown(1);
}

process.on("SIGTERM", () => {
  void shutdown(0);
});
process.on("SIGINT", () => {
  void shutdown(0);
});
