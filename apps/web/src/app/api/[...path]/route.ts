import type { NextRequest } from "next/server";

/**
 * Same-origin proxy to the Fastify API. API_URL is read per request (not baked in
 * at build time), so one image works locally and on EC2.
 */
export const dynamic = "force-dynamic";

const API_URL = () => process.env.API_URL ?? "http://127.0.0.1:3001";

async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await context.params;
  const target = `${API_URL()}/${path.map(encodeURIComponent).join("/")}${request.nextUrl.search}`;
  const headers = new Headers();
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);

  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer(),
      cache: "no-store",
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return Response.json({ error: { code: "bad_gateway", message: "API unavailable" } }, { status: 502 });
  }
}

export { proxy as GET, proxy as POST };
