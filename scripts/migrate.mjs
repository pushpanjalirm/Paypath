#!/usr/bin/env node
// npm run db:migrate: applies migrations/*.sql in order, once each. The app
// also does this on start (src/instrumentation.ts), so this is optional.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import pg from "pg";

for (const file of [".env.local", ".env"]) {
  const raw = await readFile(file, "utf8").catch(() => "");
  for (const line of raw.split("\n")) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
    }
  }
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query("select pg_advisory_lock(4200)");
await client.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
const done = new Set((await client.query("select name from schema_migrations")).rows.map((r) => r.name));
const files = (await readdir("migrations")).filter((f) => f.endsWith(".sql")).sort();
for (const file of files) {
  if (done.has(file)) continue;
  await client.query("begin");
  try {
    await client.query(await readFile(path.join("migrations", file), "utf8"));
    await client.query("insert into schema_migrations (name) values ($1)", [file]);
    await client.query("commit");
    console.log(`applied ${file}`);
  } catch (error) {
    await client.query("rollback");
    console.error(`failed on ${file}:`, error.message);
    process.exitCode = 1;
    break;
  }
}
await client.end();
console.log("migrations up to date");
