import { analyzeCsv } from "@/server/import";
import { badRequest, body, handler, json } from "@/server/http";

export const POST = handler(async (req: Request) => {
  const { csvText } = await body<{ csvText: string }>(req);
  if (!csvText?.trim()) return badRequest("The file is empty");
  const { headers, rows, mapping, dates, sample } = analyzeCsv(csvText);
  if (!headers.length) return badRequest("No header row found");
  return json({ headers, rowCount: rows.length, mapping, dates, sample });
});
