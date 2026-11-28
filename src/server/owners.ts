import type { OwnerState, ReceivableState } from "@/domain/eligibility";
import { decimalToCents, isUsableEmail } from "@/domain/parse";

import { type Db, one, pool, query } from "./sql";

export type OwnerRow = {
  id: number;
  full_name: string;
  email: string | null;
  phone: string | null;
  corr_address: string | null;
  do_not_contact: boolean;
  dnc_reason: string | null;
  deceased: boolean;
  sold_note: string | null;
  automation_paused: boolean;
  paused_reason: string | null;
};

const RECEIVABLES_FOR_OWNER = `
  select rb.id, rb.client_id, rb.client_name, rb.development_name, rb.unit_id, rb.unit_ref,
         rb.demand_ref, rb.demand_type, rb.period, rb.amount, rb.paid, rb.outstanding,
         rb.due_date, rb.notes, rb.disputed, rb.dispute_reason,
         rb.unit_archived_at is not null as unit_archived,
         (select c.id from commitment_receivables cr join commitments c on c.id = cr.commitment_id
           where cr.receivable_id = rb.id and c.status = 'active' limit 1) as active_commitment_id
  from receivable_balances rb
  where rb.unit_id in (select unit_id from unit_owners where owner_id = $1 and ended_at is null)
  order by rb.client_name, rb.development_name, rb.unit_ref, rb.due_date, rb.demand_ref`;

export type ReceivableRow = {
  id: number;
  client_id: number;
  client_name: string;
  development_name: string;
  unit_id: number;
  unit_ref: string;
  demand_ref: string;
  demand_type: string;
  period: string | null;
  amount: string;
  paid: string;
  outstanding: string;
  due_date: string;
  notes: string | null;
  disputed: boolean;
  dispute_reason: string | null;
  unit_archived: boolean;
  active_commitment_id: number | null;
};

export async function ownerReceivables(ownerId: number, db: Db = pool) {
  return query<ReceivableRow>(RECEIVABLES_FOR_OWNER, [ownerId], db);
}

export function toReceivableState(r: ReceivableRow): ReceivableState {
  return {
    id: r.id,
    clientId: r.client_id,
    outstandingCents: decimalToCents(r.outstanding),
    dueDate: r.due_date,
    disputed: r.disputed,
    coveredByActiveCommitment: r.active_commitment_id != null,
    unitArchived: r.unit_archived,
  };
}

/** Everything the rules need to decide whether an owner may be emailed. */
export async function loadOwnerState(ownerId: number, db: Db = pool): Promise<{ owner: OwnerRow; state: OwnerState; receivables: ReceivableRow[] } | null> {
  const owner = await one<OwnerRow>("select * from owners where id = $1", [ownerId], db);
  if (!owner) return null;
  const receivables = await ownerReceivables(ownerId, db);
  return {
    owner,
    receivables,
    state: {
      doNotContact: owner.do_not_contact,
      deceased: owner.deceased,
      soldNote: owner.sold_note,
      automationPaused: owner.automation_paused,
      pausedReason: owner.paused_reason,
      email: isUsableEmail(owner.email) ? owner.email : null,
      receivables: receivables.map(toReceivableState),
    },
  };
}

export type OwnerListRow = {
  id: number;
  full_name: string;
  email: string | null;
  phone: string | null;
  do_not_contact: boolean;
  deceased: boolean;
  sold_note: string | null;
  automation_paused: boolean;
  paused_reason: string | null;
  balance: string;
  disputed: boolean;
  commitment_active: boolean;
  commitment_broken: boolean;
  in_automation: boolean;
  held: boolean;
  developments: string[];
  units: string[];
  clients: string[];
  last_message_at: string | null;
  last_reply_at: string | null;
  unread: number;
};

export async function listOwners(): Promise<OwnerListRow[]> {
  return query<OwnerListRow>(`
    with cur as (
      select uo.owner_id, u.id as unit_id, u.unit_ref, d.name as development_name, c.name as client_name
      from unit_owners uo
      join units u on u.id = uo.unit_id and u.archived_at is null
      join developments d on d.id = u.development_id
      join clients c on c.id = d.client_id
      where uo.ended_at is null
    ),
    bal as (
      select cur.owner_id, sum(rb.outstanding) as balance, bool_or(rb.disputed and rb.outstanding > 0) as disputed
      from cur join receivable_balances rb on rb.unit_id = cur.unit_id
      group by cur.owner_id
    ),
    places as (
      select owner_id, array_agg(distinct development_name) as developments,
             array_agg(distinct unit_ref) as units, array_agg(distinct client_name) as clients
      from cur group by owner_id
    )
    select o.id, o.full_name, o.email, o.phone, o.do_not_contact, o.deceased, o.sold_note,
           o.automation_paused, o.paused_reason,
           coalesce(bal.balance, 0)::text as balance,
           coalesce(bal.disputed, false) as disputed,
           exists (select 1 from commitments c where c.owner_id = o.id and c.status = 'active') as commitment_active,
           exists (select 1 from commitments c where c.owner_id = o.id and c.status = 'broken'
                   and not exists (select 1 from commitments c2 where c2.owner_id = o.id and c2.client_id = c.client_id
                                   and c2.status in ('active', 'completed') and c2.id > c.id)) as commitment_broken,
           exists (select 1 from automation_enrollments e where e.owner_id = o.id and e.status = 'active') as in_automation,
           exists (select 1 from automation_enrollments e where e.owner_id = o.id and e.status = 'active' and e.held_reason is not null) as held,
           coalesce(places.developments, '{}') as developments,
           coalesce(places.units, '{}') as units,
           coalesce(places.clients, '{}') as clients,
           (select max(m.at) from messages m where m.owner_id = o.id) as last_message_at,
           (select max(m.at) from messages m where m.owner_id = o.id and m.direction = 'in') as last_reply_at,
           (select count(*) from messages m where m.owner_id = o.id and m.direction = 'in' and m.read_at is null)::int as unread
    from owners o
    left join bal on bal.owner_id = o.id
    left join places on places.owner_id = o.id
    order by o.full_name`);
}

/** Other current owners of this owner's units (rule 6: joint owners). */
export async function jointOwners(ownerId: number, db: Db = pool) {
  return query<{ id: number; full_name: string; email: string | null; do_not_contact: boolean; unit_refs: string[] }>(
    `select o.id, o.full_name, o.email, o.do_not_contact, array_agg(distinct u.unit_ref) as unit_refs
     from unit_owners mine
     join unit_owners theirs on theirs.unit_id = mine.unit_id and theirs.ended_at is null and theirs.owner_id <> mine.owner_id
     join owners o on o.id = theirs.owner_id
     join units u on u.id = mine.unit_id and u.archived_at is null
     where mine.owner_id = $1 and mine.ended_at is null
     group by o.id`,
    [ownerId],
    db,
  );
}
