"use client";

import { createAuthClient } from "better-auth/react";

/**
 * Better Auth client. Requests go to /api/auth/* on this origin; the Next proxy
 * forwards them (with cookies) to the Fastify API's /auth/*.
 */
export const authClient = createAuthClient({
  baseURL: typeof window === "undefined" ? "http://localhost:3000/api/auth" : `${window.location.origin}/api/auth`,
});
