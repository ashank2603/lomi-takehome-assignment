import { parseDate } from "@lomi/core";
import type { FieldSpec } from "./fields.js";
import type { ExtractRequest, ExtractResponse, LlmClient } from "./client.js";
import { buildPrompt, type LlmOutput } from "./prompt.js";

/**
 * Deterministic stand-in for the LLM, built from label patterns in the fixture
 * documents. Used by tests and for an offline boot without an API key. It is not
 * the extraction strategy: real runs use the LLM.
 */
const PATTERNS: Record<string, RegExp> = {
  invoice_number: /Invoice Number:\s*(\S+)/,
  issue_date: /Issue Date:\s*(\d{4}-\d{2}-\d{2})/,
  due_date: /Due Date:\s*(\d{4}-\d{2}-\d{2})/,
  vendor_name: /^([A-Z][A-Z &.,]+ (?:LLC|INC|LP|LTD)\.?)$/m,
  total_amount: /Total Due:\s*\$([\d,]+\.\d{2})/,
  tenant_name: /and ([A-Z][a-z]+ [A-Z][a-z]+) \("Tenant"\)/,
  monthly_rent: /monthly rent of \$([\d,]+\.\d{2})/,
  security_deposit: /sum of \$([\d,]+\.\d{2}) as a security deposit/,
  lease_start: /commencing on ([A-Z][a-z]+ \d{1,2}, \d{4})/,
  term_months: /\((\d+)\)\s*months/,
  report_quarter: /Reporting Period:\s*(Q\d \d{4})/,
  market_area: /Market Area:\s*(.+)/,
  vacancy_rate: /vacancy rate declined to ([\d.]+)%/,
  average_rent_1br: /one-bedroom unit reached \$([\d,]+)/,
  year_over_year_rent_growth: /year-over-year increase of ([\d.]+)%/,
};

export interface FakeClientOptions {
  /** Throw this instead of answering (LLM outage). */
  failWith?: Error;
  /** Return a quote that is not in the document for these fields (hallucination). */
  hallucinate?: readonly string[];
  /** Return this raw text instead of JSON (malformed response). */
  rawOverride?: string;
  /** Wait before answering; honours the abort signal. */
  delayMs?: number;
}

function formatValue(raw: string, field: FieldSpec): string {
  if (field.type === "money" || field.type === "number") return raw.replace(/,/g, "");
  if (field.type === "date") return parseDate(raw) ?? raw;
  return raw.trim();
}

export function fakeExtract(fields: readonly FieldSpec[], text: string, hallucinate: readonly string[] = []): LlmOutput {
  return {
    fields: fields.map((field) => {
      if (hallucinate.includes(field.field)) {
        return {
          field_key: field.field,
          found: true,
          value: "84000",
          evidence: "Median household income: $84,000",
          reason: null,
        };
      }
      const match = PATTERNS[field.field]?.exec(text);
      const captured = match?.[1];
      if (!match || captured === undefined) {
        return { field_key: field.field, found: false, value: null, evidence: null, reason: "Not stated in the document" };
      }
      return { field_key: field.field, found: true, value: formatValue(captured, field), evidence: match[0], reason: null };
    }),
  };
}

export class FakeLlmClient implements LlmClient {
  readonly model = "fake";
  calls = 0;

  constructor(private readonly options: FakeClientOptions = {}) {}

  async extract(request: ExtractRequest): Promise<ExtractResponse> {
    this.calls += 1;
    const { system, user } = buildPrompt(request.documentType, request.fields, request.text);
    const prompt = `SYSTEM:\n${system}\n\nUSER:\n${user}`;
    if (this.options.delayMs) await sleep(this.options.delayMs, request.signal);
    if (this.options.failWith) throw this.options.failWith;
    if (this.options.rawOverride !== undefined) {
      const { parseLlmOutput } = await import("./client.js");
      return { model: this.model, prompt, rawResponse: this.options.rawOverride, output: parseLlmOutput(this.options.rawOverride, prompt) };
    }
    const output = fakeExtract(request.fields, request.text, this.options.hallucinate);
    return { model: this.model, prompt, rawResponse: JSON.stringify(output), output };
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });
}
