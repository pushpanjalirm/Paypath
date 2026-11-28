// Commitment rules 11 to 15.

import { addDaysIso, daysBetweenIso } from "./time";

export const MAX_INSTALMENTS = 12;
export const FIRST_INSTALMENT_WITHIN_DAYS = 30;
export const MISSED_AFTER_DAYS = 3;

export type CommitmentReceivable = {
  id: number;
  clientId: number;
  outstandingCents: number;
  disputed: boolean;
  coveredByActiveCommitment: boolean;
};

export type NewCommitment = {
  clientId: number;
  receivableIds: number[];
  instalments: { dueDate: string; amountCents: number }[];
};

export function validateCommitment(input: {
  commitment: NewCommitment;
  ownerReceivables: CommitmentReceivable[]; // receivables on the owner's current units
  hasActiveCommitmentForClient: boolean;
  today: string;
}): string[] {
  const { commitment, ownerReceivables, today } = input;
  const errors: string[] = [];

  if (input.hasActiveCommitmentForClient) {
    errors.push("This owner already has an active commitment with this client (one per client)");
  }
  if (!commitment.receivableIds.length) errors.push("Choose at least one receivable to cover");

  const chosen = commitment.receivableIds.map((id) => ownerReceivables.find((r) => r.id === id));
  if (chosen.some((r) => !r)) errors.push("A chosen receivable isn't on this owner's units");
  const valid = chosen.filter((r): r is CommitmentReceivable => !!r);
  if (valid.some((r) => r.clientId !== commitment.clientId)) {
    errors.push("All receivables in a commitment must be for the same client");
  }
  if (valid.some((r) => r.outstandingCents <= 0)) errors.push("A chosen receivable has nothing outstanding");
  if (valid.some((r) => r.coveredByActiveCommitment)) errors.push("A chosen receivable is already covered by an active commitment");

  const n = commitment.instalments.length;
  if (n < 1) errors.push("Add at least one payment");
  if (n > MAX_INSTALMENTS) errors.push(`A plan can have at most ${MAX_INSTALMENTS} instalments`);
  if (commitment.instalments.some((i) => !Number.isInteger(i.amountCents) || i.amountCents <= 0)) {
    errors.push("Every payment must be more than €0");
  }
  commitment.instalments.forEach((inst, i) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inst.dueDate)) errors.push(`Payment ${i + 1} has no valid date`);
    else if (inst.dueDate <= today) errors.push(`Payment ${i + 1} must be in the future`);
    if (i > 0 && inst.dueDate <= commitment.instalments[i - 1].dueDate) {
      errors.push(`Payment ${i + 1} must be after payment ${i}`);
    }
  });
  const first = commitment.instalments[0];
  if (first && /^\d{4}-\d{2}-\d{2}$/.test(first.dueDate) && daysBetweenIso(today, first.dueDate) > FIRST_INSTALMENT_WITHIN_DAYS) {
    errors.push(`The first payment must be within ${FIRST_INSTALMENT_WITHIN_DAYS} days of today`);
  }

  const total = commitment.instalments.reduce((s, i) => s + (i.amountCents > 0 ? i.amountCents : 0), 0);
  const outstanding = valid.reduce((s, r) => s + Math.max(0, r.outstandingCents), 0);
  if (total > outstanding) errors.push("The commitment totals more than what's outstanding on the chosen receivables");

  return [...new Set(errors)];
}

/** Rule 15: unpaid 3 days after its date means missed. */
export function isInstalmentMissed(inst: { dueDate: string; paid: boolean }, today: string): boolean {
  return !inst.paid && today >= addDaysIso(inst.dueDate, MISSED_AFTER_DAYS);
}

/** Splits a total into n instalments, the remainder going on the last one. */
export function splitEvenly(totalCents: number, n: number): number[] {
  const base = Math.floor(totalCents / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? totalCents - base * (n - 1) : base));
}
