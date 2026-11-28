import { badRequest, body, handler, idParam, json, type IdContext } from "@/server/http";
import { createCommitment } from "@/server/commitments";

export const POST = handler(async (req: Request, ctx: IdContext) => {
  const ownerId = await idParam(ctx);
  const input = await body<{ clientId: number; receivableIds: number[]; instalments: { dueDate: string; amountCents: number }[]; note?: string }>(req);
  const result = await createCommitment(ownerId, input);
  if ("errors" in result && result.errors) return badRequest([...result.errors]);
  return json(result);
});
