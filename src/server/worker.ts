// The background loop that runs inside the Next.js server process (started
// from src/instrumentation.ts). All its state is in Postgres, so stopping
// `npm run dev` mid-Wait and starting it again simply carries on.
//
// A Postgres advisory lock means only one loop works at a time, even with
// several server processes or hot reloads.

import { checkMissedInstalments } from "./commitments";
import { runEnrollments } from "./automations";
import { processOutbox } from "./messaging";
import { pool } from "./sql";

const TICK_MS = 3000;
const LOCK_KEY = 4202;

const g = globalThis as unknown as { levylineWorker?: NodeJS.Timeout; levylineTicking?: boolean };

export async function tick() {
  if (g.levylineTicking) return;
  g.levylineTicking = true;
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ locked: boolean }>("select pg_try_advisory_lock($1) as locked", [LOCK_KEY]);
    if (!rows[0].locked) return;
    try {
      await processOutbox();
      await checkMissedInstalments();
      await runEnrollments();
    } finally {
      await client.query("select pg_advisory_unlock($1)", [LOCK_KEY]);
    }
  } catch (error) {
    console.error("[worker] tick failed:", error);
  } finally {
    client.release();
    g.levylineTicking = false;
  }
}

export function startWorker() {
  if (g.levylineWorker || process.env.LEVYLINE_WORKER === "off") return;
  g.levylineWorker = setInterval(() => void tick(), TICK_MS);
  console.log("[worker] started");
}
