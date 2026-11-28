import { handler, json } from "@/server/http";
import { listTemplates } from "@/lib/templates";

export const GET = handler(async () => json({ templates: await listTemplates() }));
