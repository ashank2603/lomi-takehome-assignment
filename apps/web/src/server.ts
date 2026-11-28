import { request as httpRequest, createServer } from "node:http";
import { packageId } from "./index.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
const apiUrl = new URL(process.env.API_URL ?? "http://127.0.0.1:3001");

const server = createServer((req, res) => {
  const url = req.url ?? "/";
  if (url === "/" || url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: packageId }));
    return;
  }

  if (url === "/api" || url.startsWith("/api/")) {
    const stripped = url.slice("/api".length);
    const targetPath = stripped.length > 0 ? stripped : "/";
    const headers = { ...req.headers };
    headers.host = apiUrl.host;
    const proxy = httpRequest(
      {
        protocol: apiUrl.protocol,
        hostname: apiUrl.hostname,
        ...(apiUrl.port.length > 0 ? { port: apiUrl.port } : {}),
        method: req.method,
        path: targetPath,
        headers,
      },
      (upstream) => {
        const statusCode = upstream.statusCode ?? 502;
        res.writeHead(statusCode, upstream.headers);
        upstream.pipe(res);
      },
    );
    proxy.on("error", () => {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "bad_gateway", message: "API unavailable" } }));
    });
    req.pipe(proxy);
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { code: "not_found", message: "Not found" } }));
});

server.listen(port, host, () => {
  console.log(`${packageId} listening on ${host}:${port}`);
});
