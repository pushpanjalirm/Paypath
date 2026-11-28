import { now } from "@/server/clock";
import { addEvent } from "@/server/events";
import { badRequest, body, handler, idParam, json, type IdContext } from "@/server/http";
import { one, query, transaction } from "@/server/sql";

// Mark a receivable disputed, or clear the dispute.
export const PATCH = handler(async (req: Request, ctx: IdContext) => {
  const id = await idParam(ctx);
  const { disputed, reason } = await body<{ disputed: boolean; reason?: string }>(req);
  const at = await now();
  return transaction(async (db) => {
    const r = await one<{ demand_ref: string; unit_id: number }>(
      "update receivables set disputed = $2, dispute_reason = $3, updated_at = now() where id = $1 returning demand_ref, unit_id",
      [id, !!disputed, disputed ? reason || "Disputed" : null], db);
    if (!r) return badRequest("Receivable not found", 404);
    const owners = await query<{ owner_id: number }>("select owner_id from unit_owners where unit_id = $1 and ended_at is null", [r.unit_id], db);
    for (const o of owners) {
      await addEvent(db, o.owner_id, disputed ? "dispute_set" : "dispute_cleared",
        disputed ? `${r.demand_ref} marked disputed${reason ? `: ${reason}` : ""}` : `${r.demand_ref} dispute cleared`, at);
    }
    return json({ ok: true });
  });
});
