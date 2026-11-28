import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { extractionTiming } from "@lomi/core";
import { createPrismaClient } from "@lomi/db";
import { createLlmClientFromEnv, loadFieldSpecs } from "@lomi/extraction";
import { bullmqEnqueuer, createExtractQueue, createExtractWorker } from "@lomi/queue";
import { extractVersion } from "./extract-version.js";
import { reconcileOnce } from "./reconcile.js";

export const packageId = "@lomi/worker" as const;
export { extractVersion } from "./extract-version.js";
export { reconcileOnce } from "./reconcile.js";

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

function log(message: string, meta: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), service: packageId, message, ...meta }));
}

async function main(): Promise<void> {
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
  const fixturesDir = process.env.FIXTURES_DIR ?? fileURLToPath(new URL("../../../fixtures", import.meta.url));
  const prisma = createPrismaClient();
  await prisma.$connect();

  const llm = createLlmClientFromEnv(process.env, (message) => log(message, { level: "warn" }));
  const fieldSpecs = loadFieldSpecs(fixturesDir);
  const enqueuer = bullmqEnqueuer(createExtractQueue(redisUrl));

  const worker = createExtractWorker(
    redisUrl,
    async ({ versionId }) => {
      await extractVersion({ prisma, llm, fieldSpecs, log }, versionId);
    },
    Number(process.env.WORKER_CONCURRENCY ?? 2),
  );
  worker.on("error", (error) => log("worker error", { error: String(error) }));

  let reconciling = false;
  const reconcile = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      await reconcileOnce({ prisma, enqueue: (id) => enqueuer.enqueue(id), log });
    } catch (error) {
      log("reconcile failed", { error: String(error) });
    } finally {
      reconciling = false;
    }
  };
  await reconcile();
  const timer = setInterval(() => void reconcile(), extractionTiming.reconcileEveryMs);
  log("worker started", { model: llm.model });

  const shutdown = async () => {
    clearInterval(timer);
    // Closing waits for active jobs; anything cut off is recovered by the reconciler.
    await worker.close();
    await enqueuer.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

if (isDirectRun()) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
