import { body, handler, idParam, json, type IdContext } from "@/server/http";
import { renderEmail, templateVars } from "@/server/messaging";

// Preview a subject/body with this owner's real data.
export const POST = handler(async (req: Request, ctx: IdContext) => {
  const ownerId = await idParam(ctx);
  const input = await body<{ subject: string; body: string; clientId?: number | null }>(req);
  const vars = await templateVars(ownerId, { clientId: input.clientId });
  return json({ ...renderEmail(input.subject ?? "", input.body ?? "", vars), vars });
});
