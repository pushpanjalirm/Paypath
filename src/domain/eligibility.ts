// Who an automation may email, and when (rules 8, 9, 10 and 14). Pure: the
// worker loads the owner's state and asks this module what to do.

import { isWithinContactHours, nextContactWindow, nextDayWindow } from "./time";

export type ReceivableState = {
  id: number;
  clientId: number;
  outstandingCents: number;
  dueDate: string; // YYYY-MM-DD
  disputed: boolean;
  coveredByActiveCommitment: boolean;
  unitArchived: boolean;
};

export type OwnerState = {
  doNotContact: boolean;
  deceased: boolean;
  soldNote: string | null;
  automationPaused: boolean;
  pausedReason: string | null;
  email: string | null;
  receivables: ReceivableState[];
};

export const isLive = (r: ReceivableState) => !r.unitArchived;

/** An owner's balance: everything unpaid on their (non-archived) units. */
export function ownerBalanceCents(state: OwnerState): number {
  return state.receivables.filter(isLive).reduce((sum, r) => sum + r.outstandingCents, 0);
}

export function clientBalanceCents(state: OwnerState, clientId: number): number {
  return state.receivables
    .filter((r) => isLive(r) && r.clientId === clientId)
    .reduce((sum, r) => sum + r.outstandingCents, 0);
}

/**
 * Receivables an automation may chase for a client today. Credit notes (and
 * overpayments) still count against what's owed, so they're always included.
 */
export function chaseableReceivables(state: OwnerState, clientId: number, today: string) {
  return state.receivables.filter(
    (r) =>
      isLive(r) &&
      r.clientId === clientId &&
      !r.disputed &&
      !r.coveredByActiveCommitment &&
      (r.outstandingCents < 0 || (r.outstandingCents > 0 && r.dueDate <= today)),
  );
}

export type SendDecision =
  | { action: "send"; amountCents: number; receivableIds: number[] }
  | { action: "hold"; reason: string } // re-checked later; staff may need to act
  | { action: "wait"; reason: string; until: Date } // a time rule; resumes by itself
  | { action: "exit"; reason: string }; // nothing left to chase

export function decideAutomatedSend(input: {
  state: OwnerState;
  clientId: number;
  now: Date;
  today: string; // Irish date of `now`
  alreadyEmailedToday: boolean;
}): SendDecision {
  const { state, clientId, now, today } = input;
  if (state.doNotContact) return { action: "hold", reason: "Do not contact" };
  if (state.deceased) return { action: "hold", reason: "Owner is deceased: staff to correspond with the estate" };
  if (state.soldNote) return { action: "hold", reason: `Note says the owner sold the unit: "${state.soldNote}"` };
  if (state.automationPaused) {
    return {
      action: "hold",
      reason: state.pausedReason === "replied" ? "Owner replied: paused until staff resume" : "Automation paused by staff",
    };
  }
  if (!state.email) return { action: "hold", reason: "No usable email address" };
  if (ownerBalanceCents(state) <= 0) return { action: "exit", reason: "Balance is zero or in credit" };
  if (clientBalanceCents(state, clientId) <= 0) return { action: "exit", reason: "Nothing owed to this client" };

  const chaseable = chaseableReceivables(state, clientId, today);
  const amount = chaseable.reduce((s, r) => s + r.outstandingCents, 0);
  if (amount <= 0) {
    return {
      action: "hold",
      reason: "Nothing to chase right now: what's owed is disputed, not due yet, or covered by a commitment",
    };
  }
  if (!isWithinContactHours(now)) {
    return { action: "wait", reason: "Outside contact hours (Mon–Sat 08:00–20:00 Irish time)", until: nextContactWindow(now) };
  }
  if (input.alreadyEmailedToday) {
    return { action: "wait", reason: "Already sent one automated email today", until: nextDayWindow(now) };
  }
  return { action: "send", amountCents: amount, receivableIds: chaseable.map((r) => r.id) };
}
