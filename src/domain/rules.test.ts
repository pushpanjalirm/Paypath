// Messaging, automation, commitment and time rules (5, 8-15).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isInstalmentMissed, splitEvenly, validateCommitment, type CommitmentReceivable } from "./commitments";
import { chaseableReceivables, decideAutomatedSend, type OwnerState, type ReceivableState } from "./eligibility";
import { replyAddress, replyTokens, stripQuotedReply } from "./replies";
import { renderTemplate, unfilledPlaceholders } from "./templates";
import { appTime, irishDate, isWithinContactHours, nextContactWindow, nextDayWindow } from "./time";

const at = (iso: string) => new Date(iso);

describe("contact hours (rule 9): Mon-Sat 08:00-20:00 Irish time", () => {
  it("in winter (GMT)", () => {
    assert.equal(isWithinContactHours(at("2026-11-27T08:00:00Z")), true); // Fri 08:00
    assert.equal(isWithinContactHours(at("2026-11-27T07:59:00Z")), false);
    assert.equal(isWithinContactHours(at("2026-11-27T19:59:00Z")), true);
    assert.equal(isWithinContactHours(at("2026-11-27T20:00:00Z")), false);
    assert.equal(isWithinContactHours(at("2026-11-28T12:00:00Z")), true); // Saturday
    assert.equal(isWithinContactHours(at("2026-11-29T12:00:00Z")), false); // Sunday
  });
  it("in summer (IST = UTC+1)", () => {
    assert.equal(isWithinContactHours(at("2026-07-03T07:30:00Z")), true); // 08:30 Irish
    assert.equal(isWithinContactHours(at("2026-07-03T19:30:00Z")), false); // 20:30 Irish
  });
  it("finds the next window", () => {
    assert.equal(nextContactWindow(at("2026-11-28T20:05:00Z")).toISOString(), "2026-11-30T08:00:00.000Z"); // Sat night -> Mon
    assert.equal(nextContactWindow(at("2026-11-27T06:00:00Z")).toISOString(), "2026-11-27T08:00:00.000Z");
    assert.equal(nextContactWindow(at("2026-07-03T05:00:00Z")).toISOString(), "2026-07-03T07:00:00.000Z"); // 08:00 IST
    const inside = at("2026-11-27T10:00:00Z");
    assert.equal(nextContactWindow(inside), inside);
  });
  it("uses the Irish calendar day for one-email-per-day", () => {
    assert.equal(irishDate(at("2026-07-03T23:30:00Z")), "2026-07-04"); // 00:30 IST
    assert.equal(nextDayWindow(at("2026-11-27T10:00:00Z")).toISOString(), "2026-11-28T08:00:00.000Z");
    assert.equal(nextDayWindow(at("2026-11-28T10:00:00Z")).toISOString(), "2026-11-30T08:00:00.000Z"); // skips Sunday
  });
});

describe("app clock", () => {
  const base = { anchorReal: 1_000_000, anchorApp: Date.parse("2026-11-27T19:55:00Z"), dayMinutes: 1440, frozen: false };
  it("runs at real speed from a fixed start", () => {
    assert.equal(appTime(base, 1_000_000 + 60_000).toISOString(), "2026-11-27T19:56:00.000Z");
  });
  it("can be frozen", () => {
    assert.equal(appTime({ ...base, frozen: true }, 9_999_999).toISOString(), "2026-11-27T19:55:00.000Z");
  });
  it("can make a day last 5 minutes", () => {
    assert.equal(appTime({ ...base, dayMinutes: 5 }, 1_000_000 + 5 * 60_000).toISOString(), "2026-11-28T19:55:00.000Z");
  });
});

// ---------------------------------------------------------------- rule 8 ---

const today = "2026-11-27";
const friday10am = at("2026-11-27T10:00:00Z");
const rec = (o: Partial<ReceivableState> = {}): ReceivableState => ({
  id: 1, clientId: 1, outstandingCents: 100_000, dueDate: "2026-10-01", disputed: false,
  coveredByActiveCommitment: false, unitArchived: false, ...o,
});
const owner = (o: Partial<OwnerState> = {}): OwnerState => ({
  doNotContact: false, deceased: false, soldNote: null, automationPaused: false, pausedReason: null,
  email: "a@example.com", receivables: [rec()], ...o,
});
const decide = (state: OwnerState, extra: { now?: Date; alreadyEmailedToday?: boolean } = {}) =>
  decideAutomatedSend({ state, clientId: 1, now: extra.now ?? friday10am, today, alreadyEmailedToday: extra.alreadyEmailedToday ?? false });

describe("who automations may email (rules 5, 8, 9, 10, 14)", () => {
  it("sends to an owner with an overdue balance inside hours", () => {
    const d = decide(owner());
    assert.equal(d.action, "send");
    assert.equal((d as { amountCents: number }).amountCents, 100_000);
  });
  it("never emails do not contact", () => {
    assert.deepEqual(decide(owner({ doNotContact: true })), { action: "hold", reason: "Do not contact" });
  });
  it("stops at zero or credit balance", () => {
    assert.equal(decide(owner({ receivables: [rec({ outstandingCents: 0 })] })).action, "exit");
    assert.equal(decide(owner({ receivables: [rec({ outstandingCents: 10_000 }), rec({ id: 2, outstandingCents: -12_000 })] })).action, "exit");
  });
  it("doesn't chase disputed receivables", () => {
    const d = decide(owner({ receivables: [rec({ disputed: true }), rec({ id: 2, outstandingCents: 5_000 })] }));
    assert.deepEqual((d as { receivableIds: number[] }).receivableIds, [2]);
    assert.equal(decide(owner({ receivables: [rec({ disputed: true })] })).action, "hold");
  });
  it("doesn't chase what isn't due yet", () => {
    assert.equal(decide(owner({ receivables: [rec({ dueDate: "2026-11-30" })] })).action, "hold");
    assert.equal(chaseableReceivables(owner({ receivables: [rec({ dueDate: today })] }), 1, today).length, 1);
  });
  it("doesn't chase receivables covered by an active commitment, but still chases others (rule 14)", () => {
    const d = decide(owner({ receivables: [rec({ coveredByActiveCommitment: true }), rec({ id: 2, outstandingCents: 30_000 })] }));
    assert.deepEqual((d as { receivableIds: number[] }).receivableIds, [2]);
  });
  it("credit notes reduce what's chased", () => {
    const d = decide(owner({ receivables: [rec(), rec({ id: 2, outstandingCents: -12_000, dueDate: "2026-12-31" })] }));
    assert.equal((d as { amountCents: number }).amountCents, 88_000);
  });
  it("only counts the automation's own client (money owed to one client can't pay another's)", () => {
    const d = decide(owner({ receivables: [rec(), rec({ id: 2, clientId: 2, outstandingCents: -500_000 })] }));
    assert.equal(d.action, "exit", "owner's total is in credit, so rule 8 still stops it");
    const d2 = decide(owner({ receivables: [rec(), rec({ id: 2, clientId: 2, outstandingCents: 500_000 })] }));
    assert.equal((d2 as { amountCents: number }).amountCents, 100_000);
  });
  it("waits for contact hours", () => {
    const d = decide(owner(), { now: at("2026-11-28T20:30:00Z") });
    assert.equal(d.action, "wait");
    assert.equal((d as { until: Date }).until.toISOString(), "2026-11-30T08:00:00.000Z");
  });
  it("waits a day after an automated email today", () => {
    const d = decide(owner(), { alreadyEmailedToday: true });
    assert.equal(d.action, "wait");
    assert.equal((d as { until: Date }).until.toISOString(), "2026-11-28T08:00:00.000Z");
  });
  it("holds an owner who replied until staff resume (rule 10)", () => {
    assert.match((decide(owner({ automationPaused: true, pausedReason: "replied" })) as { reason: string }).reason, /replied/);
  });
  it("holds owners the export says died or sold, and owners with no email", () => {
    assert.equal(decide(owner({ deceased: true })).action, "hold");
    assert.equal(decide(owner({ soldNote: "Owner sold unit" })).action, "hold");
    assert.equal(decide(owner({ email: null })).action, "hold");
  });
  it("ignores archived units", () => {
    assert.equal(decide(owner({ receivables: [rec({ unitArchived: true })] })).action, "exit");
  });
});

// ------------------------------------------------------------ rules 11-15 ---

const owed = (o: Partial<CommitmentReceivable> = {}): CommitmentReceivable => ({
  id: 1, clientId: 1, outstandingCents: 120_000, disputed: false, coveredByActiveCommitment: false, ...o,
});
const check = (instalments: { dueDate: string; amountCents: number }[], o: { receivableIds?: number[]; receivables?: CommitmentReceivable[]; hasActive?: boolean } = {}) =>
  validateCommitment({
    commitment: { clientId: 1, receivableIds: o.receivableIds ?? [1], instalments },
    ownerReceivables: o.receivables ?? [owed()],
    hasActiveCommitmentForClient: o.hasActive ?? false,
    today,
  });

describe("commitments", () => {
  it("accepts a valid single payment and a valid plan", () => {
    assert.deepEqual(check([{ dueDate: "2026-12-05", amountCents: 120_000 }]), []);
    const plan = splitEvenly(120_000, 3).map((a, i) => ({ dueDate: ["2026-12-05", "2027-01-05", "2027-02-05"][i], amountCents: a }));
    assert.deepEqual(check(plan), []);
  });
  it("allows at most 12 instalments (rule 11)", () => {
    const many = Array.from({ length: 13 }, (_, i) => ({ dueDate: `2027-${String(i % 12 + 1).padStart(2, "0")}-${i < 12 ? "01" : "15"}`, amountCents: 100 }));
    assert.ok(check(many).some((e) => /at most 12/.test(e)));
  });
  it("can't total more than what's outstanding (rule 11)", () => {
    assert.ok(check([{ dueDate: "2026-12-05", amountCents: 120_001 }]).some((e) => /more than what's outstanding/.test(e)));
  });
  it("covers one client only (rule 11)", () => {
    const errors = check([{ dueDate: "2026-12-05", amountCents: 1000 }], { receivableIds: [1, 2], receivables: [owed(), owed({ id: 2, clientId: 2 })] });
    assert.ok(errors.some((e) => /same client/.test(e)));
  });
  it("needs future dates, in order, the first within 30 days (rule 12)", () => {
    assert.ok(check([{ dueDate: today, amountCents: 1000 }]).some((e) => /future/.test(e)));
    assert.ok(check([{ dueDate: "2026-12-10", amountCents: 1000 }, { dueDate: "2026-12-05", amountCents: 1000 }]).some((e) => /after payment 1/.test(e)));
    assert.deepEqual(check([{ dueDate: "2026-12-27", amountCents: 1000 }]), []); // exactly 30 days
    assert.ok(check([{ dueDate: "2026-12-28", amountCents: 1000 }]).some((e) => /within 30 days/.test(e)));
  });
  it("allows one active commitment per client (rule 13)", () => {
    assert.ok(check([{ dueDate: "2026-12-05", amountCents: 1000 }], { hasActive: true }).some((e) => /already has an active/.test(e)));
  });
  it("marks an instalment missed 3 days after its date (rule 15)", () => {
    assert.equal(isInstalmentMissed({ dueDate: "2026-11-24", paid: false }, "2026-11-26"), false);
    assert.equal(isInstalmentMissed({ dueDate: "2026-11-24", paid: false }, "2026-11-27"), true);
    assert.equal(isInstalmentMissed({ dueDate: "2026-11-01", paid: true }, "2026-11-27"), false);
  });
  it("splits a total without losing a cent", () => {
    assert.deepEqual(splitEvenly(100_000, 3), [33_333, 33_333, 33_334]);
  });
});

describe("replies and templates", () => {
  it("finds the reply token in the address the owner replied to (rule 7)", () => {
    assert.deepEqual(replyTokens([replyAddress("abc123", "x.resend.app"), "Someone <REPLY+DEF456@x.resend.app>"]), ["abc123", "def456"]);
    assert.deepEqual(replyTokens(["me@example.com"]), []);
  });
  it("shows the new part of a reply without the quoted email", () => {
    const text = "I can pay €500 on Friday.\n\nOn Fri, 27 Nov 2026 at 10:00, Levyline <onboarding@resend.dev> wrote:\n> Dear Liam,";
    assert.equal(stripQuotedReply(text), "I can pay €500 on Friday.");
  });
  it("fills placeholders and reports any left over", () => {
    const out = renderTemplate("Dear {{owner_first_name}}, {{balance}} {{ nope }}", { owner_first_name: "Liam", balance: "€1.00" });
    assert.equal(out, "Dear Liam, €1.00 {{ nope }}");
    assert.deepEqual(unfilledPlaceholders(out), ["nope"]);
  });
});
