import { describe, expect, it } from "vitest";
import { extractJobId, extractJobOptions, redisConnection } from "./index.js";

describe("extract job contract", () => {
  it("builds a job id BullMQ accepts", () => {
    const id = extractJobId("2f1c6a3e-0000-4000-8000-000000000000");
    expect(id).toBe("extract-2f1c6a3e-0000-4000-8000-000000000000");
    expect(id).not.toContain(":");
  });

  it("removes finished jobs and never retries inside BullMQ", () => {
    expect(extractJobOptions).toEqual({ attempts: 1, removeOnComplete: true, removeOnFail: true });
  });

  it("parses a redis url", () => {
    expect(redisConnection("redis://:secret@redis:6380/2")).toMatchObject({
      host: "redis",
      port: 6380,
      password: "secret",
      db: 2,
      maxRetriesPerRequest: null,
    });
    expect(redisConnection("redis://localhost")).toMatchObject({ host: "localhost", port: 6379 });
  });
});
