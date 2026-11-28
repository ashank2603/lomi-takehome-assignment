import { Queue, Worker, type ConnectionOptions } from "bullmq";

export const packageId = "@lomi/queue" as const;

/**
 * The extract-job contract. This package is the only place that calls queue.add,
 * so the API (producer) and the worker (consumer) cannot disagree on names,
 * ids, or options.
 *
 * Redis only delivers work. The durable record of pending work is the
 * document_versions row with status 'queued'; the worker's reconciler re-enqueues
 * from Postgres, so losing every job in Redis (FLUSHALL) loses nothing.
 */
export const EXTRACT_QUEUE = "extraction" as const;
export const EXTRACT_JOB = "extract" as const;

export interface ExtractJobPayload {
  versionId: string;
}

/** BullMQ rejects custom ids that contain ":", so the separator is "-". */
export function extractJobId(versionId: string): string {
  return `extract-${versionId}`;
}

/**
 * removeOnComplete/removeOnFail: a finished job leaves no record behind, so a
 * later enqueue of the same id (retry, reconciler) creates a new job instead of
 * being ignored as a duplicate. While a job is still waiting or active, the same
 * id is a no-op, which is the deduplication we want.
 *
 * attempts: 1 — BullMQ never retries. Postgres status is the only retry system.
 */
export const extractJobOptions = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
} as const;

export function redisConnection(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl);
  const db = url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0;
  return {
    host: url.hostname,
    port: url.port.length > 0 ? Number(url.port) : 6379,
    ...(url.username.length > 0 ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password.length > 0 ? { password: decodeURIComponent(url.password) } : {}),
    ...(Number.isInteger(db) && db > 0 ? { db } : {}),
    // Required by BullMQ workers; harmless for producers.
    maxRetriesPerRequest: null,
  };
}

export type ExtractQueue = Queue<ExtractJobPayload, unknown, typeof EXTRACT_JOB>;

export function createExtractQueue(redisUrl: string): ExtractQueue {
  return new Queue<ExtractJobPayload, unknown, typeof EXTRACT_JOB>(EXTRACT_QUEUE, {
    connection: redisConnection(redisUrl),
  });
}

/** True when Redis answers a queue command within the timeout. Used by /health. */
export async function isQueueReachable(queue: ExtractQueue, timeoutMs = 2000): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([queue.getJobCounts("waiting").then(() => true), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** What the API needs from the queue. Tests pass a fake. */
export interface ExtractEnqueuer {
  enqueue(versionId: string): Promise<void>;
  close(): Promise<void>;
}

export function bullmqEnqueuer(queue: ExtractQueue): ExtractEnqueuer {
  return {
    async enqueue(versionId) {
      await queue.add(EXTRACT_JOB, { versionId }, { ...extractJobOptions, jobId: extractJobId(versionId) });
    },
    async close() {
      await queue.close();
    },
  };
}

/** For tests and for a process started without Redis. */
export function recordingEnqueuer(): ExtractEnqueuer & { enqueued: string[] } {
  const enqueued: string[] = [];
  return {
    enqueued,
    enqueue(versionId) {
      enqueued.push(versionId);
      return Promise.resolve();
    },
    close() {
      return Promise.resolve();
    },
  };
}

/**
 * Consumer side of the contract. The handler must not throw for an extraction
 * failure: that outcome is written to Postgres as status 'failed'. A throw here
 * only means the job is dropped; the reconciler will find the row again.
 */
export function createExtractWorker(
  redisUrl: string,
  handler: (payload: ExtractJobPayload) => Promise<void>,
  concurrency = 2,
): Worker<ExtractJobPayload, void, typeof EXTRACT_JOB> {
  return new Worker<ExtractJobPayload, void, typeof EXTRACT_JOB>(
    EXTRACT_QUEUE,
    async (job) => {
      await handler(job.data);
    },
    { connection: redisConnection(redisUrl), concurrency },
  );
}
