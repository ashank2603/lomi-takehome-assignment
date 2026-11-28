import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Each file starts its own embedded Postgres; give it time on a cold machine.
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
