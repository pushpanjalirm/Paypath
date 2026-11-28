import { enrollOwners } from "@/server/automations";
import { badRequest, body, handler, idParam, json, type IdContext } from "@/server/http";

export const POST = handler(async (req: Request, ctx: IdContext) => {
  const { ownerIds } = await body<{ ownerIds: number[] }>(req);
  const result = await enrollOwners(await idParam(ctx), ownerIds ?? []);
  if ("error" in result) return badRequest(result.error!);
  return json(result);
});
