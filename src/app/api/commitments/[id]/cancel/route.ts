import { badRequest, handler, idParam, json, type IdContext } from "@/server/http";
import { cancelCommitment } from "@/server/commitments";

export const POST = handler(async (_req: Request, ctx: IdContext) => {
  if (!(await cancelCommitment(await idParam(ctx)))) return badRequest("Only an active commitment can be cancelled");
  return json({ ok: true });
});
