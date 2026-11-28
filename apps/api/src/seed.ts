import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PostgresDocumentStore } from "./postgres-store.js";

interface FixtureVersion {
  version: number;
  file: string;
}

interface FixtureDocument {
  id: string;
  type: string;
  title: string;
  versions: FixtureVersion[];
}

export function defaultFixturesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "../../../fixtures");
}

/**
 * Seeds version 1 of every document in fixtures/documents.json, once.
 * Later versions (the revised invoice) are left for a reviewer to upload.
 * Returns the ids of versions created by this call, so the caller can enqueue them.
 * A document that already exists is skipped; if its version is still queued,
 * the worker's reconciler enqueues it.
 */
export async function seedFixtures(
  store: PostgresDocumentStore,
  fixturesDir: string = defaultFixturesDir(),
): Promise<string[]> {
  const manifest = parseManifest(JSON.parse(await readFile(resolve(fixturesDir, "documents.json"), "utf8")));
  const created: string[] = [];
  for (const document of manifest) {
    const first = document.versions.find((version) => version.version === 1);
    if (!first) throw new Error(`Fixture ${document.id} has no version 1`);
    const bytes = await readFile(resolve(fixturesDir, first.file));
    const versionId = await store.seedDocument({
      id: document.id,
      type: document.type,
      title: document.title,
      bytes,
    });
    if (versionId !== null) created.push(versionId);
  }
  return created;
}

function parseManifest(raw: unknown): FixtureDocument[] {
  if (!Array.isArray(raw)) throw new Error("fixtures/documents.json must be an array");
  return raw.map((entry: unknown, index) => {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.type !== "string" || typeof entry.title !== "string" || !Array.isArray(entry.versions)) {
      throw new Error(`Invalid fixture document at index ${index}`);
    }
    const versions = entry.versions.map((version: unknown) => {
      if (!isRecord(version) || typeof version.version !== "number" || typeof version.file !== "string") {
        throw new Error(`Invalid version in fixture ${entry.id}`);
      }
      return { version: version.version, file: version.file };
    });
    return { id: entry.id, type: entry.type, title: entry.title, versions };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
