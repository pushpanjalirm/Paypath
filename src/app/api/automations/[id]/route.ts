import type { FlowGraph } from "@/domain/flow";
import { validateFlow } from "@/domain/flow";
import { badRequest, body, handler, idParam, json, type IdContext } from "@/server/http";
import { one, query } from "@/server/sql";

export const GET = handler(async (_req: Request, ctx: IdContext) => {
  const id = await idParam(ctx);
  const automation = await one<{ graph: FlowGraph }>("select * from automations where id = $1", [id]);
  if (!automation) return badRequest("Automation not found", 404);
  const enrollments = await query(
    `select e.id, e.owner_id, o.full_name, e.status, e.current_node_id, e.wait_until, e.held_reason, e.exit_reason, e.started_at
     from automation_enrollments e join owners o on o.id = e.owner_id where e.automation_id = $1
     order by e.status = 'active' desc, o.full_name`, [id]);
  return json({ automation, enrollments, issues: validateFlow(automation.graph) });
});

// Save the draft. Owners already running follow the published copy until
// the automation is turned on again.
export const PUT = handler(async (req: Request, ctx: IdContext) => {
  const id = await idParam(ctx);
  const input = await body<{ name?: string; clientId?: number | null; graph?: FlowGraph }>(req);
  const row = await one(
    `update automations set name = coalesce($2, name), client_id = coalesce($3, client_id),
            graph = coalesce($4, graph), updated_at = now() where id = $1 returning id`,
    [id, input.name?.trim() || null, input.clientId ?? null, input.graph ? JSON.stringify(input.graph) : null]);
  if (!row) return badRequest("Automation not found", 404);
  return json({ ok: true, issues: input.graph ? validateFlow(input.graph) : [] });
});
