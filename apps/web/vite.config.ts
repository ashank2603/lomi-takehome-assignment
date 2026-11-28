import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = process.env.API_URL ?? "http://127.0.0.1:3001";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/public", emptyOutDir: true },
  server: {
    port: 3000,
    proxy: { "/api": { target: api, rewrite: (path) => path.replace(/^\/api/, "") } },
  },
});
