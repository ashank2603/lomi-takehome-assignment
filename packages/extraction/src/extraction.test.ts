import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createLlmClientFromEnv,
  extractionJsonSchema,
  fakeExtract,
  FakeLlmClient,
  LlmResponseError,
  loadFieldSpecs,
  parsePdfText,
  validateExtraction,
} from "./index.js";

const fixtures = fileURLToPath(new URL("../../../fixtures", import.meta.url));
const specs = loadFieldSpecs(fixtures);
const pdfText = (name: string) => parsePdfText(new Uint8Array(readFileSync(`${fixtures}/documents/${name}`)));

describe("pdf + fake extraction + validation on the fixtures", () => {
  it("extracts every invoice field with verified evidence and offsets", async () => {
    const text = await pdfText("invoice-001.pdf");
    const values = validateExtraction(fakeExtract(specs.invoice ?? [], text), specs.invoice ?? [], text);
    expect(values.map((value) => [value.fieldKey, value.value, value.gapReason])).toEqual([
      ["invoice_number", "INV-2025-0847", null],
      ["issue_date", "2025-09-14", null],
      ["due_date", "2025-10-14", null],
      ["vendor_name", "MERIDIAN OFFICE SUPPLIES LLC", null],
      ["total_amount", "5230.29", null],
    ]);
    const total = values[4];
    expect(total && text.slice(total.evidenceStart ?? 0, total.evidenceEnd ?? 0)).toBe("Total Due: $5,230.29");
    expect(values.every((value) => value.warning === null)).toBe(true);
  });

  it("returns the market report's median household income as a gap, never a guess", async () => {
    const text = await pdfText("market-report-excerpt-001.pdf");
    const fields = specs.market_report ?? [];
    const values = validateExtraction(fakeExtract(fields, text), fields, text);
    const income = values.find((value) => value.fieldKey === "median_household_income");
    expect(income).toMatchObject({ value: null, gapReason: expect.stringMatching(/^not_found/) as unknown });
    expect(values.filter((value) => value.value !== null)).toHaveLength(5);
  });

  it("turns a hallucinated quote into a gap and keeps the quote for the reviewer", async () => {
    const text = await pdfText("market-report-excerpt-001.pdf");
    const fields = specs.market_report ?? [];
    const values = validateExtraction(fakeExtract(fields, text, ["median_household_income"]), fields, text);
    expect(values.find((value) => value.fieldKey === "median_household_income")).toMatchObject({
      value: null,
      gapReason: "evidence_not_found",
      evidence: "Median household income: $84,000",
    });
  });

  it("parses the lease, including a quote that spans a line break", async () => {
    const text = await pdfText("lease-excerpt-001.pdf");
    const fields = specs.lease ?? [];
    const values = validateExtraction(fakeExtract(fields, text), fields, text);
    expect(Object.fromEntries(values.map((value) => [value.fieldKey, value.value]))).toEqual({
      tenant_name: "Dana Okafor",
      monthly_rent: "2350.00",
      security_deposit: "3525.00",
      lease_start: "2025-03-01",
      term_months: "24",
    });
  });

  it("marks an omitted field and a model-reported value that its quote does not support", () => {
    const fields = specs.invoice ?? [];
    const text = "Invoice Number: INV-1\nTotal Due: $10.00";
    const values = validateExtraction(
      {
        fields: [
          { field_key: "invoice_number", found: true, value: "INV-1", evidence: "Invoice Number: INV-1", reason: null },
          { field_key: "total_amount", found: true, value: "12.00", evidence: "Total Due: $10.00", reason: null },
        ],
      },
      fields,
      text,
    );
    expect(values.find((value) => value.fieldKey === "due_date")?.gapReason).toBe("model_omitted_field");
    expect(values.find((value) => value.fieldKey === "total_amount")).toMatchObject({
      value: "12.00",
      warning: "value_not_in_evidence",
    });
  });
});

describe("clients", () => {
  it("rejects malformed model output as an LlmResponseError carrying the raw text", async () => {
    const client = new FakeLlmClient({ rawOverride: "not json" });
    await expect(client.extract({ documentType: "invoice", fields: specs.invoice ?? [], text: "x" })).rejects.toBeInstanceOf(
      LlmResponseError,
    );
  });

  it("builds a strict schema where every property is required", () => {
    const schema = extractionJsonSchema(specs.invoice ?? []) as {
      properties: { fields: { items: { required: string[]; properties: Record<string, unknown> } } };
    };
    const item = schema.properties.fields.items;
    expect(item.required.sort()).toEqual(Object.keys(item.properties).sort());
  });

  it("falls back to the fake client with a warning when the key is missing", () => {
    const warnings: string[] = [];
    const client = createLlmClientFromEnv({ LLM_PROVIDER: "groq" }, (message) => warnings.push(message));
    expect(client.model).toBe("fake");
    expect(warnings[0]).toMatch(/GROQ_API_KEY/);
    expect(createLlmClientFromEnv({ LLM_PROVIDER: "groq", GROQ_API_KEY: "k" }).model).toBe("openai/gpt-oss-120b");
  });
});
