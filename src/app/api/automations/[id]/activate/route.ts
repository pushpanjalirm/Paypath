import { activateAutomation } from "@/server/automations";
import { badRequest, handler, idParam, json, type IdContext } from "@/server/http";

export const POST = handler(async (_req: Request, ctx: IdContext) => {
  const result = await activateAutomation(await idParam(ctx));
  if (result.errors) return badRequest(result.errors, 422);
  return json(result);
});
