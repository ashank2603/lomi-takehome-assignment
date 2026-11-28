import { describe, expect, it } from "vitest";
import { buildApp, packageId } from "./app.js";

describe("base endpoints", () => {
  it("GET / reports the api package", async () => {
    const app = buildApp();
    const response = await app.inject({ method: "GET", url: "/" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true, service: packageId });
    await app.close();
  });

  it("GET /health reports the api package is up", async () => {
    const app = buildApp();
    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", service: packageId, dependencies: {} });
    await app.close();
  });

  it("GET /health returns 503 when a dependency is down", async () => {
    const app = buildApp({ checkDependencies: () => Promise.resolve({ postgres: true, redis: false }) });
    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      status: "degraded",
      service: packageId,
      dependencies: { postgres: true, redis: false },
    });
    await app.close();
  });

  it("GET /config reports whether the debug panel is enabled", async () => {
    const on = buildApp();
    expect((await on.inject({ method: "GET", url: "/config" })).json()).toEqual({ debugPanel: true });
    await on.close();
    const off = buildApp({ debugPanel: false });
    expect((await off.inject({ method: "GET", url: "/config" })).json()).toEqual({ debugPanel: false });
    await off.close();
  });
});
