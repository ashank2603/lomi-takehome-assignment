import type { NextConfig } from "next";

const config: NextConfig = {
  // The browser only ever talks to this app; /api/* is proxied to Fastify by
  // src/app/api/[...path]/route.ts, which reads API_URL at request time.
  reactStrictMode: true,
  poweredByHeader: false,
};

export default config;
