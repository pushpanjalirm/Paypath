import { badRequest, body, handler, json } from "@/server/http";
import { previewImport, type PreviewInput } from "@/server/import";

export const POST = handler(async (req: Request) => {
  const result = await previewImport(await body<PreviewInput>(req));
  if ("error" in result) return badRequest(result.error!);
  return json(result);
});
