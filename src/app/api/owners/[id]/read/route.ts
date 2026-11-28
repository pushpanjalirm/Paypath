import { body, handler, idParam, json, type IdContext } from "@/server/http";
import { query } from "@/server/sql";

export const POST = handler(async (req: Request, ctx: IdContext) => {
  const ownerId = await idParam(ctx);
  const { threadId } = await body<{ threadId?: number }>(req);
  await query(
    "update messages set read_at = now() where owner_id = $1 and direction = 'in' and read_at is null and ($2::bigint is null or thread_id = $2)",
    [ownerId, threadId ?? null]);
  return json({ ok: true });
});
