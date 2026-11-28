import { randomBytes } from "node:crypto";

import { decimalToCents, firstName, formatCents } from "@/domain/parse";
import { replyAddress, replyTokens } from "@/domain/replies";
import { renderTemplate, unfilledPlaceholders, type TemplateVars } from "@/domain/templates";
import { formatIsoDate, irishDate, isWithinContactHours } from "@/domain/time";
import { EmailProviderError, getReceivedEmail, sendEmail } from "@/lib/email";

import { now } from "./clock";
import { addEvent } from "./events";
import { loadOwnerState } from "./owners";
import { type Db, one, pool, query, transaction } from "./sql";

export const MAX_AUTOMATED_ATTEMPTS = 5;
const RETRY_BACKOFF_SECONDS = [15, 30, 60, 120, 300];

export function receivingDomain(): string {
  return process.env.EMAIL_RECEIVING_DOMAIN?.trim() || "replies.levyline.local";
}

export type MessageRow = {
  id: number;
  thread_id: number | null;
  owner_id: number | null;
  direction: "out" | "in";
  source: "manual" | "automation" | "commitment" | "reply";
  to_email: string | null;
  from_email: string | null;
  subject: string;
  body: string;
  status: "queued" | "sending" | "sent" | "failed" | "cancelled" | "received";
  attempts: number;
  last_error: string | null;
  reply_token: string | null;
  provider_id: string | null;
  in_reply_to: number | null;
  send_day: string | null;
  enrollment_id: number | null;
  at: Date;
};

// --------------------------------------------------------- template vars ---

export async function templateVars(
  ownerId: number,
  opts: { clientId?: number | null; amountCents?: number; receivableIds?: number[]; commitmentId?: number },
  db: Db = pool,
): Promise<TemplateVars> {
  const loaded = await loadOwnerState(ownerId, db);
  if (!loaded) throw new Error("Owner not found");
  const { owner, receivables } = loaded;
  const live = receivables.filter((r) => !r.unit_archived);

  let clientId = opts.clientId ?? null;
  if (clientId == null) {
    // Default to the client this owner owes most to.
    const totals = new Map<number, number>();
    for (const r of live) totals.set(r.client_id, (totals.get(r.client_id) ?? 0) + decimalToCents(r.outstanding));
    clientId = [...totals.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }
  const clientName = clientId != null
    ? (await one<{ name: string }>("select name from clients where id = $1", [clientId], db))?.name ?? ""
    : "";

  const forClient = live.filter((r) => r.client_id === clientId);
  const relevant = opts.receivableIds
    ? forClient.filter((r) => opts.receivableIds!.includes(r.id))
    : forClient.filter((r) => !r.disputed);
  const owing = relevant.filter((r) => decimalToCents(r.outstanding) > 0);
  const amount = opts.amountCents ?? relevant.reduce((s, r) => s + decimalToCents(r.outstanding), 0);
  const oldest = owing.map((r) => r.due_date).sort()[0];

  const vars: TemplateVars = {
    owner_first_name: firstName(owner.full_name),
    owner_name: owner.full_name,
    client_name: clientName,
    development_name: [...new Set(owing.map((r) => r.development_name))].join(", "),
    unit_refs: [...new Set(owing.map((r) => r.unit_ref))].join(", "),
    balance: formatCents(amount),
    oldest_due_date: oldest ? formatIsoDate(oldest) : "",
  };

  if (opts.commitmentId) {
    const instalments = await query<{ due_date: string; amount: string }>(
      "select due_date, amount from instalments where commitment_id = $1 order by seq", [opts.commitmentId], db);
    vars.commitment_schedule = instalments
      .map((i) => `- ${formatIsoDate(i.due_date)}: ${formatCents(decimalToCents(i.amount))}`)
      .join("\n");
    const units = await query<{ unit_ref: string }>(
      `select distinct u.unit_ref from commitment_receivables cr join receivables r on r.id = cr.receivable_id
       join units u on u.id = r.unit_id where cr.commitment_id = $1 order by 1`, [opts.commitmentId], db);
    vars.unit_refs = units.map((u) => u.unit_ref).join(", ");
  }
  return vars;
}

export function renderEmail(subject: string, body: string, vars: TemplateVars) {
  const s = renderTemplate(subject, vars);
  const b = renderTemplate(body, vars);
  // A placeholder with no value (e.g. no unit owing) is an error, not a blank.
  const empty = Object.entries(vars).filter(([, v]) => v === "").map(([k]) => k);
  const usedEmpty = empty.filter((k) => new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`).test(`${subject}\n${body}`));
  return { subject: s, body: b, unfilled: [...unfilledPlaceholders(`${s}\n${b}`), ...usedEmpty] };
}

// ------------------------------------------------------------------ queue ---

export async function findOrCreateThread(db: Db, ownerId: number, subject: string, clientId: number | null) {
  const base = subject.replace(/^(re|fw|fwd):\s*/i, "").trim();
  const existing = await one<{ id: number }>(
    "select id from threads where owner_id = $1 and lower(subject) = lower($2) order by id desc limit 1", [ownerId, base], db);
  if (existing) return existing.id;
  return (await one<{ id: number }>(
    "insert into threads (owner_id, client_id, subject) values ($1, $2, $3) returning id", [ownerId, clientId, base], db))!.id;
}

export async function queueMessage(
  db: Db,
  input: {
    ownerId: number;
    threadId: number;
    toEmail: string;
    subject: string;
    body: string;
    source: "manual" | "automation" | "commitment";
    at: Date;
    sendDay?: string;
    enrollmentId?: number;
  },
): Promise<number> {
  const token = randomBytes(9).toString("hex");
  const row = await one<{ id: number }>(
    `insert into messages (thread_id, owner_id, direction, source, to_email, subject, body, status, reply_token, send_day, enrollment_id, at, next_attempt_at)
     values ($1, $2, 'out', $3, $4, $5, $6, 'queued', $7, $8, $9, $10, now()) returning id`,
    [input.threadId, input.ownerId, input.source, input.toEmail, input.subject, input.body, token, input.sendDay ?? null, input.enrollmentId ?? null, input.at],
    db,
  );
  return row!.id;
}

// ---------------------------------------------------------------- deliver ---

/**
 * Sends a queued message once. Safe to call repeatedly and concurrently: the
 * claim (queued -> sending) lets only one caller through, and the provider
 * idempotency key is the message id, so a retry after a crash can't send a
 * second copy through Resend.
 */
export async function deliverMessage(messageId: number): Promise<MessageRow | undefined> {
  const msg = await one<MessageRow>(
    `update messages set status = 'sending', attempts = attempts + 1, claimed_at = now()
     where id = $1 and status = 'queued' returning *`, [messageId]);
  if (!msg) return one<MessageRow>("select * from messages where id = $1", [messageId]);

  const at = await now();
  const owner = await one<{ do_not_contact: boolean }>("select do_not_contact from owners where id = $1", [msg.owner_id]);
  // Rule 5 is checked again at the moment of sending: DNC may have been set after queueing.
  if (owner?.do_not_contact) {
    return finish(msg, "cancelled", { error: "Not sent: owner is marked do not contact" }, at);
  }
  if (msg.source === "automation") {
    if (!isWithinContactHours(at)) {
      // A retry drifted past 20:00 (or into Sunday): don't send now. Cancel it
      // and let the automation step schedule a fresh attempt in hours.
      return finish(msg, "cancelled", { error: "Contact hours ended before it could be sent; will try again in hours" }, at);
    }
    if (msg.send_day !== irishDate(at)) {
      return finish(msg, "cancelled", { error: "The day changed before it could be sent; will try again" }, at);
    }
  }

  try {
    const result = await sendEmail({
      to: msg.to_email!,
      subject: msg.subject,
      text: msg.body,
      replyTo: replyAddress(msg.reply_token!, receivingDomain()),
      idempotencyKey: `levyline-message-${msg.id}`,
      reference: `message ${msg.id}`,
    });
    return finish(msg, "sent", { providerId: result.providerId }, at);
  } catch (error) {
    const retryable = error instanceof EmailProviderError ? error.retryable : true;
    const message = error instanceof Error ? error.message : String(error);
    // Automated emails retry with backoff; a manual send reports the failure
    // straight away so staff can see it and retry.
    if (retryable && msg.source !== "manual" && msg.attempts < MAX_AUTOMATED_ATTEMPTS) {
      const delay = RETRY_BACKOFF_SECONDS[Math.min(msg.attempts - 1, RETRY_BACKOFF_SECONDS.length - 1)];
      await query(
        `update messages set status = 'queued', last_error = $2, next_attempt_at = now() + make_interval(secs => $3) where id = $1`,
        [msg.id, `Attempt ${msg.attempts} failed: ${message}. Retrying.`, delay]);
      return one<MessageRow>("select * from messages where id = $1", [msg.id]);
    }
    return finish(msg, "failed", { error: retryable ? `${message} (after ${msg.attempts} attempt${msg.attempts === 1 ? "" : "s"})` : message }, at);
  }
}

async function finish(msg: MessageRow, status: "sent" | "failed" | "cancelled", info: { providerId?: string; error?: string }, at: Date) {
  return transaction(async (db) => {
    const row = await one<MessageRow>(
      `update messages set status = $2, provider_id = coalesce($3, provider_id), last_error = $4,
              at = case when $2 = 'sent' then $5 else at end, next_attempt_at = null
       where id = $1 returning *`,
      [msg.id, status, info.providerId ?? null, info.error ?? null, at], db);
    if (status === "sent") {
      await addEvent(db, msg.owner_id, "message_sent", `Email sent: "${msg.subject}"`, at, { messageId: msg.id, source: msg.source, to: msg.to_email });
    } else if (status === "failed") {
      await addEvent(db, msg.owner_id, "message_failed", `Email failed: "${msg.subject}" (${info.error})`, at, { messageId: msg.id, source: msg.source });
    }
    return row;
  });
}

/** Staff pressed Retry on a failed (or cancelled) send. */
export async function retryMessage(messageId: number) {
  const msg = await one<{ id: number; source: string; status: string }>(
    "select id, source, status from messages where id = $1 and direction = 'out' and status in ('failed', 'cancelled')", [messageId]);
  if (!msg) return null;
  if (msg.source === "automation") {
    // Hand it back to the automation step, which re-checks every rule (hours,
    // one per day, do not contact...) and sends a fresh attempt for the step.
    await query("update messages set status = 'cancelled', last_error = 'Retry requested by staff' where id = $1", [msg.id]);
    // Let the owner's run pick it up on the next tick rather than its next re-check.
    await query("update automation_enrollments set updated_at = now() - interval '1 hour' where id = (select enrollment_id from messages where id = $1)", [msg.id]);
    return one<MessageRow>("select * from messages where id = $1", [msg.id]);
  }
  const owner = await one<{ do_not_contact: boolean }>(
    "select o.do_not_contact from owners o join messages m on m.owner_id = o.id where m.id = $1", [msg.id]);
  if (owner?.do_not_contact) return null;
  await query(
    "update messages set status = 'queued', last_error = null, attempts = 0, next_attempt_at = now() where id = $1 and status in ('failed', 'cancelled')",
    [msg.id]);
  return deliverMessage(msg.id);
}

/** Picks up automated retries that are due and sends stuck after a crash. */
export async function processOutbox() {
  // A send that was in flight when the process died: retry it. The provider
  // idempotency key makes this safe with Resend.
  await query(
    "update messages set status = 'queued', next_attempt_at = now() where status = 'sending' and claimed_at < now() - interval '2 minutes'");
  const due = await query<{ id: number }>(
    "select id from messages where status = 'queued' and direction = 'out' and next_attempt_at <= now() order by id limit 20");
  for (const m of due) await deliverMessage(m.id);
}

// ------------------------------------------------------------ manual send ---

export type ManualSendResult = { ownerId: number; name: string; messageId?: number; status?: string; error?: string };

/**
 * Rule 6: a message about a jointly-owned unit can go to each joint owner
 * with a usable address. Each recipient gets their own copy with their own
 * reply address, so each reply lands on the right person's page.
 */
export async function sendManualMessage(input: {
  ownerId: number;
  recipientIds: number[];
  threadId?: number | null;
  clientId?: number | null;
  subject: string;
  body: string;
}): Promise<ManualSendResult[]> {
  const at = await now();
  const results: ManualSendResult[] = [];
  const recipients = [...new Set(input.recipientIds.length ? input.recipientIds : [input.ownerId])];
  for (const recipientId of recipients) {
    const owner = await one<{ id: number; full_name: string; email: string | null; do_not_contact: boolean }>(
      "select id, full_name, email, do_not_contact from owners where id = $1", [recipientId]);
    if (!owner) continue;
    const base = { ownerId: owner.id, name: owner.full_name };
    if (owner.do_not_contact) {
      results.push({ ...base, error: "Do not contact: no email of any kind can be sent" });
      continue;
    }
    if (!owner.email) {
      results.push({ ...base, error: "No usable email address" });
      continue;
    }
    const rendered = renderEmail(input.subject, input.body, await templateVars(owner.id, { clientId: input.clientId }));
    if (rendered.unfilled.length) {
      results.push({ ...base, error: `Can't fill ${rendered.unfilled.map((p) => `{{${p}}}`).join(", ")} for this owner` });
      continue;
    }
    const messageId = await transaction(async (db) => {
      let threadId: number | null = null;
      if (input.threadId && recipientId === input.ownerId) {
        threadId = (await one<{ id: number }>("select id from threads where id = $1 and owner_id = $2", [input.threadId, recipientId], db))?.id ?? null;
      }
      threadId ??= await findOrCreateThread(db, recipientId, rendered.subject, input.clientId ?? null);
      return queueMessage(db, { ownerId: recipientId, threadId, toEmail: owner.email!, subject: rendered.subject, body: rendered.body, source: "manual", at });
    });
    const sent = await deliverMessage(messageId);
    results.push({ ...base, messageId, status: sent?.status, error: sent?.status === "failed" ? sent.last_error ?? "Failed" : undefined });
  }
  return results;
}

// ---------------------------------------------------------------- replies ---

export type InboundResult =
  | { status: "duplicate" }
  | { status: "matched"; messageId: number; ownerId: number }
  | { status: "unmatched"; messageId: number };

/**
 * Handles one email.received webhook. Idempotent: the Resend email id is
 * unique on messages, so a repeated delivery (or two racing) records it once.
 * Throws if the email can't be fetched, so the provider retries later.
 */
export async function receiveReply(emailId: string, webhookData: { to?: string[]; received_for?: string[] }): Promise<InboundResult> {
  if (await one("select 1 from messages where provider_email_id = $1", [emailId])) return { status: "duplicate" };

  const email = await getReceivedEmail(emailId);
  const headerTo = Object.entries(email.headers ?? {})
    .filter(([k]) => /^(to|delivered-to|x-original-to)$/i.test(k))
    .map(([, v]) => String(v));
  const tokens = replyTokens([...(email.to ?? []), ...(webhookData.to ?? []), ...(webhookData.received_for ?? []), ...headerTo]);
  const at = await now();

  return transaction(async (db) => {
    let original: { id: number; owner_id: number; thread_id: number } | undefined;
    for (const token of tokens) {
      original = await one("select id, owner_id, thread_id from messages where reply_token = $1 and direction = 'out'", [token], db);
      if (original) break;
    }
    const body = email.text?.trim() || stripHtml(email.html ?? "") || "(empty reply)";
    const inserted = await one<{ id: number }>(
      `insert into messages (thread_id, owner_id, direction, source, from_email, to_email, subject, body, status, provider_email_id, in_reply_to, at)
       values ($1, $2, 'in', 'reply', $3, $4, $5, $6, 'received', $7, $8, $9)
       on conflict (provider_email_id) do nothing returning id`,
      [original?.thread_id ?? null, original?.owner_id ?? null, email.from, (email.to ?? []).join(", "), email.subject || "(no subject)", body, emailId, original?.id ?? null, at],
      db,
    );
    if (!inserted) return { status: "duplicate" } as const;
    if (!original) return { status: "unmatched", messageId: inserted.id } as const;
    await onOwnerReplied(db, original.owner_id, inserted.id, email.subject, at);
    return { status: "matched", messageId: inserted.id, ownerId: original.owner_id } as const;
  });
}

/** Rule 10: an owner who replies stops getting automated emails until staff resume. */
export async function onOwnerReplied(db: Db, ownerId: number, messageId: number, subject: string, at: Date) {
  await addEvent(db, ownerId, "reply_received", `Reply received: "${subject}"`, at, { messageId });
  const paused = await one(
    "update owners set automation_paused = true, paused_reason = 'replied' where id = $1 and not automation_paused returning id", [ownerId], db);
  if (paused) await addEvent(db, ownerId, "automation_paused", "Automated emails paused because the owner replied", at);
}

/** Staff attach an unmatched reply to the right owner. */
export async function attachReply(messageId: number, ownerId: number) {
  const at = await now();
  return transaction(async (db) => {
    const msg = await one<{ id: number; subject: string }>(
      "select id, subject from messages where id = $1 and direction = 'in' and owner_id is null for update", [messageId], db);
    if (!msg) return false;
    const threadId = await findOrCreateThread(db, ownerId, msg.subject, null);
    await query("update messages set owner_id = $2, thread_id = $3 where id = $1", [messageId, ownerId, threadId], db);
    await onOwnerReplied(db, ownerId, messageId, msg.subject, at);
    return true;
  });
}

function stripHtml(html: string) {
  return html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
}
