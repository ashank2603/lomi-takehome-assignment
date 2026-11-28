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
    expect(response.json()).toEqual({ status: "ok", service: packageId });
    await app.close();
  });
});
