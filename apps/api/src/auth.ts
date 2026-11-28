import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { PrismaClient } from "@lomi/db";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { fromNodeHeaders } from "better-auth/node";
import type { IncomingHttpHeaders } from "node:http";
import type { Actor } from "./actor.js";

export interface AuthOptions {
  secret: string;
  /** Public origin the browser uses (the web app), e.g. http://localhost:3000. */
  baseURL: string;
  trustedOrigins: string[];
}

/**
 * Email + password auth. Sign-up is disabled: only seeded accounts
 * (fixtures/users.json) can sign in. The web app proxies /api/auth/* to /auth/*.
 */
export function createAuth(prisma: PrismaClient, options: AuthOptions) {
  return createAuthWithDatabase(prismaAdapter(prisma, { provider: "postgresql" }), options);
}

/** Same configuration with any Better Auth database adapter (tests use the memory adapter). */
export function createAuthWithDatabase(database: Parameters<typeof betterAuth>[0]["database"], options: AuthOptions) {
  return betterAuth({
    database,
    secret: options.secret,
    baseURL: options.baseURL,
    basePath: "/auth",
    trustedOrigins: options.trustedOrigins,
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 8 },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
  });
}

export type Auth = ReturnType<typeof createAuthWithDatabase>;

export async function actorFromHeaders(auth: Auth, headers: IncomingHttpHeaders): Promise<Actor | null> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(headers) });
  if (!session) return null;
  return { id: session.user.id, name: session.user.name, email: session.user.email };
}

interface SeedUser {
  email: string;
  name: string;
  password: string;
}

/** Creates the accounts listed in fixtures/users.json, once. Returns the emails created. */
export async function seedUsers(auth: Auth, fixturesDir: string): Promise<string[]> {
  const raw: unknown = JSON.parse(await readFile(resolve(fixturesDir, "users.json"), "utf8"));
  if (!Array.isArray(raw)) throw new Error("fixtures/users.json must be an array");
  const ctx = await auth.$context;
  const created: string[] = [];
  for (const entry of raw as SeedUser[]) {
    if (typeof entry.email !== "string" || typeof entry.password !== "string" || typeof entry.name !== "string") {
      throw new Error("Each seeded user needs email, name and password");
    }
    const email = entry.email.toLowerCase();
    if (await ctx.internalAdapter.findUserByEmail(email)) continue;
    const user = await ctx.internalAdapter.createUser({ email, name: entry.name, emailVerified: true }, { method: "admin" });
    await ctx.internalAdapter.linkAccount({
      userId: user.id,
      providerId: "credential",
      accountId: user.id,
      password: await ctx.password.hash(entry.password),
    });
    created.push(email);
  }
  return created;
}
