import { badRequest, body, handler, idParam, json, type IdContext } from "@/server/http";
import { renderEmail, templateVars } from "@/server/messaging";
import { one } from "@/server/sql";

// Preview a Send email step with a real owner's data.
export const POST = handler(async (req: Request, ctx: IdContext) => {
  const id = await idParam(ctx);
  const input = await body<{ ownerId: number; subject: string; body: string }>(req);
  const automation = await one<{ client_id: number | null }>("select client_id from automations where id = $1", [id]);
  if (!automation) return badRequest("Automation not found", 404);
  const vars = await templateVars(input.ownerId, { clientId: automation.client_id });
  return json(renderEmail(input.subject, input.body, vars));
});
