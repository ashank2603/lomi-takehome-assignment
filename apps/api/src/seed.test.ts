import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@lomi/db";
import { PostgresDocumentStore } from "./postgres-store.js";
import { seedFixtures } from "./seed.js";
import { startTestDatabase } from "./test-database.js";

let prisma: PrismaClient;
let store: PostgresDocumentStore;
let pdfDir = "";
let stopDatabase = async (): Promise<void> => {};

beforeAll(async () => {
  const database = await startTestDatabase();
  prisma = database.prisma;
  stopDatabase = database.stop;
  pdfDir = await mkdtemp(join(tmpdir(), "lomi-seed-"));
  store = new PostgresDocumentStore(prisma, pdfDir);
}, 180_000);

afterAll(async () => {
  await stopDatabase();
  if (pdfDir.length > 0) await rm(pdfDir, { recursive: true, force: true });
});

describe("seedFixtures", () => {
  it("seeds version 1 of each fixture once and never version 2", async () => {
    const first = await seedFixtures(store);
    expect(first).toHaveLength(3);

    const second = await seedFixtures(store);
    expect(second).toEqual([]);

    const versions = await prisma.documentVersion.findMany({ orderBy: { documentId: "asc" } });
    expect(versions.map((version) => [version.documentId, version.versionNumber, version.status])).toEqual([
      ["doc-invoice-001", 1, "queued"],
      ["doc-lease-001", 1, "queued"],
      ["doc-report-001", 1, "queued"],
    ]);
  });
});
