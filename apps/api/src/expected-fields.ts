import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface FieldSpec {
  field: string;
  type: string;
}

export function loadExpectedFields(): Record<string, FieldSpec[]> {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = resolve(here, "../../../fixtures/expected-fields.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`Expected an object of document types in ${path}`);
  }

  const fields: Record<string, FieldSpec[]> = {};
  for (const [documentType, value] of Object.entries(raw)) {
    if (!Array.isArray(value)) {
      throw new Error(`Fields for ${documentType} must be an array`);
    }
    fields[documentType] = value.map((entry) => {
      if (!isFieldSpec(entry)) {
        throw new Error(`Invalid field spec for ${documentType}`);
      }
      return { field: entry.field, type: entry.type };
    });
  }
  return fields;
}

export function documentTypesFrom(fields: Record<string, FieldSpec[]>): ReadonlySet<string> {
  return new Set(Object.keys(fields));
}

function isFieldSpec(value: unknown): value is FieldSpec {
  return (
    typeof value === "object" &&
    value !== null &&
    "field" in value &&
    "type" in value &&
    typeof value.field === "string" &&
    typeof value.type === "string"
  );
}
