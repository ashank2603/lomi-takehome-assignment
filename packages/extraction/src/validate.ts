import { normalizeWithMap, validateEvidence, valueWarning } from "@lomi/core";
import type { FieldSpec } from "./fields.js";
import type { LlmOutput } from "./prompt.js";

export interface ValidatedField {
  fieldKey: string;
  /** null = gap */
  value: string | null;
  evidence: string | null;
  /** [start, end) into the version's raw parsed text, for highlighting. */
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
  warning: string | null;
}

/**
 * Turns the model's answer into storable values. The hallucination defense lives
 * here: a value is kept only if its quote appears in THIS version's parsed text.
 * Anything else becomes a gap with a reason — never a guess.
 */
export function validateExtraction(output: LlmOutput, fields: readonly FieldSpec[], parsedText: string): ValidatedField[] {
  const haystack = normalizeWithMap(parsedText);
  const byKey = new Map(output.fields.map((entry) => [entry.field_key, entry]));

  return fields.map((field): ValidatedField => {
    const gap = (gapReason: string, evidence: string | null = null): ValidatedField => ({
      fieldKey: field.field,
      value: null,
      evidence,
      evidenceStart: null,
      evidenceEnd: null,
      gapReason,
      warning: null,
    });

    const entry = byKey.get(field.field);
    if (!entry) return gap("model_omitted_field");
    if (!entry.found) return gap(`not_found: ${entry.reason?.trim() || "model did not find this field"}`);
    if (entry.value === null || entry.value.trim().length === 0) return gap("model_returned_no_value");

    const check = validateEvidence(haystack, entry.evidence);
    // Keep the rejected quote for the reviewer to see why it was rejected.
    if (!check.ok) return gap(check.reason, entry.evidence);

    const value = entry.value.trim();
    return {
      fieldKey: field.field,
      value,
      evidence: entry.evidence,
      evidenceStart: check.start,
      evidenceEnd: check.end,
      gapReason: null,
      warning: entry.evidence === null ? null : valueWarning(value, entry.evidence, field.type),
    };
  });
}
