import { badRequest, body, handler, json } from "@/server/http";
import { commitImport, countActions, type PreviewInput } from "@/server/import";

export const POST = handler(async (req: Request) => {
  const input = await body<PreviewInput & { signature: string; filename?: string }>(req);
  const result = await commitImport(input);
  if ("error" in result) return badRequest(result.error!, 409);
  const { plan, importId } = result;
  return json({
    importId,
    summary: {
      rows: plan.rowCount,
      imported: plan.importedRowCount,
      skipped: plan.skipped.length,
      owners: countActions(plan.owners),
      receivables: countActions(plan.receivables),
      units: countActions(plan.units),
      archived: plan.missingUnits.filter((u) => u.archive).length,
    },
  });
});
