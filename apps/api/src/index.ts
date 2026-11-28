import { createPrismaClient } from "@lomi/db";
import { bullmqEnqueuer, createExtractQueue, isQueueReachable } from "@lomi/queue";
import { buildApp } from "./app.js";
import { PostgresDocumentStore } from "./postgres-store.js";
import { seedFixtures } from "./seed.js";

const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? "0.0.0.0";
const pdfDir = process.env.PDF_STORAGE_DIR ?? "data/pdfs";
const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

const prisma = createPrismaClient();
const store = new PostgresDocumentStore(prisma, pdfDir);
const queue = createExtractQueue(redisUrl);
const enqueuer = bullmqEnqueuer(queue);

const app = buildApp({
  logger: true,
  store,
  enqueuer,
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
