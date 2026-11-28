import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createPrismaClient } from "@lomi/db";

export const packageId = "@lomi/worker" as const;

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

async function main(): Promise<void> {
  const prisma = createPrismaClient();
  await prisma.$connect();
  console.log(`${packageId} idle`);

  const shutdown = async () => {
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => {
    void shutdown();
  });
  process.on("SIGINT", () => {
    void shutdown();
  });

  await new Promise(() => {});
}

if (isDirectRun()) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
