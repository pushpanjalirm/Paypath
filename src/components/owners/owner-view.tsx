"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { BanIcon, HandCoinsIcon, PauseIcon, PencilIcon, PlayIcon } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { formatCents, formatDateTime, formatPhone } from "@/lib/format";
import type { Serialized } from "@/lib/serialized";
import type { OwnerDetail } from "@/server/owner-detail";

import { CommitmentDialog } from "./commitment-dialog";
import { OwnerAutomations } from "./owner-automations";
import { OwnerConversation } from "./owner-conversation";
import { OwnerOverview } from "./owner-overview";
import { StatusBadges, type StatusKey } from "./status-badges";

export type Detail = Serialized<OwnerDetail>;

export function OwnerView({ ownerId }: { ownerId: number }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState("overview");
  const [commitmentOpen, setCommitmentOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [dncOpen, setDncOpen] = useState(false);

  const reload = useCallback(async () => {
    try {
      setDetail(await api<Detail>(`/api/owners/${ownerId}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [ownerId]);

  // Replies show up within seconds (rule 7 asks for a minute).
  useEffect(() => {
    void reload();
    const t = setInterval(() => void reload(), 5000);
    return () => clearInterval(t);
  }, [reload]);

  async function patch(body: Record<string, unknown>, success: string) {
    try {
      await api(`/api/owners/${ownerId}`, { method: "PATCH", body });
      toast.success(success);
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  if (error) return <><PageHeader title="Owner" /><p className="p-6 text-destructive">{error}</p></>;
  if (!detail) return <><PageHeader title="Owner" /><p className="p-6 text-muted-foreground">Loading…</p></>;

  const { owner } = detail;
  const activeEnrollments = detail.enrollments.filter((e) => e.status === "active");
  const latestByClient = new Map<number, (typeof detail.commitments)[number]>();
  for (const c of detail.commitments) if (!latestByClient.has(c.client_id)) latestByClient.set(c.client_id, c);
  const broken = [...latestByClient.values()].filter((c) => c.status === "broken");
  const keys: StatusKey[] = [];
  if (owner.do_not_contact) keys.push("dnc");
  if (owner.deceased) keys.push("deceased");
  if (owner.sold_note) keys.push("sold");
  if (detail.receivables.some((r) => r.disputed && r.outstandingCents > 0)) keys.push("disputed");
  if (broken.length) keys.push("commitment_broken");
  if (detail.commitments.some((c) => c.status === "active")) keys.push("commitment_active");
  if (owner.automation_paused) keys.push("paused");
  if (activeEnrollments.length) keys.push("in_automation");
  if (!owner.email) keys.push("no_email");
  const unread = detail.messages.filter((m) => m.direction === "in" && !m.read_at).length;

  return (
    <>
      <PageHeader title={owner.full_name} description="Owner" />
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-6">
        <section className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <h2 className="text-2xl font-semibold tracking-tight">{owner.full_name}</h2>
              <Button variant="ghost" size="icon-sm" onClick={() => setEditOpen(true)} aria-label="Edit contact details"><PencilIcon /></Button>
            </div>
            <StatusBadges keys={keys} pausedReason={owner.paused_reason} />
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-sm">
              <dt className="text-muted-foreground">Email</dt><dd>{owner.email ?? <span className="text-destructive">No usable email: automations can&apos;t reach them</span>}</dd>
              <dt className="text-muted-foreground">Phone</dt><dd>{formatPhone(owner.phone)}</dd>
              <dt className="text-muted-foreground">Address</dt><dd>{owner.corr_address ?? "—"}</dd>
              <dt className="text-muted-foreground">Units</dt>
              <dd>{detail.units.map((u) => `${u.unit_ref} ${u.development} (${u.client})${u.archived ? " · archived" : ""}`).join("; ") || "No current units"}</dd>
              {detail.jointOwners.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Joint owners</dt>
                  <dd>{detail.jointOwners.map((j) => <a key={j.id} className="mr-2 underline" href={`/owners/${j.id}`}>{j.full_name} ({j.unit_refs.join(", ")})</a>)}</dd>
                </>
              )}
            </dl>
          </div>
          <div className="flex flex-col items-stretch gap-2 md:items-end">
            <div className="rounded-xl border px-4 py-3 text-right">
              <p className="text-xs text-muted-foreground">Total balance</p>
              <p className="text-2xl font-semibold tabular-nums">{formatCents(detail.totalCents)}</p>
              {detail.balances.length > 1 && <p className="text-xs text-muted-foreground">across {detail.balances.length} clients, shown separately below</p>}
            </div>
            <div className="flex flex-wrap gap-2 md:justify-end">
              <Button onClick={() => setCommitmentOpen(true)}><HandCoinsIcon /> Record commitment</Button>
              {owner.automation_paused ? (
                <Button variant="outline" onClick={() => void patch({ automationPaused: false }, "Automated emails resumed")}><PlayIcon /> Resume automation</Button>
              ) : (
                <Button variant="outline" onClick={() => void patch({ automationPaused: true }, "Automated emails paused")}><PauseIcon /> Pause automation</Button>
              )}
              {owner.do_not_contact ? (
                <Button variant="outline" onClick={() => void patch({ doNotContact: false }, "Do not contact cleared")}>Clear do not contact</Button>
              ) : (
                <Button variant="destructive" onClick={() => setDncOpen(true)}><BanIcon /> Do not contact</Button>
              )}
            </div>
          </div>
        </section>

        {owner.do_not_contact && (
          <Alert variant="destructive"><BanIcon /><AlertTitle>Do not contact</AlertTitle><AlertDescription>{owner.dnc_reason ?? "No email of any kind can be sent to this owner, by hand or by automation. You can still record a commitment."}</AlertDescription></Alert>
        )}
        {owner.deceased && (
          <Alert variant="destructive"><AlertTitle>Owner deceased</AlertTitle><AlertDescription className="flex flex-wrap items-center gap-2">Automations won&apos;t email them. Correspond with the estate. <Button size="xs" variant="outline" onClick={() => void patch({ clearDeceased: true }, "Flag cleared")}>Clear flag</Button></AlertDescription></Alert>
        )}
        {owner.sold_note && (
          <Alert><AlertTitle>The export says this owner sold the unit</AlertTitle><AlertDescription className="flex flex-wrap items-center gap-2">&ldquo;{owner.sold_note}&rdquo;. Automations hold until staff check. <Button size="xs" variant="outline" onClick={() => void patch({ clearSold: true }, "Flag cleared")}>Clear flag</Button></AlertDescription></Alert>
        )}
        {broken.map((c) => (
          <Alert key={c.id} variant="destructive"><AlertTitle>Commitment broken ({c.client})</AlertTitle><AlertDescription>An instalment was missed{c.broken_at ? ` (${formatDateTime(c.broken_at)})` : ""}. Its receivables can be chased again.</AlertDescription></Alert>
        ))}
        {activeEnrollments.filter((e) => e.held_reason).map((e) => (
          <Alert key={e.id}><AlertTitle>Held back in &ldquo;{e.name}&rdquo;</AlertTitle><AlertDescription>{e.held_reason}</AlertDescription></Alert>
        ))}

        <Tabs value={tab} onValueChange={(v) => {
          setTab(v);
          if (v === "conversation" && unread) void api(`/api/owners/${ownerId}/read`, { body: {} }).then(reload);
        }}>
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="conversation">Conversation {unread > 0 && <Badge className="ml-1">{unread}</Badge>}</TabsTrigger>
            <TabsTrigger value="timeline">Timeline</TabsTrigger>
            <TabsTrigger value="automations">Automations {activeEnrollments.length > 0 && <Badge variant="secondary" className="ml-1">{activeEnrollments.length}</Badge>}</TabsTrigger>
          </TabsList>
          <TabsContent value="overview"><OwnerOverview detail={detail} reload={reload} /></TabsContent>
          <TabsContent value="conversation"><OwnerConversation detail={detail} reload={reload} /></TabsContent>
          <TabsContent value="timeline">
            <ol className="flex flex-col divide-y rounded-xl border">
              {detail.events.map((e) => (
                <li key={e.id} className="flex gap-4 px-4 py-2.5 text-sm">
                  <span className="w-32 shrink-0 text-xs text-muted-foreground">{formatDateTime(e.at)}</span>
                  <span className="w-36 shrink-0"><Badge variant="outline">{e.kind.replace(/_/g, " ")}</Badge></span>
                  <span>{e.summary}</span>
                </li>
              ))}
              {!detail.events.length && <li className="p-4 text-sm text-muted-foreground">Nothing yet.</li>}
            </ol>
          </TabsContent>
          <TabsContent value="automations"><OwnerAutomations detail={detail} reload={reload} /></TabsContent>
        </Tabs>
      </main>

      <CommitmentDialog open={commitmentOpen} onOpenChange={setCommitmentOpen} detail={detail} onSaved={reload} />
      <EditContactDialog open={editOpen} onOpenChange={setEditOpen} detail={detail} onSave={(b) => patch(b, "Contact details saved")} />
      <DncDialog open={dncOpen} onOpenChange={setDncOpen} onSave={(reason) => patch({ doNotContact: true, dncReason: reason }, "Marked do not contact")} />
    </>
  );
}

function EditContactDialog({ open, onOpenChange, detail, onSave }: { open: boolean; onOpenChange: (o: boolean) => void; detail: Detail; onSave: (b: Record<string, unknown>) => Promise<void> }) {
  const [form, setForm] = useState({ fullName: "", email: "", phone: "" });
  // Only when the dialog opens: the page refreshes every few seconds.
  useEffect(() => {
    if (open) setForm({ fullName: detail.owner.full_name, email: detail.owner.email ?? "", phone: detail.owner.phone ?? "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Edit contact details</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Your changes survive re-imports, unless a later export changes the same field.</p>
        {(["fullName", "email", "phone"] as const).map((f) => (
          <div key={f} className="grid gap-1">
            <Label htmlFor={f}>{{ fullName: "Name", email: "Email", phone: "Phone" }[f]}</Label>
            <Input id={f} value={form[f]} onChange={(e) => setForm({ ...form, [f]: e.target.value })} />
          </div>
        ))}
        <DialogFooter>
          <Button onClick={async () => { await onSave({ fullName: form.fullName, email: form.email || null, phone: form.phone || null }); onOpenChange(false); }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DncDialog({ open, onOpenChange, onSave }: { open: boolean; onOpenChange: (o: boolean) => void; onSave: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Mark do not contact</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">No email of any kind will be sent: not by hand, and not by automations. Anything queued is cancelled.</p>
        <Label htmlFor="dnc-reason">Reason</Label>
        <Input id="dnc-reason" placeholder="e.g. Solicitor acting" value={reason} onChange={(e) => setReason(e.target.value)} />
        <DialogFooter><Button variant="destructive" onClick={async () => { await onSave(reason); onOpenChange(false); setReason(""); }}>Mark do not contact</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
