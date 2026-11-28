import { handler, json } from "@/server/http";
import { listOwners } from "@/server/owners";

export const GET = handler(async () => json({ owners: await listOwners() }));
