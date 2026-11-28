import { describe, expect, it } from "vitest";
import {
  computeProgress,
  decideCarryOver,
  decideStaleExtraction,
  deriveReviewState,
  normalize,
  normalizeWithMap,
  parseDate,
  trustedValue,
  validateEvidence,
  valueWarning,
  type PreviousValue,
} from "./index.js";
import { invoiceV1, invoiceV2 } from "./test-fixtures.js";

describe("normalize", () => {
  it("collapses whitespace and unifies quotes, dashes, ligatures, invisible characters", () => {
    expect(normalize("  Dana\n  Okafor  ")).toBe("Dana Okafor");
    expect(normalize("“Tenant” — Landlord’s")).toBe('"Tenant" - Landlord\'s');
    expect(normalize("ﬁle of­​fice")).toBe("file office");
  });

  it("maps every normalized character back to its raw position", () => {
    const raw = "a\n\n  b“c";
    const { text, map } = normalizeWithMap(raw);
    expect(text).toBe('a b"c');
    expect([...text].map((_, i) => raw[map[i] ?? -1])).toEqual(["a", "\n", "b", "“", "c"]);
  });
});

describe("validateEvidence", () => {
  it("accepts a quote that differs from the PDF text only in line breaks", () => {
    const lease = "monthly rent of $2,350.00, due on\nthe first day";
    const check = validateEvidence(lease, "monthly rent of $2,350.00, due on the first day");
    expect(check).toEqual({ ok: true, start: 0, end: lease.length });
  });

  it("returns raw offsets that slice out exactly the quoted line", () => {
    const check = validateEvidence(invoiceV1, "Total Due: $5,230.29");
    expect(check.ok).toBe(true);
    if (check.ok) expect(invoiceV1.slice(check.start, check.end)).toBe("Total Due: $5,230.29");
  });

  it("rejects a hallucinated quote, an altered digit, and a missing or tiny quote", () => {
    expect(validateEvidence(invoiceV1, "Median household income: $84,000")).toEqual({
      ok: false,
      reason: "evidence_not_found",
    });
    expect(validateEvidence(invoiceV1, "Total Due: $5,230.28")).toMatchObject({ ok: false });
    expect(validateEvidence(invoiceV1, "total due: $5,230.29")).toMatchObject({ ok: false });
    expect(validateEvidence(invoiceV1, null)).toEqual({ ok: false, reason: "evidence_missing" });
    expect(validateEvidence(invoiceV1, " 4 ")).toEqual({ ok: false, reason: "evidence_too_short" });
  });
});

describe("valueWarning", () => {
  it("accepts money, numbers, percents and dates in a different format than printed", () => {
    expect(valueWarning("5230.29", "Total Due: $5,230.29", "money")).toBeNull();
    expect(valueWarning("24", "twenty-four (24)\nmonths", "number")).toBeNull();
    expect(valueWarning("4.2%", "vacancy rate declined to 4.2%", "percent")).toBeNull();
    expect(valueWarning("2025-03-01", "commencing on March 1, 2025", "date")).toBeNull();
    expect(valueWarning("Dana Okafor", 'and Dana Okafor ("Tenant")', "string")).toBeNull();
  });

  it("warns when the value is not what the quote says", () => {
    expect(valueWarning("5230.00", "Total Due: $5,230.29", "money")).toBe("value_not_in_evidence");
    expect(valueWarning("2025-03-02", "commencing on March 1, 2025", "date")).toBe("value_not_in_evidence");
    expect(valueWarning("Harborview", 'and Dana Okafor ("Tenant")', "string")).toBe("value_not_in_evidence");
    expect(valueWarning("soon", "Due Date: 2025-10-14", "date")).toBe("value_not_a_date");
  });

  it("parses common date formats", () => {
    expect(parseDate("Feb 28, 2027")).toBe("2027-02-28");
    expect(parseDate("1 March 2025")).toBe("2025-03-01");
    expect(parseDate("3/1/2025")).toBe("2025-03-01");
    expect(parseDate("2025-02-30")).toBeNull();
  });
});

describe("review state", () => {
  const approve = { decision: "approve" as const, value: null, carriedFromReviewId: null };
  const correct = { decision: "correct" as const, value: "$5,000.00", carriedFromReviewId: null };
  const carried = { ...approve, carriedFromReviewId: "r1" };

  it("derives state from the latest review", () => {
    expect(deriveReviewState([])).toBe("pending");
    expect(deriveReviewState([approve])).toBe("approved");
    expect(deriveReviewState([approve, correct])).toBe("corrected");
    expect(deriveReviewState([carried])).toBe("carried_over");
    expect(deriveReviewState([carried, approve])).toBe("approved");
  });

  it("trusts the latest correction, else the extraction", () => {
    expect(trustedValue("$5,230.29", [])).toBe("$5,230.29");
    expect(trustedValue("$5,230.29", [correct])).toBe("$5,000.00");
    expect(trustedValue("$5,230.29", [correct, approve])).toBe("$5,230.29");
  });

  it("counts progress", () => {
    expect(
      computeProgress([{ reviews: [] }, { reviews: [approve] }, { reviews: [correct] }, { reviews: [carried] }]),
    ).toEqual({ pending: 1, approved: 1, corrected: 1, carriedOver: 1 });
  });
});

describe("decideCarryOver", () => {
  const review = { id: "r1", decision: "approve" as const, value: null, note: null };
  const prev = (overrides: Partial<PreviousValue> = {}): PreviousValue => ({
    id: "v1",
    fieldKey: "invoice_number",
    value: "INV-2025-0847",
    evidence: "Invoice Number: INV-2025-0847",
    reviews: [review],
    ...overrides,
  });

  it("carries a review when the quote survives and the value is the same, wherever the text moved", () => {
    const shifted = normalize(`NEW PREAMBLE PARAGRAPH\n\n${invoiceV1}`);
    const decision = decideCarryOver(
      prev(),
      { fieldKey: "invoice_number", value: "INV-2025-0847", evidence: "INV-2025-0847" },
      shifted,
    );
    expect(decision).toEqual({
      kind: "unchanged",
      previousValueId: "v1",
      carriedReview: { decision: "approve", value: null, note: null, carriedFromReviewId: "r1" },
    });
  });

  it("carries a correction with its value and note", () => {
    const corrected = { id: "r2", decision: "correct" as const, value: "INV-2025-0847-A", note: "client ref" };
    const decision = decideCarryOver(
      prev({ reviews: [review, corrected] }),
      { fieldKey: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847" },
      normalize(invoiceV2),
    );
    expect(decision.carriedReview).toEqual({
      decision: "correct",
      value: "INV-2025-0847-A",
      note: "client ref",
      carriedFromReviewId: "r2",
    });
  });

  it("does not carry when the old quote is gone, the value changed, or either side is a gap", () => {
    const text = normalize(invoiceV2);
    const due = prev({ fieldKey: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14" });
    expect(decideCarryOver(due, { fieldKey: "due_date", value: "2025-11-13", evidence: "Due Date: 2025-11-13" }, text))
      .toEqual({ kind: "changed", previousValueId: "v1", carriedReview: null });
    // Same quote still present but the model reports a different value.
    expect(
      decideCarryOver(prev(), { fieldKey: "invoice_number", value: "INV-2025-0848", evidence: "Invoice Number: INV-2025-0847" }, text).kind,
    ).toBe("changed");
    expect(decideCarryOver(prev({ value: null, evidence: null }), { fieldKey: "invoice_number", value: null, evidence: null }, text).kind).toBe("changed");
  });

  it("leaves an unchanged but never-reviewed field pending, and marks new fields", () => {
    const decision = decideCarryOver(
      prev({ reviews: [] }),
      { fieldKey: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847" },
      normalize(invoiceV2),
    );
    expect(decision).toEqual({ kind: "unchanged", previousValueId: "v1", carriedReview: null });
    expect(decideCarryOver(undefined, { fieldKey: "x", value: "1", evidence: "x 1" }, "").kind).toBe("new");
  });

  it("fixture: reviewing invoice v1 then uploading v2 leaves exactly due_date and total_amount to re-review", () => {
    const v1: Record<string, [string, string]> = {
      invoice_number: ["INV-2025-0847", "Invoice Number: INV-2025-0847"],
      issue_date: ["2025-09-14", "Issue Date: 2025-09-14"],
      due_date: ["2025-10-14", "Due Date: 2025-10-14"],
      vendor_name: ["Meridian Office Supplies LLC", "MERIDIAN OFFICE SUPPLIES LLC"],
      total_amount: ["5230.29", "Total Due: $5,230.29"],
    };
    // The model is free to cite v2 differently; only v1's quotes are compared against v2's text.
    const v2: Record<string, [string, string]> = {
      invoice_number: ["INV-2025-0847", "INV-2025-0847"],
      issue_date: ["2025-09-14", "Issue Date: 2025-09-14"],
      due_date: ["2025-11-13", "Due Date: 2025-11-13"],
      vendor_name: ["Meridian Office Supplies LLC", "MERIDIAN OFFICE SUPPLIES LLC\n482 Commerce Way"],
      total_amount: ["6126.45", "Total Due: $6,126.45"],
    };
    for (const [, evidence] of Object.values(v1)) expect(validateEvidence(invoiceV1, evidence).ok).toBe(true);
    for (const [, evidence] of Object.values(v2)) expect(validateEvidence(invoiceV2, evidence).ok).toBe(true);

    const text = normalize(invoiceV2);
    const pending = Object.entries(v2)
      .filter(([key, [value, evidence]]) => {
        const [prevValue, prevEvidence] = v1[key] ?? ["", ""];
        const decision = decideCarryOver(
          { id: key, fieldKey: key, value: prevValue, evidence: prevEvidence, reviews: [{ id: `r-${key}`, decision: "approve", value: null, note: null }] },
          { fieldKey: key, value, evidence },
          text,
        );
        return decision.carriedReview === null;
      })
      .map(([key]) => key);
    expect(pending).toEqual(["due_date", "total_amount"]);
  });
});

describe("decideStaleExtraction", () => {
  it("leaves a live heartbeat, requeues a stale one, fails after the attempt cap", () => {
    expect(decideStaleExtraction({ msSinceHeartbeat: 5_000, attemptCount: 1 })).toBe("leave");
    expect(decideStaleExtraction({ msSinceHeartbeat: 60_000, attemptCount: 1 })).toBe("requeue");
    expect(decideStaleExtraction({ msSinceHeartbeat: 60_000, attemptCount: 2 })).toBe("requeue");
    expect(decideStaleExtraction({ msSinceHeartbeat: 60_000, attemptCount: 3 })).toBe("fail");
    expect(decideStaleExtraction({ msSinceHeartbeat: null, attemptCount: 1 })).toBe("requeue");
  });
});
