import { clientBalanceCents, decideAutomatedSend } from "@/domain/eligibility";
import { describeNode, nextNode, startNode, validateFlow, type FlowGraph, type FlowNode } from "@/domain/flow";
import { irishDate, nextDayWindow } from "@/domain/time";

import { now } from "./clock";
import { addEvent } from "./events";
import { deliverMessage, findOrCreateThread, queueMessage, renderEmail, templateVars } from "./messaging";
import { loadOwnerState } from "./owners";
import { type Db, one, query, transaction } from "./sql";

export type AutomationRow = {
  id: number;
  name: string;
  client_id: number | null;
  graph: FlowGraph;
  published_graph: FlowGraph | null;
  status: "draft" | "active" | "paused";
  updated_at: Date;
};

export async function activateAutomation(id: number) {
  const automation = await one<AutomationRow>("select * from automations where id = $1", [id]);
  if (!automation) return { errors: ["Automation not found"] };
  const issues = validateFlow(automation.graph);
  if (!automation.client_id) issues.unshift({ message: "Choose which client this automation chases for" });
  if (issues.length) return { errors: issues.map((i) => i.message), issues };
  // Owners already in it follow the published copy, so later edits to the
  // draft never change a flow mid-way under them.
  await query("update automations set published_graph = graph, status = 'active', updated_at = now() where id = $1", [id]);
  return { ok: true };
}

export async function enrollOwners(automationId: number, ownerIds: number[]) {
  const at = await now();
  const automation = await one<AutomationRow>("select * from automations where id = $1", [automationId]);
  if (!automation?.published_graph || automation.status !== "active") return { error: "Turn the automation on before adding owners" };
  const start = startNode(automation.published_graph);
  const added: number[] = [];
  const skipped: { ownerId: number; reason: string }[] = [];
  for (const ownerId of ownerIds) {
    const owns = await one(
      `select 1 from unit_owners uo join units u on u.id = uo.unit_id join developments d on d.id = u.development_id
       where uo.owner_id = $1 and uo.ended_at is null and u.archived_at is null and d.client_id = $2`, [ownerId, automation.client_id]);
    if (!owns) {
      skipped.push({ ownerId, reason: "Has no current units with this client" });
      continue;
    }
    const row = await transaction(async (db) => {
      const r = await one<{ id: number }>(
        `insert into automation_enrollments (automation_id, owner_id, status, current_node_id, started_at)
         values ($1, $2, 'active', $3, $4) on conflict do nothing returning id`, [automationId, ownerId, start!.id, at], db);
      if (r) await addEvent(db, ownerId, "automation_step", `Added to automation "${automation.name}"`, at, { automationId });
      return r;
    });
    if (row) added.push(ownerId);
    else skipped.push({ ownerId, reason: "Already in this automation" });
  }
  return { added, skipped };
}

export async function cancelEnrollment(enrollmentId: number) {
  const at = await now();
  return transaction(async (db) => {
    const e = await one<{ owner_id: number; name: string }>(
      `update automation_enrollments e set status = 'cancelled', exit_reason = 'Removed by staff', updated_at = now()
       from automations a where e.id = $1 and a.id = e.automation_id and e.status = 'active' returning e.owner_id, a.name`, [enrollmentId], db);
    if (e) await addEvent(db, e.owner_id, "automation_step", `Removed from automation "${e.name}" by staff`, at);
    return !!e;
  });
}

// ------------------------------------------------------------------ engine ---

type EnrollmentRow = {
  id: number;
  automation_id: number;
  owner_id: number;
  current_node_id: string;
  wait_until: Date | null;
  held_reason: string | null;
  started_at: Date;
  name: string;
  client_id: number;
  published_graph: FlowGraph;
};

/**
 * Moves every due owner on by as many steps as they can take right now.
 * Each owner is handled in their own transaction with a row lock, so owners
 * progress independently and two workers can't run the same owner at once.
 */
export async function runEnrollments() {
  const at = await now();
  const due = await query<{ id: number }>(
    `select e.id from automation_enrollments e join automations a on a.id = e.automation_id
     where e.status = 'active' and a.status = 'active'
       and (e.wait_until is null or e.wait_until <= $1)
       and (e.held_reason is null or e.updated_at < now() - interval '15 seconds' or e.wait_until is not null)
     order by e.id limit 200`, [at]);
  const toDeliver: number[] = [];
  for (const { id } of due) {
    try {
      const messageId = await advanceEnrollment(id);
      if (messageId) toDeliver.push(messageId);
    } catch (error) {
      console.error(`[automations] enrollment ${id}:`, error);
    }
  }
  // Sent outside the owner's transaction: a slow provider never holds locks.
  for (const messageId of toDeliver) await deliverMessage(messageId);
}

async function advanceEnrollment(enrollmentId: number): Promise<number | null> {
  return transaction(async (db) => {
    const e = await one<EnrollmentRow>(
      `select e.*, a.name, a.client_id, a.published_graph from automation_enrollments e
       join automations a on a.id = e.automation_id
       where e.id = $1 and e.status = 'active' for update of e skip locked`, [enrollmentId], db);
    if (!e) return null;
    const at = await now();
    const graph = e.published_graph;

    for (let guard = 0; guard < 50; guard++) {
      const node = graph.nodes.find((n) => n.id === e.current_node_id);
      if (!node) {
        await finishEnrollment(db, e, "exited", "Its step no longer exists in the automation", at);
        return null;
      }
      const d = node.data;
      if (d.kind === "start") {
        await moveTo(db, e, nextNode(graph, node.id));
        continue;
      }
      if (d.kind === "end") {
        await finishEnrollment(db, e, "completed", "Reached the end", at);
        return null;
      }
      if (d.kind === "wait") {
        const step = await one<{ id: number }>("select id from enrollment_steps where enrollment_id = $1 and node_id = $2", [e.id, node.id], db);
        if (!step) {
          const until = new Date(at.getTime() + d.minutes * 60_000);
          await recordStep(db, e, node, `Waiting until ${until.toISOString()}`, at);
          await query("update automation_enrollments set wait_until = $2, held_reason = null, updated_at = now() where id = $1", [e.id, until], db);
          await addEvent(db, e.owner_id, "automation_step", `"${e.name}": waiting ${d.minutes} min`, at, { automationId: e.automation_id });
          return null;
        }
        if (e.wait_until && e.wait_until > at) return null;
        await moveTo(db, e, nextNode(graph, node.id));
        continue;
      }
      if (d.kind === "branch") {
        const answer = await evaluateBranch(db, e, d);
        await recordStep(db, e, node, answer ? "yes" : "no", at);
        await addEvent(db, e.owner_id, "automation_step", `"${e.name}": ${describeNode(node)} ${answer ? "Yes" : "No"}`, at, { automationId: e.automation_id });
        await moveTo(db, e, nextNode(graph, node.id, answer ? "yes" : "no"));
        continue;
      }
      // Send email.
      const result = await emailStep(db, e, node, at);
      if (result === "advance") {
        await moveTo(db, e, nextNode(graph, node.id));
        continue;
      }
      return typeof result === "number" ? result : null;
    }
    return null;
  });
}

async function moveTo(db: Db, e: EnrollmentRow, next: FlowNode | undefined) {
  if (!next) throw new Error(`Enrollment ${e.id}: no next step after ${e.current_node_id}`);
  e.current_node_id = next.id;
  e.wait_until = null;
  e.held_reason = null;
  await query(
    "update automation_enrollments set current_node_id = $2, wait_until = null, held_reason = null, updated_at = now() where id = $1",
    [e.id, next.id], db);
}

async function recordStep(db: Db, e: EnrollmentRow, node: FlowNode, outcome: string, at: Date, messageId?: number) {
  await query(
    `insert into enrollment_steps (enrollment_id, node_id, kind, outcome, message_id, at) values ($1, $2, $3, $4, $5, $6)
     on conflict (enrollment_id, node_id) do update set outcome = excluded.outcome, message_id = coalesce(excluded.message_id, enrollment_steps.message_id)`,
    [e.id, node.id, node.data.kind, outcome, messageId ?? null, at], db);
}

async function hold(db: Db, e: EnrollmentRow, reason: string, until: Date | null, at: Date) {
  if (e.held_reason !== reason) {
    await addEvent(db, e.owner_id, "automation_held", `"${e.name}" held back: ${reason}`, at, { automationId: e.automation_id });
  }
  await query("update automation_enrollments set held_reason = $2, wait_until = $3, updated_at = now() where id = $1", [e.id, reason, until], db);
}

async function finishEnrollment(db: Db, e: EnrollmentRow, status: "completed" | "exited", reason: string, at: Date) {
  await query(
    "update automation_enrollments set status = $2, exit_reason = $3, held_reason = null, wait_until = null, updated_at = now() where id = $1",
    [e.id, status, reason], db);
  await addEvent(db, e.owner_id, "automation_step", `"${e.name}" ${status === "completed" ? "finished" : "stopped"}: ${reason}`, at, { automationId: e.automation_id });
}

/**
 * One email per step, ever. The step row is unique per (owner run, node) and
 * points at its message; retries reuse that message (and its provider
 * idempotency key). A new message is only created if the previous one was
 * never sent (cancelled), e.g. contact hours ended mid-retry.
 */
async function emailStep(db: Db, e: EnrollmentRow, node: FlowNode, at: Date): Promise<"advance" | "stop" | number> {
  const d = node.data as Extract<FlowNode["data"], { kind: "email" }>;
  const step = await one<{ message_id: number | null; status: string | null; last_error: string | null }>(
    `select s.message_id, m.status, m.last_error from enrollment_steps s left join messages m on m.id = s.message_id
     where s.enrollment_id = $1 and s.node_id = $2`, [e.id, node.id], db);
  if (step?.message_id) {
    if (step.status === "sent") return "advance";
    if (step.status === "queued" || step.status === "sending") return "stop";
    if (step.status === "failed") {
      await hold(db, e, `Email failed: ${step.last_error ?? "unknown error"}. Retry it from the conversation.`, null, at);
      return "stop";
    }
    // cancelled: never sent, so it's safe to try this step again below.
  }

  const loaded = await loadOwnerState(e.owner_id, db);
  if (!loaded) {
    await finishEnrollment(db, e, "exited", "Owner no longer exists", at);
    return "stop";
  }
  const today = irishDate(at);
  const alreadyToday = !!(await one(
    `select 1 from messages where owner_id = $1 and source = 'automation' and send_day = $2 and status in ('queued', 'sending', 'sent')`,
    [e.owner_id, today], db));
  const decision = decideAutomatedSend({ state: loaded.state, clientId: e.client_id, now: at, today, alreadyEmailedToday: alreadyToday });

  if (decision.action === "exit") {
    await finishEnrollment(db, e, "exited", decision.reason, at);
    return "stop";
  }
  if (decision.action === "hold") {
    await hold(db, e, decision.reason, null, at);
    return "stop";
  }
  if (decision.action === "wait") {
    await hold(db, e, `${decision.reason}; next try ${decision.until.toISOString()}`, decision.until, at);
    return "stop";
  }

  const vars = await templateVars(e.owner_id, { clientId: e.client_id, amountCents: decision.amountCents, receivableIds: decision.receivableIds }, db);
  const rendered = renderEmail(d.subject, d.body, vars);
  if (rendered.unfilled.length) {
    await hold(db, e, `Can't fill ${rendered.unfilled.map((p) => `{{${p}}}`).join(", ")} for this owner`, null, at);
    return "stop";
  }
  // The one-automated-email-per-day index can still reject this if another
  // automation got there first in a parallel transaction: then wait a day.
  await db.query("savepoint send_email");
  try {
    const threadId = await findOrCreateThread(db, e.owner_id, rendered.subject, e.client_id);
    const messageId = await queueMessage(db, {
      ownerId: e.owner_id, threadId, toEmail: loaded.state.email!, subject: rendered.subject, body: rendered.body,
      source: "automation", at, sendDay: today, enrollmentId: e.id,
    });
    await recordStep(db, e, node, `Email queued: ${rendered.subject}`, at, messageId);
    await query("update automation_enrollments set held_reason = null, wait_until = null, updated_at = now() where id = $1", [e.id], db);
    await addEvent(db, e.owner_id, "automation_step", `"${e.name}": sending "${rendered.subject}"`, at, { automationId: e.automation_id, messageId });
    return messageId;
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
    await db.query("rollback to savepoint send_email");
    const until = nextDayWindow(at);
    await hold(db, e, `Already sent one automated email today; next try ${until.toISOString()}`, until, at);
    return "stop";
  }
}

async function evaluateBranch(db: Db, e: EnrollmentRow, d: Extract<FlowNode["data"], { kind: "branch" }>): Promise<boolean> {
  switch (d.condition) {
    case "has_replied":
      return !!(await one("select 1 from messages where owner_id = $1 and direction = 'in' and at >= $2", [e.owner_id, e.started_at], db));
    case "has_commitment":
      return !!(await one("select 1 from commitments where owner_id = $1 and client_id = $2 and status = 'active'", [e.owner_id, e.client_id], db));
    case "commitment_broken":
      return !!(await one(
        `select 1 from commitments c where c.owner_id = $1 and c.client_id = $2 and c.status = 'broken'
         and not exists (select 1 from commitments c2 where c2.owner_id = c.owner_id and c2.client_id = c.client_id and c2.status = 'active')`,
        [e.owner_id, e.client_id], db));
    case "balance_over": {
      const loaded = await loadOwnerState(e.owner_id, db);
      return !!loaded && clientBalanceCents(loaded.state, e.client_id) > Math.round(Number(d.amountEuros ?? 0) * 100);
    }
  }
}

/** For the owner page: where this owner is in each automation. */
export async function enrollmentsForOwner(ownerId: number) {
  const rows = await query<{
    id: number; automation_id: number; name: string; status: string; current_node_id: string; wait_until: Date | null;
    held_reason: string | null; exit_reason: string | null; started_at: Date; published_graph: FlowGraph | null;
  }>(
    `select e.id, e.automation_id, a.name, e.status, e.current_node_id, e.wait_until, e.held_reason, e.exit_reason, e.started_at, a.published_graph
     from automation_enrollments e join automations a on a.id = e.automation_id
     where e.owner_id = $1 order by e.status = 'active' desc, e.id desc`, [ownerId]);
  const steps = await query<{ enrollment_id: number; node_id: string; kind: string; outcome: string; message_id: number | null; at: Date; message_status: string | null }>(
    `select s.enrollment_id, s.node_id, s.kind, s.outcome, s.message_id, s.at, m.status as message_status
     from enrollment_steps s left join messages m on m.id = s.message_id
     where s.enrollment_id = any($1) order by s.at, s.id`, [rows.map((r) => r.id)]);
  return rows.map(({ published_graph, ...r }) => ({
    ...r,
    current_step: describeNode(published_graph?.nodes.find((n) => n.id === r.current_node_id)),
    steps: steps.filter((s) => s.enrollment_id === r.id).map((s) => ({
      ...s, label: describeNode(published_graph?.nodes.find((n) => n.id === s.node_id)),
    })),
  }));
}

