"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MAX_INSTALMENTS, splitEvenly, validateCommitment } from "@/domain/commitments";
import { parseMoney } from "@/domain/parse";
import { addDaysIso } from "@/domain/time";
import { api } from "@/lib/api";
import { formatCents, formatDate } from "@/lib/format";

import type { Detail } from "./owner-view";

type Row = { dueDate: string; amount: string };

function addMonthsIso(iso: string, months: number) {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(d, last));
  return date.toISOString().slice(0, 10);
}

const euros = (cents: number) => (cents / 100).toFixed(2);

export function CommitmentDialog({ open, onOpenChange, detail, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; detail: Detail; onSaved: () => Promise<void> }) {
  const [clientId, setClientId] = useState<number | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [count, setCount] = useState(1);
  const [frequency, setFrequency] = useState<"monthly" | "fortnightly" | "weekly">("monthly");
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState("");
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const eligible = useMemo(
    () => detail.receivables.filter((r) => r.client_id === clientId && !r.unit_archived && r.outstandingCents > 0 && !r.active_commitment_id),
    [detail.receivables, clientId],
  );
  const selectedTotal = eligible.filter((r) => selected.includes(r.id)).reduce((s, r) => s + r.outstandingCents, 0);
  const hasActive = detail.commitments.some((c) => c.client_id === clientId && c.status === "active");

  useEffect(() => {
    if (!open) return;
    const first = detail.balances.find((b) => b.balanceCents > 0) ?? detail.balances[0];
    setClientId(first?.clientId ?? null);
    setServerErrors([]);
    setNote("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Pre-select everything chaseable when the client changes. Keyed on the ids
  // (not the array) so the page's 5-second refresh doesn't reset choices.
  const eligibleKey = eligible.map((r) => `${r.id}:${r.disputed}`).join();
  useEffect(() => {
    setSelected(eligible.filter((r) => !r.disputed).map((r) => r.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligibleKey, open]);

  // Rebuild the schedule when the shape changes: evenly split, first payment a week out.
  useEffect(() => {
    const first = addDaysIso(detail.today, 7);
    const amounts = splitEvenly(selectedTotal, Math.max(1, count));
    setRows(amounts.map((a, i) => ({
      dueDate: frequency === "monthly" ? addMonthsIso(first, i) : addDaysIso(first, i * (frequency === "weekly" ? 7 : 14)),
      amount: euros(a),
    })));
  }, [selectedTotal, count, frequency, detail.today]);

  const instalments = rows.map((r) => {
    const parsed = parseMoney(r.amount);
    return { dueDate: r.dueDate, amountCents: parsed.ok ? parsed.value : NaN };
  });
  const errors = clientId == null ? ["Choose a client"] : validateCommitment({
    commitment: { clientId, receivableIds: selected, instalments },
    hasActiveCommitmentForClient: hasActive,
    today: detail.today,
    ownerReceivables: detail.receivables.filter((r) => !r.unit_archived).map((r) => ({
      id: r.id, clientId: r.client_id, outstandingCents: r.outstandingCents, disputed: r.disputed, coveredByActiveCommitment: r.active_commitment_id != null,
    })),
  });
  const total = instalments.reduce((s, i) => s + (Number.isFinite(i.amountCents) ? i.amountCents : 0), 0);

  async function save() {
    setSaving(true);
    setServerErrors([]);
    try {
      const result = await api<{ confirmation?: { sent: boolean; reason?: string } }>(`/api/owners/${detail.owner.id}/commitments`, {
        body: { clientId, receivableIds: selected, instalments, note: note || undefined },
      });
      toast.success("Commitment recorded");
      if (result.confirmation?.sent) toast.success("Confirmation email sent");
      else if (result.confirmation) toast.warning(result.confirmation.reason ?? "Confirmation not sent");
      onOpenChange(false);
      await onSaved();
    } catch (e) {
      setServerErrors((e as Error & { errors?: string[] }).errors ?? [(e as Error).message]);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Record a commitment</DialogTitle>
          <DialogDescription>
            A promise to pay on one date, or a plan of up to {MAX_INSTALMENTS} instalments. It covers receivables for one client. While it&apos;s active, automations don&apos;t chase them.
            {detail.owner.do_not_contact ? " This owner is do not contact, so no confirmation email will be sent." : " The owner gets a confirmation email."}
          </DialogDescription>
        </DialogHeader>

        {detail.balances.length > 1 && (
          <div className="grid gap-1">
            <Label>Client</Label>
            <NativeSelect value={clientId ?? ""} onChange={(e) => setClientId(Number(e.target.value))}>
              {detail.balances.map((b) => <option key={b.clientId} value={b.clientId}>{b.client} ({formatCents(b.balanceCents)})</option>)}
            </NativeSelect>
          </div>
        )}

        <div className="grid gap-1">
          <Label>Receivables it covers</Label>
          {eligible.length === 0 && <p className="text-sm text-muted-foreground">Nothing outstanding that isn&apos;t already covered.</p>}
          {eligible.map((r) => (
            <label key={r.id} className="flex items-center gap-2 text-sm">
              <Checkbox checked={selected.includes(r.id)} onCheckedChange={(v) => setSelected(v ? [...selected, r.id] : selected.filter((id) => id !== r.id))} />
              {r.unit_ref} · {r.demand_type} ({r.demand_ref}) · {formatCents(r.outstandingCents)} outstanding{r.disputed && " · disputed"}
            </label>
          ))}
          <p className="text-xs text-muted-foreground">Selected: {formatCents(selectedTotal)}</p>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="grid gap-1">
            <Label>Payments</Label>
            <NativeSelect className="w-40" value={count} onChange={(e) => setCount(Number(e.target.value))}>
              <option value={1}>One payment</option>
              {Array.from({ length: MAX_INSTALMENTS - 1 }, (_, i) => i + 2).map((n) => <option key={n} value={n}>{n} instalments</option>)}
            </NativeSelect>
          </div>
          {count > 1 && (
            <div className="grid gap-1">
              <Label>Every</Label>
              <NativeSelect className="w-36" value={frequency} onChange={(e) => setFrequency(e.target.value as typeof frequency)}>
                <option value="weekly">week</option>
                <option value="fortnightly">two weeks</option>
                <option value="monthly">month</option>
              </NativeSelect>
            </div>
          )}
        </div>

        <div className="grid gap-2">
          {rows.map((r, i) => (
            <div key={i} className="flex items-center gap-2 text-sm">
              <span className="w-6 text-muted-foreground">#{i + 1}</span>
              <Input type="date" className="w-44" value={r.dueDate} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, dueDate: e.target.value } : x)))} />
              <span className="text-muted-foreground">€</span>
              <Input className="w-32" inputMode="decimal" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
              <span className="text-xs text-muted-foreground">{r.dueDate && formatDate(r.dueDate)}</span>
            </div>
          ))}
          <p className="text-sm">Total {formatCents(total)} of {formatCents(selectedTotal)} outstanding</p>
        </div>

        <div className="grid gap-1">
          <Label htmlFor="commitment-note">Note (optional)</Label>
          <Input id="commitment-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Agreed by phone" />
        </div>

        {[...new Set([...errors, ...serverErrors])].length > 0 && (
          <ul className="list-disc pl-5 text-sm text-destructive">{[...new Set([...errors, ...serverErrors])].map((e) => <li key={e}>{e}</li>)}</ul>
        )}

        <DialogFooter>
          <Button onClick={() => void save()} disabled={saving || errors.length > 0}>{saving ? "Saving…" : "Record commitment"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
