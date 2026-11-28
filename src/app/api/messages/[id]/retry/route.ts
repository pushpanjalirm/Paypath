import { badRequest, handler, idParam, json, type IdContext } from "@/server/http";
import { retryMessage } from "@/server/messaging";

export const POST = handler(async (_req: Request, ctx: IdContext) => {
  const message = await retryMessage(await idParam(ctx));
  if (!message) return badRequest("This message can't be retried (already sent, or the owner is do not contact)");
  return json({ message });
});
