// The scenario behind `npm run test:integration`. Run it through run.ts, which
// points it at a throwaway database first.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Webhook } from "svix";

import { migrate } from "@/server/migrate";
import { analyzeCsv, commitImport, previewImport } from "@/server/import";
import { listOwners } from "@/server/owners";
import { ownerDetail } from "@/server/owner-detail";
import { processOutbox, retryMessage, sendManualMessage } from "@/server/messaging";
import { createCommitment, checkMissedInstalments } from "@/server/commitments";
import { activateAutomation, enrollOwners, runEnrollments } from "@/server/automations";
import { setClock, now } from "@/server/clock";
import { one, pool, query } from "@/server/sql";
import { POST as webhook } from "@/app/api/webhooks/resend/route";
import { PATCH as patchOwner } from "@/app/api/owners/[id]/route";
import { irishLocalToInstant } from "@/domain/time";

const log = (...a: unknown[]) => console.log("✔", ...a);
const idOf = async (name: string) => (await one<{ id: number }>("select id from owners where full_name = $1 order by id limit 1", [name]))!.id;

async function importFile(file: string, decide?: (plan: any) => { merges?: any[]; archiveUnitIds?: number[] }) {
  const csvText = await readFile(`data/${file}`, "utf8");
  const { mapping } = analyzeCsv(csvText);
  let options = { slashOrder: "DMY" as const, merges: [] as any[], archiveUnitIds: [] as number[] };
  let pv: any = await previewImport({ csvText, mapping, options });
  if (decide) { options = { ...options, ...decide(pv.plan) }; pv = await previewImport({ csvText, mapping, options }); }
  const res: any = await commitImport({ csvText, mapping, options, signature: pv.signature, filename: file });
  assert.ok(!res.error, res.error);
  return res.plan;
}
const count = async (t: string) => (await one<{ n: number }>(`select count(*)::int as n from ${t}`))!.n;

async function simulateReply(to: string, text: string, deliveries = 1) {
  const emailId = randomUUID();
  await mkdir(".mailbox/inbox", { recursive: true });
  await writeFile(`.mailbox/inbox/${emailId}.json`, JSON.stringify({ id: emailId, from: "me@example.com", to: [to], subject: "Re: test", text, html: null, messageId: null, headers: {}, receivedAt: new Date().toISOString() }));
  const payload = JSON.stringify({ type: "email.received", data: { email_id: emailId, to: [to], received_for: [to] } });
  const out = [];
  for (let i = 0; i < deliveries; i++) {
    const ts = new Date();
    const sig = new Webhook(process.env.RESEND_WEBHOOK_SECRET!).sign("msg_1", ts, payload);
    const res = await webhook(new Request("http://x/api/webhooks/resend", { method: "POST", body: payload, headers: { "svix-id": "msg_1", "svix-timestamp": String(Math.floor(ts.getTime() / 1000)), "svix-signature": sig } }));
    out.push({ status: res.status, body: await res.json() });
  }
  return out;
}

async function main() {
  process.env.EMAIL_LOCAL_FAILURE_RATE = "0";
  await pool.query("drop schema public cascade; create schema public;");
  await migrate(); await migrate();
  log("migrations apply (twice is a no-op)");

  // ---------------- Part 1 ----------------
  await setClock({ appNow: "2026-11-27T10:00:00Z", frozen: true });
  await importFile("owners-and-receivables.csv");
  assert.equal(await count("owners"), 29); assert.equal(await count("receivables"), 39);
  const eoin = await idOf("Eoin Fitzgerald");
  assert.equal((await one<any>("select do_not_contact from owners where id = $1", [eoin])).do_not_contact, true);
  assert.equal((await one<any>("select disputed from receivables where demand_ref = 'D-1091'")).disputed, true);
  log("first import: 29 owners, 39 receivables, DNC + dispute flags from notes");

  const again = await importFile("owners-and-receivables.csv");
  assert.equal(again.owners.filter((o: any) => o.action !== "unchanged").length, 0);
  assert.equal(await count("owners"), 29); assert.equal(await count("receivables"), 39); assert.equal(await count("unit_owners"), 30);
  log("same file again: nothing duplicated");

  const fiona = await idOf("Fiona Tierney");
  const r = await patchOwner(new Request("http://x", { method: "PATCH", body: JSON.stringify({ email: "fiona.corrected@example.com" }) }), { params: Promise.resolve({ id: String(fiona) }) });
  assert.equal(r.status, 200);

  const p2 = await importFile("owners-and-receivables-update.csv", (plan) => {
    const una = plan.mergeSuggestions.find((s: any) => s.members.some((m: any) => m.name === "Úna Daly"));
    return { merges: [{ members: una.members.map((m: any) => m.member), primary: una.members.find((m: any) => !m.existing).member }], archiveUnitIds: plan.missingUnits.map((u: any) => u.unitId) };
  });
  assert.equal(p2.skipped.length, 0);
  assert.equal((await one<any>("select email from owners where id = $1", [fiona])).email, "fiona.corrected@example.com");
  assert.equal((await one<any>("select email from owners where full_name = 'Deirdre Dunne'")).email, "deirdre.dunne.home@example.com");
  assert.equal((await query("select id from owners where full_name = 'Úna Daly'")).length, 1);
  assert.equal((await one<any>("select email from owners where full_name = 'Úna Daly'")).email, "una.daly17@example.com");
  assert.ok((await one<any>("select archived_at from units where unit_ref = 'MI-106'")).archived_at);
  const cathal = await idOf("Cathal Lynch");
  assert.equal((await query("select 1 from unit_owners where owner_id = $1 and ended_at is null", [cathal])).length, 0);
  assert.equal(await count("receivables"), 46);
  log("update file: staff edit kept, email change applied, Úna merged on confirmation, MI-106 archived, N04 handed to Ruth");

  const list = await listOwners();
  const liam = list.find((o) => o.full_name === "Liam Gallagher")!;
  assert.equal(Number(liam.balance), 0);
  const declanMI = list.find((o) => o.full_name === "Declan Kennedy" && o.email)!;
  assert.equal(Number(declanMI.balance), 0, "archived unit no longer counts");
  const orla = list.find((o) => o.full_name === "Orla McCarthy")!;
  assert.equal(Number(orla.balance), -245);
  log("owners list: balances honour payments, archive and credits", list.length, "owners");

  // ---------------- Part 2 ----------------
  const niamh = await idOf("Niamh Kelly"); const emer = await idOf("Emer O'Brien");
  const sent = await sendManualMessage({ ownerId: niamh, recipientIds: [niamh, emer], subject: "Your {{development_name}} account", body: "Dear {{owner_first_name}}, you owe {{balance}}." });
  assert.equal(sent.find((s) => s.ownerId === niamh)!.status, "sent");
  assert.match(sent.find((s) => s.ownerId === emer)!.error!, /No usable email/);
  const m = await one<any>("select * from messages where owner_id = $1", [niamh]);
  assert.match(m.body, /Dear Niamh, you owe €1,795\.75/);
  const dnc = await sendManualMessage({ ownerId: eoin, recipientIds: [eoin], subject: "x", body: "y" });
  assert.match(dnc[0].error!, /Do not contact/);
  assert.equal((await query("select 1 from messages where owner_id = $1", [eoin])).length, 0);
  log("manual send: rendered per owner, joint owner without email reported, DNC refused (rule 5/6)");

  const replies = await simulateReply(`reply+${m.reply_token}@replies.levyline.local`, "I'll pay Friday\n\nOn Fri wrote:\n> old", 2);
  assert.equal(replies[0].body.status, "matched"); assert.equal(replies[1].body.status, "duplicate");
  assert.equal((await query("select 1 from messages where owner_id = $1 and direction = 'in'", [niamh])).length, 1);
  const inbound = await one<any>("select thread_id from messages where owner_id = $1 and direction = 'in'", [niamh]);
  assert.equal(inbound.thread_id, m.thread_id);
  assert.equal((await one<any>("select automation_paused, paused_reason from owners where id = $1", [niamh])).paused_reason, "replied");
  log("reply: matched by token, same thread, duplicate webhook stored once, automation paused (rules 7, 10)");

  const bad = await webhook(new Request("http://x", { method: "POST", body: "{}", headers: { "svix-id": "a", "svix-timestamp": "1", "svix-signature": "v1,nope" } }));
  assert.equal(bad.status, 401);
  const un = await simulateReply("someone@else.example", "who am I");
  assert.equal(un[0].body.status, "unmatched");
  log("forged webhook rejected; unmatched reply kept for staff");

  // Commitments
  const bad1: any = await createCommitment(fiona, { clientId: 1, receivableIds: [], instalments: [{ dueDate: "2027-02-01", amountCents: 100 }] });
  assert.ok(bad1.errors.some((e: string) => /within 30 days/.test(e)));
  const fRecs = await query<any>("select r.id, r.client_id, r.amount - r.paid as o from receivables r join unit_owners uo on uo.unit_id = r.unit_id where uo.owner_id = $1 and uo.ended_at is null", [fiona]);
  const ok1: any = await createCommitment(fiona, { clientId: fRecs[0].client_id, receivableIds: [fRecs[0].id], instalments: [{ dueDate: "2026-12-01", amountCents: 10000 }, { dueDate: "2026-12-15", amountCents: 5000 }] });
  assert.ok(ok1.commitmentId, JSON.stringify(ok1)); assert.equal(ok1.confirmation.sent, true);
  const conf = await one<any>("select body from messages where owner_id = $1 and source = 'commitment'", [fiona]);
  assert.match(conf.body, /1 December 2026: €100\.00/);
  const dup: any = await createCommitment(fiona, { clientId: fRecs[0].client_id, receivableIds: [fRecs[1].id], instalments: [{ dueDate: "2026-12-01", amountCents: 100 }] });
  assert.ok(dup.errors.some((e: string) => /already has an active/.test(e)));
  const eoinRec = await one<any>("select r.id, r.client_id from receivables r join unit_owners uo on uo.unit_id = r.unit_id where uo.owner_id = $1", [eoin]);
  const dncC: any = await createCommitment(eoin, { clientId: eoinRec.client_id, receivableIds: [eoinRec.id], instalments: [{ dueDate: "2026-12-01", amountCents: 100 }] });
  assert.ok(dncC.commitmentId); assert.equal(dncC.confirmation.sent, false);
  log("commitments: rules 11-13 enforced, confirmation sent (rule 16), DNC owner gets none");

  const detail = await ownerDetail(fiona);
  assert.ok(detail!.receivables.find((r) => r.id === fRecs[0].id)!.active_commitment_id);
  log("owner detail loads", detail!.events.length, "timeline events");

  // ---------------- Part 3 ----------------
  const harbour = (await one<any>("select id from clients where name like 'Harbour%'")).id;
  const graph = {
    nodes: [
      { id: "start", position: { x: 0, y: 0 }, data: { kind: "start" } },
      { id: "e1", position: { x: 0, y: 0 }, data: { kind: "email", templateId: "friendly-reminder", subject: "Your {{development_name}} service charge", body: "Dear {{owner_first_name}}, {{balance}} on {{unit_refs}} due {{oldest_due_date}}." } },
      { id: "w", position: { x: 0, y: 0 }, data: { kind: "wait", minutes: 5 } },
      { id: "b", position: { x: 0, y: 0 }, data: { kind: "branch", condition: "balance_over", amountEuros: 1000 } },
      { id: "e2", position: { x: 0, y: 0 }, data: { kind: "email", templateId: "final-reminder", subject: "Final reminder: {{balance}} outstanding", body: "Dear {{owner_first_name}}, final." } },
      { id: "end", position: { x: 0, y: 0 }, data: { kind: "end" } },
    ],
    edges: [
      { id: "1", source: "start", target: "e1" }, { id: "2", source: "e1", target: "w" }, { id: "3", source: "w", target: "b" },
      { id: "4", source: "b", target: "e2", sourceHandle: "yes" }, { id: "5", source: "b", target: "end", sourceHandle: "no" }, { id: "6", source: "e2", target: "end" },
    ],
  };
  const a1 = (await one<any>("insert into automations (name, client_id, graph) values ('Chase', $1, $2) returning id", [harbour, JSON.stringify(graph)])).id;
  const a2 = (await one<any>("insert into automations (name, client_id, graph) values ('Second', $1, $2) returning id", [harbour, JSON.stringify(graph)])).id;
  assert.deepEqual(await activateAutomation(a1), { ok: true }); await activateAutomation(a2);

  // Saturday 19:58 Irish time
  await setClock({ appNow: irishLocalToInstant(2026, 11, 28, 19, 58).toISOString(), frozen: true });
  const names = ["Kevin Kinsella", "Eoin Fitzgerald", "Niamh Kelly", "Liam Gallagher", "Róisín Ní Bhriain", "Emer Power", "Gráinne Nolan", "Fiona Tierney"];
  const ids = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await idOf(n)])));
  await enrollOwners(a1, Object.values(ids));
  await enrollOwners(a2, [ids["Kevin Kinsella"]]);
  await runEnrollments(); await runEnrollments();
  const state = async () => Object.fromEntries((await query<any>("select o.full_name, e.status, e.current_node_id, e.held_reason, e.exit_reason from automation_enrollments e join owners o on o.id = e.owner_id where e.automation_id = $1", [a1])).map((r) => [r.full_name, r]));
  let s = await state();
  const autoMsgs = async (id: number) => query<any>("select subject, send_day, status from messages where owner_id = $1 and source = 'automation' order by id", [id]);
  assert.equal((await autoMsgs(ids["Kevin Kinsella"])).length, 1, "Kevin: one email across two automations");
  assert.match(s["Eoin Fitzgerald"].held_reason, /Do not contact/);
  assert.match(s["Niamh Kelly"].held_reason, /replied/);
  assert.equal(s["Liam Gallagher"].status, "exited");
  assert.match(s["Róisín Ní Bhriain"].held_reason, /deceased/);
  assert.match(s["Gráinne Nolan"].held_reason, /No usable email/);
  assert.equal((await autoMsgs(ids["Fiona Tierney"])).length, 1, "Fiona still chased for uncommitted receivable");
  const fionaMsg = (await query<any>("select body from messages where owner_id = $1 and source = 'automation'", [ids["Fiona Tierney"]]))[0];
  const other = Number(fRecs[1].o).toLocaleString("en-IE", { minimumFractionDigits: 2 });
  assert.ok(fionaMsg.body.includes(`€${other}`), `only the receivable not in the commitment (€${other}): ` + fionaMsg.body);
  log("Saturday 19:58: sends obey rules 5, 8, 9 (one/day across automations), 10, 14", JSON.stringify(Object.fromEntries(Object.entries(s).map(([k, v]: any) => [k, v.held_reason ?? v.status]))));

  // 5 minutes later: wait done, but it's 20:03 Saturday -> must wait until Monday 08:00
  await setClock({ appNow: irishLocalToInstant(2026, 11, 28, 20, 4).toISOString(), frozen: true });
  await runEnrollments(); await runEnrollments();
  s = await state();
  assert.equal((await autoMsgs(ids["Kevin Kinsella"])).length, 1);
  assert.match(s["Kevin Kinsella"].held_reason, /Outside contact hours.*2026-11-30T08:00/);
  log("Saturday 20:04: second email held until Monday 08:00");

  await setClock({ appNow: irishLocalToInstant(2026, 11, 29, 12, 0).toISOString(), frozen: true });
  await runEnrollments();
  assert.equal((await autoMsgs(ids["Kevin Kinsella"])).length, 1);
  await setClock({ appNow: irishLocalToInstant(2026, 11, 30, 8, 1).toISOString(), frozen: true });
  await runEnrollments(); await runEnrollments();
  const kevin = await autoMsgs(ids["Kevin Kinsella"]);
  assert.equal(kevin.length, 2); assert.match(kevin[1].subject, /Final reminder/);
  assert.notEqual(kevin[0].send_day, kevin[1].send_day);
  s = await state();
  assert.equal(s["Kevin Kinsella"].status, "completed");
  log("Sunday nothing; Monday 08:01 final reminder (balance branch yes), Kevin completed");
  const second = await one<any>("select status, held_reason, current_node_id from automation_enrollments where automation_id = $1", [a2]);
  assert.match(second.held_reason, /Already sent one automated email today/);
  log("second automation for Kevin held by one-per-day:", second.held_reason);

  // Flaky provider: retries without duplicates.
  process.env.EMAIL_LOCAL_FAILURE_RATE = "1";
  await setClock({ appNow: irishLocalToInstant(2026, 12, 1, 9, 0).toISOString(), frozen: true });
  await runEnrollments();
  const k2 = await query<any>("select id, status, attempts, last_error from messages where owner_id = $1 and source = 'automation' order by id desc limit 1", [ids["Kevin Kinsella"]]);
  assert.equal(k2[0].status, "queued"); assert.match(k2[0].last_error, /Retrying/);
  for (let i = 0; i < 6; i++) { await query("update messages set next_attempt_at = now() where status = 'queued'"); await processOutbox(); }
  const failed = await one<any>("select status, attempts from messages where id = $1", [k2[0].id]);
  assert.equal(failed.status, "failed"); assert.equal(failed.attempts, 5);
  await runEnrollments();
  assert.match((await one<any>("select held_reason from automation_enrollments where automation_id = $1", [a2])).held_reason, /Email failed/);
  process.env.EMAIL_LOCAL_FAILURE_RATE = "0";
  await retryMessage(k2[0].id);
  await runEnrollments(); await runEnrollments();
  const k3 = await query<any>("select status from messages where owner_id = $1 and source = 'automation' and send_day = '2026-12-01'", [ids["Kevin Kinsella"]]);
  assert.deepEqual(k3.map((x) => x.status).sort(), ["cancelled", "sent"]);
  log("flaky provider: 5 attempts then visible failure; staff retry sends exactly one email for the step");

  // Crash recovery: a message stuck in 'sending'
  await query("update messages set status = 'sending', claimed_at = now() - interval '5 minutes' where id = (select max(id) from messages where status = 'sent')");
  await processOutbox();
  assert.equal(await count("messages where status = 'sending'"), 0);
  log("stuck 'sending' after a crash is retried with the same idempotency key");

  // Rule 15
  await setClock({ appNow: irishLocalToInstant(2026, 12, 4, 9, 0).toISOString(), frozen: true });
  await checkMissedInstalments();
  assert.equal((await one<any>("select status from commitments where owner_id = $1", [fiona])).status, "broken");
  log("instalment unpaid 3 days after 1 Dec -> commitment broken");

  console.log("\nAll integration checks passed. App clock at", (await now()).toISOString());
  process.exit(0);
}
main().catch((e) => { console.error("FAILED:", e); process.exit(1); });
