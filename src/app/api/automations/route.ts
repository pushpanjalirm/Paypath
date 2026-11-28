import { defaultGraph } from "@/domain/default-graph";
import { badRequest, body, handler, json } from "@/server/http";
import { one, query } from "@/server/sql";

export const GET = handler(async () =>
  json({
    automations: await query(
      `select a.id, a.name, a.status, a.client_id, c.name as client, a.updated_at,
              (select count(*)::int from automation_enrollments e where e.automation_id = a.id and e.status = 'active') as active_owners,
              (select count(*)::int from automation_enrollments e where e.automation_id = a.id and e.status = 'active' and e.held_reason is not null) as held_owners
       from automations a left join clients c on c.id = a.client_id order by a.id desc`),
  }));

export const POST = handler(async (req: Request) => {
  const { name, clientId } = await body<{ name?: string; clientId?: number | null }>(req);
  if (!name?.trim()) return badRequest("Give the automation a name");
  const row = await one<{ id: number }>(
    "insert into automations (name, client_id, graph) values ($1, $2, $3) returning id",
    [name.trim(), clientId ?? null, JSON.stringify(defaultGraph())]);
  return json({ id: row!.id });
});
