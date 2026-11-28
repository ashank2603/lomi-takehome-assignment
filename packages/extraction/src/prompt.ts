import { z } from "zod";
import type { FieldSpec } from "./fields.js";

const FORMAT: Record<string, string> = {
  date: "YYYY-MM-DD",
  money: "a plain number, no currency symbol or thousands separators (e.g. 5230.29)",
  number: "a plain number (e.g. 24)",
  percent: "a plain number without the % sign (e.g. 4.2)",
  string: "the text exactly as printed",
};

export interface Prompt {
  system: string;
  user: string;
}

export function buildPrompt(documentType: string, fields: readonly FieldSpec[], text: string): Prompt {
  const fieldLines = fields
    .map((field) => `- ${field.field} (${field.type}): value as ${FORMAT[field.type] ?? FORMAT.string}`)
    .join("\n");
  const system = [
    "You extract fields from business documents for a human reviewer.",
    "Rules:",
    "1. Return exactly one entry per requested field, in the order given.",
    "2. evidence must be copied character-for-character from the document: one contiguous passage, no ellipses, no paraphrase, no added words.",
    "3. Make evidence the full line or clause that contains the value including its label (e.g. 'Total Due: $5,230.29', not '$5,230.29'), so it identifies the value unambiguously.",
    "4. Never infer, compute, or guess. If the document does not state the field, set found=false, value=null, evidence=null and give a short reason.",
    "5. When found=true, reason is null.",
  ].join("\n");
  const user = [
    `Document type: ${documentType}`,
    "Fields:",
    fieldLines,
    "",
    "Document text:",
    "<<<",
    text,
    ">>>",
  ].join("\n");
  return { system, user };
}

/** JSON Schema for Groq/OpenAI strict structured outputs: every property required, nullable via type arrays. */
export function extractionJsonSchema(fields: readonly FieldSpec[]): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["fields"],
    properties: {
      fields: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["field_key", "found", "value", "evidence", "reason"],
          properties: {
            field_key: { type: "string", enum: fields.map((field) => field.field) },
            found: { type: "boolean" },
            value: { type: ["string", "null"] },
            evidence: { type: ["string", "null"] },
            reason: { type: ["string", "null"] },
          },
        },
      },
    },
  };
}

export const llmFieldSchema = z.object({
  field_key: z.string(),
  found: z.boolean(),
  value: z.string().nullable(),
  evidence: z.string().nullable(),
  reason: z.string().nullable(),
});

export const llmOutputSchema = z.object({ fields: z.array(llmFieldSchema) });
export type LlmOutput = z.infer<typeof llmOutputSchema>;
