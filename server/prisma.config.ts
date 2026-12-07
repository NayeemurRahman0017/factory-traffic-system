import "dotenv/config";

export default {
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: (globalThis as typeof globalThis & { process: { env: { DATABASE_URL?: string } } }).process.env.DATABASE_URL,
  },
};