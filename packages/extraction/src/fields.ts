import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface FieldSpec {
  field: string;
  type: string;
}

export type FieldSpecs = Record<string, FieldSpec[]>;

/** Reads fixtures/expected-fields.json. Field names are never hardcoded elsewhere. */
export function loadFieldSpecs(fixturesDir: string): FieldSpecs {
  const path = resolve(fixturesDir, "expected-fields.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`Expected an object of document types in ${path}`);
  }
  const specs: FieldSpecs = {};
  for (const [type, fields] of Object.entries(raw)) {
    if (!Array.isArray(fields)) throw new Error(`Fields for ${type} must be an array`);
    specs[type] = fields.map((entry: unknown) => {
      if (
        typeof entry !== "object" ||
        entry === null ||
        !("field" in entry) ||
        !("type" in entry) ||
        typeof entry.field !== "string" ||
        typeof entry.type !== "string"
      ) {
        throw new Error(`Invalid field spec for ${type}`);
      }
      return { field: entry.field, type: entry.type };
    });
  }
  return specs;
}
