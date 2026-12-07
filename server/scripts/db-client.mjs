import "dotenv/config";
import pg from "pg";

export function makeClient() {
  return new pg.Client({ connectionString: process.env.DATABASE_URL });
}
