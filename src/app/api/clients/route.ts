import { handler, json } from "@/server/http";
import { query } from "@/server/sql";

export const GET = handler(async () =>
  json({ clients: await query("select id, name from clients order by name") }));
