import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import { createPrismaClient, type PrismaClient } from "./index.js";

export interface TestDatabase {
  prisma: PrismaClient;
  url: string;
  stop: () => Promise<void>;
}

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

export async function startTestDatabase(): Promise<TestDatabase> {
  const databaseDir = await mkdtemp(join(tmpdir(), "lomi-pg-"));
  const port = await freePort();
  const postgres = new EmbeddedPostgres({
    databaseDir,
    user: "lomi",
    password: "lomi",
    port,
    persistent: false,
    autoRehydrateSymlinks: true,
  });

  await postgres.initialise();
  await postgres.start();
  await createDatabaseIfNeeded(postgres);

  const url = `postgres://lomi:lomi@127.0.0.1:${port}/lomi`;
  try {
    execFileSync("pnpm", ["--filter", "@lomi/db", "exec", "prisma", "migrate", "deploy"], {
      cwd: repoRoot,
      env: { ...process.env, DATABASE_URL: url },
      stdio: "pipe",
      encoding: "utf8",
    });
  } catch (error) {
    await postgres.stop();
    await rm(databaseDir, { recursive: true, force: true });
    const stderr = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
    throw new Error(`prisma migrate deploy failed\n${stderr}`, { cause: error });
  }

  const prisma = createPrismaClient(url);
  return {
    prisma,
    url,
    stop: async () => {
      await prisma.$disconnect();
      await postgres.stop();
      await rm(databaseDir, { recursive: true, force: true });
    },
  };
}

async function createDatabaseIfNeeded(postgres: EmbeddedPostgres): Promise<void> {
  try {
    await postgres.createDatabase("lomi");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/already exists/i.test(message)) throw error;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address !== "string") resolve(address.port);
        else reject(new Error("Could not allocate a port"));
      });
    });
  });
}
