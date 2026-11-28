// Runs once when the Next.js server starts: apply migrations, then start the
// background worker (automations, email retries, missed instalments).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { migrate } = await import("./server/migrate");
  const { startWorker } = await import("./server/worker");
  try {
    await migrate();
  } catch (error) {
    console.error("[migrate] failed; is DATABASE_URL set and Postgres running?", error);
    return;
  }
  startWorker();
}
