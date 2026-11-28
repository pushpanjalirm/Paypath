import { handler, json } from "@/server/http";
import { tick } from "@/server/worker";

// Runs one worker tick now (handy with a frozen or sped-up clock).
export const POST = handler(async () => {
  await tick();
  return json({ ok: true });
});
