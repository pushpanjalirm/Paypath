import { toCsv } from "@/domain/csv";
import { handler, idParam, type IdContext } from "@/server/http";
import { one } from "@/server/sql";

// Skipped rows from a committed import, as the original columns plus a Reason.
export const GET = handler(async (_req: Request, ctx: IdContext) => {
  const id = await idParam(ctx);
  const row = await one<{ skipped_rows: { headers: string[]; rows: { rowNumber: number; values: string[]; reasons: string[] }[] } }>(
    "select skipped_rows from imports where id = $1", [id]);
  if (!row) return new Response("Not found", { status: 404 });
  const { headers, rows } = row.skipped_rows;
  const csv = toCsv([["Row", ...headers, "Reason"], ...rows.map((r) => [String(r.rowNumber), ...r.values, r.reasons.join("; ")])]);
  return new Response(csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="import-${id}-skipped.csv"` },
  });
});
