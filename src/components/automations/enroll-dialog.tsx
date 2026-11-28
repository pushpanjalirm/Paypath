"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { StatusBadges, statusKeys } from "@/components/owners/status-badges";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { decimalToCents } from "@/domain/parse";
import { api } from "@/lib/api";
import { formatCents } from "@/lib/format";
import type { Serialized } from "@/lib/serialized";
import type { OwnerListRow } from "@/server/owners";

type Row = Serialized<OwnerListRow>;

export function EnrollDialog({
  open, onOpenChange, automationId, clientName, enrolledIds, onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  automationId: number;
  clientName: string | null;
  enrolledIds: number[];
  onDone: () => Promise<void>;
}) {
  const [owners, setOwners] = useState<Row[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!open) return;
    setSelected([]);
    void api<{ owners: Row[] }>("/api/owners").then((d) => setOwners(d.owners));
  }, [open]);

  const candidates = useMemo(
    () => owners
      .filter((o) => clientName && o.clients.includes(clientName) && !enrolledIds.includes(o.id))
      .filter((o) => !search || o.full_name.toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => decimalToCents(b.balance) - decimalToCents(a.balance)),
    [owners, clientName, enrolledIds, search],
  );

  async function enroll() {
    try {
      const r = await api<{ added: number[]; skipped: { reason: string }[] }>(`/api/automations/${automationId}/enroll`, { body: { ownerIds: selected } });
      toast.success(`Added ${r.added.length} owner${r.added.length === 1 ? "" : "s"}`);
      onOpenChange(false);
      await onDone();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add owners</DialogTitle>
          <DialogDescription>
            Owners with units at {clientName ?? "this client"}. Each moves through on their own. Anyone the rules protect (do not contact, nothing owed, disputed, outside hours…) is held back, and their page says why.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Button variant="outline" size="sm" onClick={() => setSelected(candidates.filter((o) => decimalToCents(o.balance) > 0 && !o.do_not_contact).map((o) => o.id))}>Select all who owe</Button>
        </div>
        <ul className="flex flex-col divide-y rounded-lg border">
          {candidates.map((o) => (
            <li key={o.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <Checkbox checked={selected.includes(o.id)} onCheckedChange={(v) => setSelected(v ? [...selected, o.id] : selected.filter((id) => id !== o.id))} />
              <span className="flex-1">{o.full_name}</span>
              <StatusBadges keys={statusKeys(o)} pausedReason={o.paused_reason} />
              <span className="w-24 text-right tabular-nums">{formatCents(decimalToCents(o.balance))}</span>
            </li>
          ))}
          {!candidates.length && <li className="p-3 text-sm text-muted-foreground">No owners left to add.</li>}
        </ul>
        <DialogFooter>
          <Button onClick={() => void enroll()} disabled={!selected.length}>Add {selected.length} owner{selected.length === 1 ? "" : "s"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
