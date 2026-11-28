import { describe, expect, it } from "vitest";
import { memoryAdapter } from "better-auth/adapters/memory";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { actorFromHeaders, createAuthWithDatabase, seedUsers } from "./auth.js";
import { defaultFixturesDir } from "./seed.js";
import type { DocumentStore } from "./store.js";

// Only /me is exercised; the store is never touched.
const unusedStore = new Proxy({}, { get: () => () => Promise.reject(new Error("store not used")) }) as DocumentStore;

async function setup(): Promise<FastifyInstance> {
  const auth = createAuthWithDatabase(memoryAdapter({ user: [], session: [], account: [], verification: [] }), {
    secret: "test-secret-0123456789-0123456789-abcdef",
    baseURL: "http://localhost:3000",
    trustedOrigins: ["http://localhost:3000"],
  });
  expect(await seedUsers(auth, defaultFixturesDir())).toEqual(["user1@lomilabs.ai", "user2@lomilabs.ai"]);
  // Idempotent: a second boot creates nobody.
  expect(await seedUsers(auth, defaultFixturesDir())).toEqual([]);
  return buildApp({
    store: unusedStore,
    auth: { handler: (request) => auth.handler(request), actorFromHeaders: (headers) => actorFromHeaders(auth, headers) },
  });
}

const signIn = (app: FastifyInstance, email: string, password: string) =>
  app.inject({
    method: "POST",
    url: "/auth/sign-in/email",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    payload: JSON.stringify({ email, password }),
  });

const cookieOf = (response: { headers: Record<string, unknown> }) => {
  const raw = response.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.split(";")[0])
    .join("; ");
};

describe("authentication", () => {
  it("returns 401 for document routes without a session, and keeps /health open", async () => {
    const app = await setup();
    expect((await app.inject({ method: "GET", url: "/documents" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/me" })).json()).toMatchObject({ error: { code: "unauthenticated" } });
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    await app.close();
  });

  it("signs a seeded user in; the session cookie identifies them as the actor; sign-out ends it", async () => {
    const app = await setup();
    const response = await signIn(app, "user1@lomilabs.ai", "lomi@123");
    expect(response.statusCode).toBe(200);
    const cookie = cookieOf(response);
    expect(cookie).toContain("session_token");

    const me = await app.inject({ method: "GET", url: "/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ actor: { email: "user1@lomilabs.ai", name: "User One" } });

    const out = await app.inject({
      method: "POST",
      url: "/auth/sign-out",
      headers: { cookie, origin: "http://localhost:3000" },
    });
    expect(out.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/me", headers: { cookie } })).statusCode).toBe(401);
    await app.close();
  });

  it("rejects a wrong password and does not allow sign-up", async () => {
    const app = await setup();
    expect((await signIn(app, "user2@lomilabs.ai", "wrong-password")).statusCode).toBe(401);
    const signUp = await app.inject({
      method: "POST",
      url: "/auth/sign-up/email",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      payload: JSON.stringify({ email: "intruder@example.com", password: "password123", name: "Intruder" }),
    });
    expect(signUp.statusCode).toBeGreaterThanOrEqual(400);
    expect((await signIn(app, "intruder@example.com", "password123")).statusCode).toBe(401);
    await app.close();
  });
});
