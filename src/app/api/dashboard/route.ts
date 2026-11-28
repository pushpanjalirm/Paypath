import { handler, json } from "@/server/http";
import { query } from "@/server/sql";

// What needs attention today.
export const GET = handler(async () => {
  const [replies, broken, held, unmatched, failed, totals] = await Promise.all([
    query(`select m.id, m.owner_id, o.full_name, m.subject, m.body, m.at from messages m join owners o on o.id = m.owner_id
           where m.direction = 'in' and m.read_at is null order by m.at desc limit 20`),
    query(`select c.id, c.owner_id, o.full_name, cl.name as client, c.broken_at from commitments c
           join owners o on o.id = c.owner_id join clients cl on cl.id = c.client_id
           where c.status = 'broken' and not exists (select 1 from commitments c2 where c2.owner_id = c.owner_id and c2.client_id = c.client_id and c2.status = 'active')
           order by c.broken_at desc limit 20`),
    query(`select e.id, e.owner_id, o.full_name, a.name as automation, e.held_reason from automation_enrollments e
           join owners o on o.id = e.owner_id join automations a on a.id = e.automation_id
           where e.status = 'active' and e.held_reason is not null order by o.full_name limit 50`),
    query(`select count(*)::int as n from messages where direction = 'in' and owner_id is null`),
    query(`select m.id, m.owner_id, o.full_name, m.subject, m.last_error from messages m join owners o on o.id = m.owner_id
           where m.direction = 'out' and m.status = 'failed' order by m.at desc limit 20`),
    query(`select coalesce(sum(rb.amount) filter (where rb.amount > 0), 0)::text as charged,
                  coalesce(sum(rb.paid), 0)::text as paid,
                  coalesce(sum(rb.outstanding), 0)::text as outstanding
           from receivable_balances rb where rb.unit_archived_at is null`),
  ]);
  return json({ replies, broken, held, unmatched: unmatched[0].n, failed, totals: totals[0] });
});
