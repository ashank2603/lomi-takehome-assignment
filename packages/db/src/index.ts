import { PrismaClient } from "@prisma/client";

export const packageId = "@lomi/db" as const;

export function createPrismaClient(databaseUrl?: string): PrismaClient {
  if (databaseUrl === undefined) return new PrismaClient();
  return new PrismaClient({ datasources: { db: { url: databaseUrl } } });
}

export { Prisma, PrismaClient } from "@prisma/client";
