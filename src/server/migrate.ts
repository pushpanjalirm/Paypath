import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { pool } from "./sql";

/**
 * Runs migrations/*.sql in name order, once each, inside a transaction and
 * an advisory lock. Called on server start; `npm run db:migrate` does the same.
 */
export async function migrate() {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(4200)");
    await client.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
    const dir = path.join(process.cwd(), "migrations");
    const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
    const done = new Set((await client.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) continue;
      await client.query("begin");
      try {
        await client.query(await readFile(path.join(dir, file), "utf8"));
        await client.query("insert into schema_migrations (name) values ($1)", [file]);
        await client.query("commit");
        console.log(`[migrate] applied ${file}`);
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }
  } finally {
    await client.query("select pg_advisory_unlock(4200)").catch(() => {});
    client.release();
  }
}
