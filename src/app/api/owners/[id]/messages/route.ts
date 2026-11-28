import { badRequest, body, handler, idParam, json, type IdContext } from "@/server/http";
import { sendManualMessage } from "@/server/messaging";

export const POST = handler(async (req: Request, ctx: IdContext) => {
  const ownerId = await idParam(ctx);
  const input = await body<{ recipientIds?: number[]; threadId?: number | null; clientId?: number | null; subject: string; body: string }>(req);
  if (!input.subject?.trim() || !input.body?.trim()) return badRequest("Write a subject and a message");
  const results = await sendManualMessage({ ownerId, recipientIds: input.recipientIds ?? [ownerId], threadId: input.threadId, clientId: input.clientId, subject: input.subject, body: input.body });
  return json({ results });
});
