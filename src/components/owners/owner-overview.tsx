"use client";

import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api";
import { formatCents, formatDate, formatDateTime } from "@/lib/format";

import type { Detail } from "./owner-view";

export function OwnerOverview({ detail, reload }: { detail: Detail; reload: () => Promise<void> }) {
  async function toggleDispute(id: number, disputed: boolean) {
    const reason = disputed ? window.prompt("What is the owner disputing?") : null;
    if (disputed && reason === null) return;
    try {
      await api(`/api/receivables/${id}`, { method: "PATCH", body: { disputed, reason } });
      toast.success(disputed ? "Marked disputed: automations won't chase it" : "Dispute cleared");
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  async function markPaid(id: number, paid: boolean) {
    try {
      await api(`/api/instalments/${id}`, { method: "PATCH", body: { paid } });
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  async function cancel(id: number) {
    if (!window.confirm("Cancel this commitment? Its receivables can be chased again.")) return;
    await api(`/api/commitments/${id}/cancel`, { body: {} }).catch((e) => toast.error(e.message));
    await reload();
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {detail.balances.map((b) => (
          <Card key={b.clientId} size="sm">
            <CardHeader>
              <CardDescription>{b.client}</CardDescription>
              <CardTitle className="text-xl tabular-nums">{formatCents(b.balanceCents)}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              {formatCents(b.chaseableCents)} can be chased today (excludes disputed, not yet due and committed amounts)
            </CardContent>
          </Card>
        ))}
        {!detail.balances.length && <p className="text-sm text-muted-foreground">No receivables on current units.</p>}
      </div>

      {detail.balances.map((b) => {
        const rows = detail.receivables.filter((r) => r.client_id === b.clientId);
        return (
          <Card key={b.clientId}>
            <CardHeader><CardTitle>{b.client}</CardTitle></CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Unit</TableHead><TableHead>Demand</TableHead><TableHead>Period</TableHead><TableHead>Due</TableHead>
                    <TableHead className="text-right">Amount</TableHead><TableHead className="text-right">Paid</TableHead><TableHead className="text-right">Outstanding</TableHead>
                    <TableHead>Overdue</TableHead><TableHead>Status</TableHead><TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.id} className={r.unit_archived ? "opacity-50" : ""}>
                      <TableCell className="text-xs">{r.unit_ref}<div className="text-muted-foreground">{r.development_name}</div></TableCell>
                      <TableCell className="text-xs">{r.demand_type}<div className="text-muted-foreground">{r.demand_ref}</div>{r.notes && <div className="max-w-56 whitespace-normal text-muted-foreground italic">&ldquo;{r.notes}&rdquo;</div>}</TableCell>
                      <TableCell>{r.period ?? "—"}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatDate(r.due_date)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCents(r.amountCents)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCents(r.paidCents)}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">{formatCents(r.outstandingCents)}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs">
                        {r.outstandingCents <= 0 ? "—" : r.notYetDue ? <Badge variant="outline">Not due yet</Badge> : r.daysOverdue > 0 ? <span className={r.daysOverdue > 30 ? "text-destructive" : ""}>{r.daysOverdue} days</span> : "Due today"}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {r.unit_archived && <Badge variant="outline">Unit archived</Badge>}
                          {r.disputed && <Badge variant="destructive" title={r.dispute_reason ?? ""}>Disputed</Badge>}
                          {r.active_commitment_id && <Badge>In commitment</Badge>}
                          {r.outstandingCents < 0 && <Badge variant="secondary">Credit</Badge>}
                        </div>
                      </TableCell>
                      <TableCell>
                        {r.disputed
                          ? <Button size="xs" variant="outline" onClick={() => void toggleDispute(r.id, false)}>Clear dispute</Button>
                          : r.outstandingCents > 0 && <Button size="xs" variant="ghost" onClick={() => void toggleDispute(r.id, true)}>Mark disputed</Button>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        );
      })}

      {detail.commitments.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Commitments</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-4">
            {detail.commitments.map((c) => (
              <div key={c.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={c.status === "active" ? "default" : c.status === "broken" ? "destructive" : "secondary"}>{c.status}</Badge>
                  <span className="font-medium">{formatCents(c.totalCents)}</span>
                  <span className="text-sm text-muted-foreground">to {c.client} · covers {c.receivables.map((r) => r.demand_ref).join(", ")} · recorded {formatDateTime(c.at)}</span>
                  {c.status === "active" && <Button size="xs" variant="ghost" className="ml-auto" onClick={() => void cancel(c.id)}>Cancel</Button>}
                </div>
                <Table className="mt-2">
                  <TableBody>
                    {c.instalments.map((i) => (
                      <TableRow key={i.id}>
                        <TableCell className="w-10">#{i.seq}</TableCell>
                        <TableCell>{formatDate(i.due_date)}</TableCell>
                        <TableCell className="tabular-nums">{formatCents(i.amountCents)}</TableCell>
                        <TableCell>
                          {i.paid_at ? <Badge variant="secondary">Paid</Badge> : i.missed_at ? <Badge variant="destructive">Missed</Badge> : i.due_date < detail.today ? <Badge variant="outline">Overdue (missed after 3 days)</Badge> : <Badge variant="outline">Upcoming</Badge>}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button size="xs" variant="outline" onClick={() => void markPaid(i.id, !i.paid_at)}>{i.paid_at ? "Mark unpaid" : "Mark paid"}</Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
