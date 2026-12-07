
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

let client: PrismaClient | null = null;
let ready = false;


export async function initDb(): Promise<boolean> {
  try {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const adapter = new PrismaPg({ connectionString: url });
    client = new PrismaClient({ adapter });
    await client.$queryRaw`SELECT 1`;
    ready = true;
    console.log("[db] PostgreSQL connected — persistence enabled");
  } catch (err) {
    client = null;
    ready = false;
    console.warn(
      `[db] PostgreSQL unavailable (${err instanceof Error ? err.message : String(err)}) — running in-memory. ` +
        "Fix server/.env credentials and restart to enable persistence.",
    );
  }
  return ready;
}

export function db(): PrismaClient | null {
  return ready ? client : null;
}


export async function safePersist(label: string, fn: (p: PrismaClient) => Promise<unknown>): Promise<void> {
  const p = db();
  if (!p) return;
  try {
    await fn(p);
  } catch (err) {
    console.warn(`[db] persist ${label} failed:`, err instanceof Error ? err.message : err);
  }
}
