import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { decideCarryOver, extractionTiming, normalize, type PreviousValue } from "@lomi/core";
import type { PrismaClient } from "@lomi/db";
import {
  LlmResponseError,
  parsePdfText,
  validateExtraction,
  type FieldSpecs,
  type LlmClient,
} from "@lomi/extraction";

export interface ExtractDeps {
  prisma: PrismaClient;
  llm: LlmClient;
  fieldSpecs: FieldSpecs;
  heartbeatMs?: number;
  log?: (message: string, meta?: Record<string, unknown>) => void;
}

export type ExtractOutcome = "skipped" | "succeeded" | "failed" | "fenced_out";

interface ClaimedVersion {
  id: string;
  document_id: string;
  version_number: number;
  pdf_path: string;
  parsed_text: string | null;
  attempt_count: number;
  type: string;
}

class ClaimLostError extends Error {
  constructor() {
    super("claim lost: another worker or the reconciler took this version");
    this.name = "ClaimLostError";
  }
}

/**
 * Runs one extraction attempt for a version. Safe to call any number of times,
 * concurrently, for the same version:
 *  - claim: only a 'queued' row can be claimed, and the claim writes a fresh
 *    attempt_id (fencing token);
 *  - commit: values are written in the same transaction that flips status to
 *    'extracted', and only if attempt_id still equals ours. A worker that lost its
 *    lease (crash, pause, reconciler requeue) commits nothing.
 */
export async function extractVersion(deps: ExtractDeps, versionId: string): Promise<ExtractOutcome> {
  const { prisma, llm } = deps;
  const log = deps.log ?? (() => {});
  const attemptId = randomUUID();

  const claimed = await prisma.$queryRaw<ClaimedVersion[]>`
    UPDATE document_versions v
    SET status = 'extracting',
        attempt_count = v.attempt_count + 1,
        attempt_id = ${attemptId},
        heartbeat_at = now(),
        error_message = NULL
    FROM documents d
    WHERE v.id = CAST(${versionId} AS uuid) AND v.status = 'queued' AND d.id = v.document_id
    RETURNING v.id::text AS id, v.document_id, v.version_number, v.pdf_path, v.parsed_text, v.attempt_count, d.type
  `;
  const version = claimed[0];
  if (!version) return "skipped";

  await prisma.extractionAttempt.create({
    data: {
      id: attemptId,
      versionId,
      attemptNumber: version.attempt_count,
      model: llm.model,
      outcome: "running",
    },
  });
  log("claimed", { versionId, attemptId, attempt: version.attempt_count });

  const controller = new AbortController();
  const heartbeat = setInterval(() => {
    prisma.$executeRaw`
      UPDATE document_versions SET heartbeat_at = now()
      WHERE id = CAST(${versionId} AS uuid) AND attempt_id = ${attemptId}
    `.then(
      (count) => {
        if (count === 0) controller.abort(new ClaimLostError());
      },
      () => {
        // A transient DB error is not proof the claim is lost; the next beat retries.
      },
    );
  }, deps.heartbeatMs ?? extractionTiming.heartbeatMs);

  let prompt: string | null = null;
  let rawResponse: string | null = null;

  try {
    const fields = deps.fieldSpecs[version.type];
    if (!fields) throw new Error(`No expected fields configured for document type "${version.type}"`);

    // Parsed text is stored once per version and never changes, so evidence
    // validation and the review UI for version N always use version N's text.
    let text = version.parsed_text;
    if (text === null) {
      text = await parsePdfText(new Uint8Array(await readFile(version.pdf_path)));
      await prisma.$executeRaw`
        UPDATE document_versions SET parsed_text = ${text}
        WHERE id = CAST(${versionId} AS uuid) AND attempt_id = ${attemptId} AND parsed_text IS NULL
      `;
    }
    if (controller.signal.aborted) throw new ClaimLostError();

    const response = await llm.extract({ documentType: version.type, fields, text, signal: controller.signal });
    prompt = response.prompt;
    rawResponse = response.rawResponse;
    const validated = validateExtraction(response.output, fields, text);
    const parsedText = text;

    const committed = await prisma.$transaction(async (tx) => {
      // The fence. Zero rows: someone else owns this version now.
      const fenced = await tx.$executeRaw`
        UPDATE document_versions
        SET status = 'extracted', extracted_at = now(), attempt_id = NULL, heartbeat_at = NULL, error_message = NULL
        WHERE id = CAST(${versionId} AS uuid) AND status = 'extracting' AND attempt_id = ${attemptId}
      `;
      if (fenced === 0) return false;

      // Carry-over base: the latest already-extracted older version, read inside
      // this transaction so reviews saved on it up to now are included.
      const base = await tx.documentVersion.findFirst({
        where: { documentId: version.document_id, versionNumber: { lt: version.version_number }, status: "extracted" },
        orderBy: { versionNumber: "desc" },
        include: { values: { include: { reviews: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } } },
      });
      const previousByKey = new Map<string, PreviousValue>(
        (base?.values ?? []).map((value) => [
          value.fieldKey,
          {
            id: value.id,
            fieldKey: value.fieldKey,
            value: value.value,
            evidence: value.evidence,
            reviews: value.reviews.map((review) => ({
              id: review.id,
              decision: review.decision,
              value: review.value,
              note: review.note,
            })),
          },
        ]),
      );
      const newText = normalize(parsedText);
      const reviewerOf = new Map((base?.values ?? []).flatMap((value) => value.reviews.map((review) => [review.id, review.reviewerId] as const)));
      let carried = 0;

      for (const field of validated) {
        const decision = decideCarryOver(previousByKey.get(field.fieldKey), field, newText);
        const inserted = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO extracted_values (
            id, version_id, field_key, value, gap_reason, evidence, evidence_start, evidence_end, warning, previous_value_id, created_at
          ) VALUES (
            gen_random_uuid(), CAST(${versionId} AS uuid), ${field.fieldKey}, ${field.value}, ${field.gapReason},
            ${field.evidence}, ${field.evidenceStart}, ${field.evidenceEnd}, ${field.warning},
            CAST(${decision.previousValueId} AS uuid), now()
          )
          ON CONFLICT (version_id, field_key) DO NOTHING
          RETURNING id::text AS id
        `;
        const valueId = inserted[0]?.id;
        if (valueId !== undefined && decision.carriedReview) {
          await tx.review.create({
            data: {
              valueId,
              decision: decision.carriedReview.decision,
              value: decision.carriedReview.value,
              note: decision.carriedReview.note,
              carriedFromReviewId: decision.carriedReview.carriedFromReviewId,
              // Traceability: the decision is still the original reviewer's.
              reviewerId: reviewerOf.get(decision.carriedReview.carriedFromReviewId) ?? null,
            },
          });
          carried += 1;
        }
      }

      await tx.auditEvent.create({
        data: {
          actorId: null,
          actorLabel: "System (worker)",
          action: "extraction.succeeded",
          documentId: version.document_id,
          versionId,
          details: {
            version: version.version_number,
            attempt: version.attempt_count,
            model: response.model,
            fields: validated.length,
            gaps: validated.filter((field) => field.value === null).length,
            warnings: validated.filter((field) => field.warning !== null).length,
            carriedOver: carried,
            baseVersion: base?.versionNumber ?? null,
          },
        },
      });

      await tx.extractionAttempt.update({
        where: { id: attemptId },
        data: { outcome: "succeeded", model: response.model, prompt, rawResponse, finishedAt: new Date() },
      });
      return true;
    });

    if (!committed) {
      await finishAttempt(prisma, attemptId, "fenced_out", "commit rejected: claim was lost", prompt, rawResponse);
      log("fenced out at commit", { versionId, attemptId });
      return "fenced_out";
    }
    log("extracted", { versionId, attemptId, fields: validated.length });
    return "succeeded";
  } catch (error) {
    if (error instanceof LlmResponseError) {
      prompt = error.prompt;
      rawResponse = error.rawResponse;
    }
    const lostClaim = error instanceof ClaimLostError || controller.signal.reason instanceof ClaimLostError;
    if (lostClaim) {
      await finishAttempt(prisma, attemptId, "fenced_out", new ClaimLostError().message, prompt, rawResponse);
      return "fenced_out";
    }

    const message = errorMessage(error);
    // Failure is a state: visible on the document and retryable. Fenced too, so a
    // stale worker cannot mark a version failed after someone else took it.
    const marked = await prisma.$executeRaw`
      UPDATE document_versions
      SET status = 'failed', error_message = ${message}, attempt_id = NULL, heartbeat_at = NULL
      WHERE id = CAST(${versionId} AS uuid) AND status = 'extracting' AND attempt_id = ${attemptId}
    `;
    await finishAttempt(prisma, attemptId, marked === 0 ? "fenced_out" : "failed", message, prompt, rawResponse);
    if (marked > 0) {
      await prisma.auditEvent.create({
        data: {
          actorId: null,
          actorLabel: "System (worker)",
          action: "extraction.failed",
          documentId: version.document_id,
          versionId,
          details: { version: version.version_number, attempt: version.attempt_count, error: message },
        },
      });
    }
    log("failed", { versionId, attemptId, error: message });
    return marked === 0 ? "fenced_out" : "failed";
  } finally {
    clearInterval(heartbeat);
  }
}

async function finishAttempt(
  prisma: PrismaClient,
  attemptId: string,
  outcome: "failed" | "fenced_out",
  message: string,
  prompt: string | null,
  rawResponse: string | null,
): Promise<void> {
  // Only a running attempt is closed here; if the reconciler already marked it
  // abandoned, that record of what happened stays.
  await prisma.extractionAttempt.updateMany({
    where: { id: attemptId, outcome: "running" },
    data: { outcome, errorMessage: message, prompt, rawResponse, finishedAt: new Date() },
  });
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.length > 1000 ? `${message.slice(0, 1000)}…` : message;
}
