import { chaseableReceivables, clientBalanceCents } from "@/domain/eligibility";
import { decimalToCents } from "@/domain/parse";
import { replyAddress } from "@/domain/replies";
import { daysBetweenIso, irishDate } from "@/domain/time";

import { enrollmentsForOwner } from "./automations";
import { now } from "./clock";
import { receivingDomain } from "./messaging";
import { jointOwners, loadOwnerState } from "./owners";
import { query } from "./sql";

/** Everything the owner page shows, in one request. */
export async function ownerDetail(ownerId: number) {
  const loaded = await loadOwnerState(ownerId);
  if (!loaded) return null;
  const { owner, state, receivables } = loaded;
  const at = await now();
  const today = irishDate(at);

  const [units, commitments, instalments, coverage, threads, messages, events, enrollments, joint] = await Promise.all([
    query<{ id: number; unit_ref: string; development: string; client: string; client_id: number; archived: boolean; started_at: Date }>(
      `select u.id, u.unit_ref, d.name as development, c.name as client, c.id as client_id, u.archived_at is not null as archived, uo.started_at
       from unit_owners uo join units u on u.id = uo.unit_id join developments d on d.id = u.development_id join clients c on c.id = d.client_id
       where uo.owner_id = $1 and uo.ended_at is null order by c.name, d.name, u.unit_ref`, [ownerId]),
    query<{ id: number; client_id: number; client: string; status: string; total: string; note: string | null; at: Date; broken_at: Date | null }>(
      `select cm.id, cm.client_id, c.name as client, cm.status, cm.total, cm.note, cm.at, cm.broken_at
       from commitments cm join clients c on c.id = cm.client_id where cm.owner_id = $1 order by cm.id desc`, [ownerId]),
    query<{ id: number; commitment_id: number; seq: number; due_date: string; amount: string; paid_at: Date | null; missed_at: Date | null }>(
      `select i.* from instalments i join commitments c on c.id = i.commitment_id where c.owner_id = $1 order by i.commitment_id, i.seq`, [ownerId]),
    query<{ commitment_id: number; receivable_id: number; demand_ref: string }>(
      `select cr.commitment_id, cr.receivable_id, r.demand_ref from commitment_receivables cr
       join commitments c on c.id = cr.commitment_id join receivables r on r.id = cr.receivable_id where c.owner_id = $1`, [ownerId]),
    query<{ id: number; subject: string; client_id: number | null }>("select id, subject, client_id from threads where owner_id = $1 order by id", [ownerId]),
    query<{
      id: number; thread_id: number | null; direction: string; source: string; to_email: string | null; from_email: string | null;
      subject: string; body: string; status: string; attempts: number; last_error: string | null; reply_token: string | null;
      in_reply_to: number | null; at: Date; read_at: Date | null;
    }>(
      `select id, thread_id, direction, source, to_email, from_email, subject, body, status, attempts, last_error, reply_token, in_reply_to, at, read_at
       from messages where owner_id = $1 order by at, id`, [ownerId]),
    query<{ id: number; kind: string; summary: string; at: Date }>(
      "select id, kind, summary, at from events where owner_id = $1 order by at desc, id desc limit 300", [ownerId]),
    enrollmentsForOwner(ownerId),
    jointOwners(ownerId),
  ]);

  const clientIds = [...new Set(receivables.filter((r) => !r.unit_archived).map((r) => r.client_id))];
  const balances = clientIds.map((clientId) => ({
    clientId,
    client: receivables.find((r) => r.client_id === clientId)!.client_name,
    balanceCents: clientBalanceCents(state, clientId),
    chaseableCents: chaseableReceivables(state, clientId, today).reduce((s, r) => s + r.outstandingCents, 0),
  }));

  return {
    now: at,
    today,
    owner,
    units,
    jointOwners: joint,
    balances,
    totalCents: balances.reduce((s, b) => s + b.balanceCents, 0),
    receivables: receivables.map((r) => {
      const outstanding = decimalToCents(r.outstanding);
      return {
        ...r,
        amountCents: decimalToCents(r.amount),
        paidCents: decimalToCents(r.paid),
        outstandingCents: outstanding,
        daysOverdue: outstanding > 0 && r.due_date < today ? daysBetweenIso(r.due_date, today) : 0,
        notYetDue: r.due_date > today,
      };
    }),
    commitments: commitments.map((c) => ({
      ...c,
      totalCents: decimalToCents(c.total),
      receivables: coverage.filter((x) => x.commitment_id === c.id),
      instalments: instalments.filter((i) => i.commitment_id === c.id).map((i) => ({ ...i, amountCents: decimalToCents(i.amount) })),
    })),
    threads,
    messages: messages.map((m) => ({ ...m, reply_address: m.reply_token ? replyAddress(m.reply_token, receivingDomain()) : null })),
    events,
    enrollments,
  };
}

export type OwnerDetail = NonNullable<Awaited<ReturnType<typeof ownerDetail>>>;
