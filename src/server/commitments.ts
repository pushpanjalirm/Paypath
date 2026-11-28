import { isInstalmentMissed, validateCommitment, type NewCommitment } from "@/domain/commitments";
import { centsToDecimal, decimalToCents, formatCents } from "@/domain/parse";
import { formatIsoDate, irishDate } from "@/domain/time";
import { listTemplates } from "@/lib/templates";

import { now } from "./clock";
import { addEvent } from "./events";
import { deliverMessage, findOrCreateThread, queueMessage, renderEmail, templateVars } from "./messaging";
import { ownerReceivables } from "./owners";
import { one, pool, query, transaction } from "./sql";

export async function createCommitment(ownerId: number, input: NewCommitment & { note?: string }) {
  const at = await now();
  const today = irishDate(at);

  const result = await transaction(async (db) => {
    // Serialise commitments for one owner so two clicks can't both pass rule 13.
    await db.query("select id from owners where id = $1 for update", [ownerId]);
    const receivables = await ownerReceivables(ownerId, db);
    const hasActive = !!(await one(
      "select 1 from commitments where owner_id = $1 and client_id = $2 and status = 'active'", [ownerId, input.clientId], db));
    const errors = validateCommitment({
      commitment: input,
      hasActiveCommitmentForClient: hasActive,
      today,
      ownerReceivables: receivables
        .filter((r) => !r.unit_archived)
        .map((r) => ({
          id: r.id,
          clientId: r.client_id,
          outstandingCents: decimalToCents(r.outstanding),
          disputed: r.disputed,
          coveredByActiveCommitment: r.active_commitment_id != null,
        })),
    });
    if (errors.length) return { errors } as const;

    const total = input.instalments.reduce((s, i) => s + i.amountCents, 0);
    const commitment = (await one<{ id: number }>(
      "insert into commitments (owner_id, client_id, status, total, note, at) values ($1, $2, 'active', $3, $4, $5) returning id",
      [ownerId, input.clientId, centsToDecimal(total), input.note ?? null, at], db))!;
    for (const rid of input.receivableIds) {
      await query("insert into commitment_receivables (commitment_id, receivable_id) values ($1, $2)", [commitment.id, rid], db);
    }
    for (const [i, inst] of input.instalments.entries()) {
      await query("insert into instalments (commitment_id, seq, due_date, amount) values ($1, $2, $3, $4)",
        [commitment.id, i + 1, inst.dueDate, centsToDecimal(inst.amountCents)], db);
    }
    const schedule = input.instalments.map((i) => `${formatCents(i.amountCents)} on ${formatIsoDate(i.dueDate)}`).join(", ");
    await addEvent(db, ownerId, "commitment_recorded",
      input.instalments.length === 1 ? `Commitment recorded: ${schedule}` : `Payment plan recorded: ${input.instalments.length} instalments (${schedule})`,
      at, { commitmentId: commitment.id });
    return { commitmentId: commitment.id } as const;
  });
  if ("errors" in result) return result;

  // Rule 16: confirmation email, unless do not contact (rule 5).
  const confirmation = await sendCommitmentConfirmation(ownerId, result.commitmentId, input.clientId);
  return { ...result, confirmation };
}

async function sendCommitmentConfirmation(ownerId: number, commitmentId: number, clientId: number) {
  const owner = await one<{ email: string | null; do_not_contact: boolean }>("select email, do_not_contact from owners where id = $1", [ownerId]);
  const at = await now();
  if (owner?.do_not_contact) {
    await addEvent(pool, ownerId, "message_failed", "Commitment confirmation not sent: owner is do not contact (rule 5)", at);
    return { sent: false, reason: "Do not contact: confirmation not sent" };
  }
  if (!owner?.email) return { sent: false, reason: "No usable email: confirmation not sent" };
  const template = (await listTemplates()).find((t) => t.id === "commitment-confirmation");
  if (!template) return { sent: false, reason: "commitment-confirmation template is missing" };
  const rendered = renderEmail(template.subject, template.body, await templateVars(ownerId, { clientId, commitmentId }));
  if (rendered.unfilled.length) return { sent: false, reason: `Couldn't fill ${rendered.unfilled.join(", ")}` };
  const messageId = await transaction(async (db) => {
    const threadId = await findOrCreateThread(db, ownerId, rendered.subject, clientId);
    return queueMessage(db, { ownerId, threadId, toEmail: owner.email!, subject: rendered.subject, body: rendered.body, source: "commitment", at });
  });
  const msg = await deliverMessage(messageId);
  return { sent: msg?.status === "sent", messageId, status: msg?.status, reason: msg?.last_error ?? undefined };
}

export async function markInstalmentPaid(instalmentId: number, paid: boolean) {
  const at = await now();
  return transaction(async (db) => {
    const inst = await one<{ id: number; commitment_id: number; seq: number; amount: string; due_date: string; owner_id: number; status: string }>(
      `update instalments i set paid_at = case when $2 then $3::timestamptz else null end
       from commitments c where i.id = $1 and c.id = i.commitment_id
       returning i.id, i.commitment_id, i.seq, i.amount, i.due_date, c.owner_id, c.status`, [instalmentId, paid, at], db);
    if (!inst) return null;
    await addEvent(db, inst.owner_id, "instalment_paid",
      `${paid ? "Marked paid" : "Marked unpaid"}: instalment ${inst.seq} (${formatCents(decimalToCents(inst.amount))}, due ${formatIsoDate(inst.due_date)})`, at);
    const remaining = await one<{ n: number }>(
      "select count(*)::int as n from instalments where commitment_id = $1 and paid_at is null", [inst.commitment_id], db);
    if (remaining?.n === 0 && inst.status === "active") {
      await query("update commitments set status = 'completed' where id = $1", [inst.commitment_id], db);
      await addEvent(db, inst.owner_id, "commitment_completed", "Commitment completed: every instalment is paid", at);
    }
    return inst;
  });
}

export async function cancelCommitment(commitmentId: number) {
  const at = await now();
  return transaction(async (db) => {
    const c = await one<{ owner_id: number }>(
      "update commitments set status = 'cancelled' where id = $1 and status = 'active' returning owner_id", [commitmentId], db);
    if (c) await addEvent(db, c.owner_id, "commitment_broken", "Commitment cancelled by staff", at);
    return !!c;
  });
}

/** Rule 15, run by the worker: unpaid 3 days after its date -> missed -> broken. */
export async function checkMissedInstalments() {
  const at = await now();
  const today = irishDate(at);
  const candidates = await query<{ id: number; commitment_id: number; seq: number; due_date: string; amount: string; owner_id: number }>(
    `select i.id, i.commitment_id, i.seq, i.due_date, i.amount, c.owner_id
     from instalments i join commitments c on c.id = i.commitment_id
     where c.status = 'active' and i.paid_at is null and i.missed_at is null and i.due_date < $1`, [today]);
  for (const inst of candidates) {
    if (!isInstalmentMissed({ dueDate: inst.due_date, paid: false }, today)) continue;
    await transaction(async (db) => {
      const updated = await one("update instalments set missed_at = $2 where id = $1 and missed_at is null and paid_at is null returning id", [inst.id, at], db);
      if (!updated) return;
      await addEvent(db, inst.owner_id, "instalment_missed",
        `Instalment ${inst.seq} missed: ${formatCents(decimalToCents(inst.amount))} was due ${formatIsoDate(inst.due_date)}`, at);
      const broke = await one("update commitments set status = 'broken', broken_at = $2 where id = $1 and status = 'active' returning id", [inst.commitment_id, at], db);
      if (broke) {
        await addEvent(db, inst.owner_id, "commitment_broken", "Commitment broken: its receivables can be chased again", at, { commitmentId: inst.commitment_id });
      }
    });
  }
}
