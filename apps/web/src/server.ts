import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { request as httpRequest, createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Production server for the review UI: serves the built SPA and proxies /api to
 * the Fastify API, so the browser stays same-origin. API_URL is read at runtime.
 */
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
const apiUrl = new URL(process.env.API_URL ?? "http://127.0.0.1:3001");
const publicDir = resolve(fileURLToPath(new URL(".", import.meta.url)), "public");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

async function serveStatic(urlPath: string, res: import("node:http").ServerResponse): Promise<void> {
  const clean = normalize(decodeURIComponent(urlPath.split("?")[0] ?? "/")).replace(/^(\.\.[/\\])+/, "");
  let file = join(publicDir, clean);
  if (!file.startsWith(publicDir)) file = join(publicDir, "index.html");
  try {
    if (!(await stat(file)).isFile()) file = join(publicDir, "index.html");
  } catch {
    file = join(publicDir, "index.html"); // SPA fallback
  }
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  const cache = file.includes(`${join(publicDir, "assets")}`) ? "public, max-age=31536000, immutable" : "no-cache";
  res.writeHead(200, { "content-type": type, "cache-control": cache });
  createReadStream(file).pipe(res);
}

const server = createServer((req, res) => {
  const url = req.url ?? "/";
  if (url === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "@lomi/web" }));
    return;
  }

  if (url === "/api" || url.startsWith("/api/")) {
    const stripped = url.slice("/api".length);
    const headers = { ...req.headers, host: apiUrl.host };
    const proxy = httpRequest(
      {
        protocol: apiUrl.protocol,
        hostname: apiUrl.hostname,
        ...(apiUrl.port.length > 0 ? { port: apiUrl.port } : {}),
        method: req.method,
        path: stripped.length > 0 ? stripped : "/",
        headers,
      },
      (upstream) => {
        res.writeHead(upstream.statusCode ?? 502, upstream.headers);
        upstream.pipe(res);
      },
    );
    proxy.on("error", () => {
      if (res.headersSent) return void res.end();
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "bad_gateway", message: "API unavailable" } }));
    });
    req.pipe(proxy);
    return;
  }

  void serveStatic(url, res);
});

server.listen(port, host, () => {
  console.log(`@lomi/web listening on ${host}:${port}, proxying /api to ${apiUrl.href}`);
});
