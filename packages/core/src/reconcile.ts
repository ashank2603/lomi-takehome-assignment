/** Timings for leases. LLM timeout < stale threshold, so a timed-out call fits in one lease. */
export const extractionTiming = {
  heartbeatMs: 10_000,
  staleMs: 45_000,
  llmTimeoutMs: 30_000,
  reconcileEveryMs: 15_000,
  /** A queued row younger than this is assumed to still be in flight from the API's enqueue. */
  requeueGraceMs: 5_000,
  maxAttempts: 3,
} as const;

export type StaleAction = "leave" | "requeue" | "fail";

/**
 * What the reconciler does with a version in 'extracting'. The age is measured
 * by the database (now() - heartbeat_at) so worker clocks never matter.
 */
export function decideStaleExtraction(input: {
  /** null when the row has no heartbeat at all. */
  msSinceHeartbeat: number | null;
  attemptCount: number;
  staleMs?: number;
  maxAttempts?: number;
}): StaleAction {
  const staleMs = input.staleMs ?? extractionTiming.staleMs;
  const maxAttempts = input.maxAttempts ?? extractionTiming.maxAttempts;
  if (input.msSinceHeartbeat !== null && input.msSinceHeartbeat < staleMs) return "leave";
  return input.attemptCount >= maxAttempts ? "fail" : "requeue";
}
