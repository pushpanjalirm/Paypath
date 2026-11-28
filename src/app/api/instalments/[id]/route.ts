import { badRequest, body, handler, idParam, json, type IdContext } from "@/server/http";
import { markInstalmentPaid } from "@/server/commitments";

export const PATCH = handler(async (req: Request, ctx: IdContext) => {
  const { paid } = await body<{ paid: boolean }>(req);
  const result = await markInstalmentPaid(await idParam(ctx), !!paid);
  if (!result) return badRequest("Instalment not found", 404);
  return json({ ok: true });
});
