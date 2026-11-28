import { badRequest, body, handler, idParam, json, type IdContext } from "@/server/http";
import { attachReply } from "@/server/messaging";

export const POST = handler(async (req: Request, ctx: IdContext) => {
  const { ownerId } = await body<{ ownerId: number }>(req);
  if (!(await attachReply(await idParam(ctx), ownerId))) return badRequest("That reply is already attached");
  return json({ ok: true });
});
