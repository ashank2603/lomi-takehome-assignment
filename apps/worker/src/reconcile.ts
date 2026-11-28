import { decideStaleExtraction, extractionTiming } from "@lomi/core";
import type { PrismaClient } from "@lomi/db";

export interface ReconcileDeps {
  prisma: PrismaClient;
  enqueue: (versionId: string) => Promise<void>;
  staleMs?: number;
  maxAttempts?: number;
  requeueGraceMs?: number;
  log?: (message: string, meta?: Record<string, unknown>) => void;
}

export interface ReconcileResult {
  requeued: string[];
  failed: string[];
  enqueued: string[];
}

/** Arbitrary constant: only one reconciler pass runs at a time across worker replicas. */
const RECONCILE_LOCK = 734_119;

/**
 * Rebuilds the queue from Postgres. Run on boot and on an interval.
 *  - 'extracting' with a stale heartbeat: back to 'queued', or 'failed' after the
 *    attempt cap, so nothing stays extracting without a live worker.
 *  - 'queued': enqueued again. The job id dedupes against jobs Redis still has;
 *    after a FLUSHALL or a lost enqueue this is what restarts the work.
 * 'extracted' and 'failed' rows are never touched.
 */
export async function reconcileOnce(deps: ReconcileDeps): Promise<ReconcileResult> {
  const staleMs = deps.staleMs ?? extractionTiming.staleMs;
  const maxAttempts = deps.maxAttempts ?? extractionTiming.maxAttempts;
  const graceMs = deps.requeueGraceMs ?? extractionTiming.requeueGraceMs;
  const log = deps.log ?? (() => {});

  const result = await deps.prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${RECONCILE_LOCK}) AS locked`;
    if (!locked[0]?.locked) return null;

    // Ages are computed by Postgres so worker clocks never matter.
    const stale = await tx.$queryRaw<
      { id: string; document_id: string; version_number: number; attempt_id: string | null; attempt_count: number; ms_since_heartbeat: number | null }[]
    >`
      SELECT id::text AS id, document_id, version_number, attempt_id, attempt_count,
             (EXTRACT(EPOCH FROM (now() - heartbeat_at)) * 1000)::float8 AS ms_since_heartbeat
      FROM document_versions
      WHERE status = 'extracting'
        AND (heartbeat_at IS NULL OR heartbeat_at < now() - make_interval(secs => ${staleMs / 1000}::float8))
      FOR UPDATE SKIP LOCKED
    `;

    const requeued: string[] = [];
    const failed: string[] = [];
    for (const row of stale) {
      const action = decideStaleExtraction({
        msSinceHeartbeat: row.ms_since_heartbeat,
        attemptCount: row.attempt_count,
        staleMs,
        maxAttempts,
      });
      if (action === "leave") continue;
      if (action === "fail") {
        await tx.$executeRaw`
          UPDATE document_versions
          SET status = 'failed', attempt_id = NULL, heartbeat_at = NULL,
              error_message = ${`Extraction abandoned: the worker stopped responding on ${row.attempt_count} attempts. Retry to try again.`}
          WHERE id = CAST(${row.id} AS uuid) AND status = 'extracting'
        `;
        failed.push(row.id);
      } else {
        await tx.$executeRaw`
          UPDATE document_versions
          SET status = 'queued', attempt_id = NULL, heartbeat_at = NULL
          WHERE id = CAST(${row.id} AS uuid) AND status = 'extracting'
        `;
        requeued.push(row.id);
      }
      await tx.auditEvent.create({
        data: {
          actorId: null,
          actorLabel: "System (reconciler)",
          action: "extraction.abandoned",
          documentId: row.document_id,
          versionId: row.id,
          details: { version: row.version_number, attempt: row.attempt_count, outcome: action === "fail" ? "failed" : "requeued" },
        },
      });
      if (row.attempt_id !== null) {
        await tx.extractionAttempt.updateMany({
          where: { id: row.attempt_id, outcome: "running" },
          data: { outcome: "abandoned", errorMessage: "heartbeat went stale", finishedAt: new Date() },
        });
      }
    }

    const queued = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM document_versions
      WHERE status = 'queued' AND (attempt_count > 0 OR created_at < now() - make_interval(secs => ${graceMs / 1000}::float8))
      ORDER BY created_at
    `;
    return { requeued, failed, toEnqueue: queued.map((row) => row.id) };
  });

  if (!result) return { requeued: [], failed: [], enqueued: [] };

  const enqueued: string[] = [];
  for (const versionId of result.toEnqueue) {
    try {
      await deps.enqueue(versionId);
      enqueued.push(versionId);
    } catch (error) {
      log("reconcile enqueue failed", { versionId, error: String(error) });
    }
  }
  if (result.requeued.length + result.failed.length > 0) {
    log("reconciled stale extractions", { requeued: result.requeued, failed: result.failed });
  }
  return { requeued: result.requeued, failed: result.failed, enqueued };
}
