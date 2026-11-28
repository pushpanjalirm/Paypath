import { handler, idParam, json, type IdContext } from "@/server/http";
import { query } from "@/server/sql";

// Pausing stops every owner where they are; turning it on again resumes them.
export const POST = handler(async (_req: Request, ctx: IdContext) => {
  await query("update automations set status = 'paused', updated_at = now() where id = $1 and status = 'active'", [await idParam(ctx)]);
  return json({ ok: true });
});
