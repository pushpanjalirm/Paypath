import { badRequest, handler, idParam, json, type IdContext } from "@/server/http";
import { cancelEnrollment } from "@/server/automations";

export const POST = handler(async (_req: Request, ctx: IdContext) => {
  if (!(await cancelEnrollment(await idParam(ctx)))) return badRequest("Not an active enrollment");
  return json({ ok: true });
});
