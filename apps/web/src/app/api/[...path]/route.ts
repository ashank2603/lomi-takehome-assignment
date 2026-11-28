import type { NextRequest } from "next/server";

/**
 * Same-origin proxy to the Fastify API (including Better Auth at /api/auth/*).
 * API_URL is read per request: http://api:3001 in compose, the EC2 HTTPS URL on
 * Vercel. Cookies pass through in both directions so the session lives on this
 * (the web app's) origin.
 */
export const dynamic = "force-dynamic";

const API_URL = () => process.env.API_URL ?? "http://127.0.0.1:3001";
const FORWARD_REQUEST = ["content-type", "cookie", "origin", "user-agent", "accept"];
const DROP_RESPONSE = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie"]);

async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await context.params;
  const target = `${API_URL()}/${path.map(encodeURIComponent).join("/")}${request.nextUrl.search}`;
  const headers = new Headers();
  for (const name of FORWARD_REQUEST) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) headers.set("x-forwarded-for", forwardedFor);
  // On Vercel the API is on EC2 behind Caddy, which only accepts requests that
  // carry this secret. Never sent to the browser.
  const proxySecret = process.env.PROXY_SECRET;
  if (proxySecret) headers.set("x-lomi-proxy-secret", proxySecret);

  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer(),
      cache: "no-store",
      redirect: "manual",
    });
    const responseHeaders = new Headers();
    upstream.headers.forEach((value, key) => {
      if (!DROP_RESPONSE.has(key)) responseHeaders.set(key, value);
    });
    for (const cookie of upstream.headers.getSetCookie()) responseHeaders.append("set-cookie", cookie);
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return Response.json({ error: { code: "bad_gateway", message: "API unavailable" } }, { status: 502 });
  }
}

export { proxy as GET, proxy as POST };
