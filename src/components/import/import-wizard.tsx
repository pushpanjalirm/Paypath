"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  TriangleAlertIcon,
  ArchiveIcon,
  CircleCheckIcon,
  DownloadIcon,
  FileUpIcon,
  MailWarningIcon,
  SparklesIcon,
  UsersIcon,
} from "lucide-react";

import { NativeSelect } from "@/components/native-select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toCsv } from "@/domain/csv";
import { FIELDS, missingRequired, type Mapping } from "@/domain/import/fields";
import type { MergeDecision, Plan } from "@/domain/import/plan";
import { FLAG_LABELS } from "@/domain/notes";
import type { SlashOrder } from "@/domain/parse";
import { api } from "@/lib/api";
import { formatCents, formatDate } from "@/lib/format";

type Analysis = {
  headers: string[];
  rowCount: number;
  mapping: Mapping;
  dates: { suggestion: SlashOrder | null; dmyEvidence: number; mdyEvidence: number; ambiguous: number } | null;
  sample: string[][];
};

type Summary = {
  rows: number;
  imported: number;
  skipped: number;
  owners: Counts;
  receivables: Counts;
  units: Counts;
  archived: number;
};
type Counts = { create: number; update: number; unchanged: number };

export function ImportWizard() {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [slashOrder, setSlashOrder] = useState<SlashOrder | null>(null);
  const [merges, setMerges] = useState<MergeDecision[]>([]);
  const [archiveUnitIds, setArchiveUnitIds] = useState<number[]>([]);
  const [preview, setPreview] = useState<{ plan: Plan; signature: string } | null>(null);
  const [done, setDone] = useState<{ importId: number; summary: Summary } | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(f: File | undefined) {
    if (!f) return;
    const text = await f.text();
    setBusy(true);
    try {
      const a = await api<Analysis>("/api/import/analyze", { body: { csvText: text } });
      setFile({ name: f.name, text });
      setAnalysis(a);
      setMapping(a.mapping);
      setSlashOrder(a.dates?.suggestion ?? null);
      setMerges([]);
      setArchiveUnitIds([]);
      setPreview(null);
      setDone(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runPreview(next?: { merges?: MergeDecision[]; archiveUnitIds?: number[] }) {
    if (!file) return;
    setBusy(true);
    try {
      const result = await api<{ plan: Plan; signature: string }>("/api/import/preview", {
        body: {
          csvText: file.text,
          mapping,
          options: { slashOrder, merges: next?.merges ?? merges, archiveUnitIds: next?.archiveUnitIds ?? archiveUnitIds },
        },
      });
      setPreview(result);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    if (!file || !preview) return;
    setBusy(true);
    try {
      const result = await api<{ importId: number; summary: Summary }>("/api/import/commit", {
        body: { csvText: file.text, filename: file.name, mapping, options: { slashOrder, merges, archiveUnitIds }, signature: preview.signature },
      });
      setDone(result);
      toast.success("Import saved");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function updateMerges(next: MergeDecision[]) {
    setMerges(next);
    void runPreview({ merges: next });
  }
  function updateArchive(next: number[]) {
    setArchiveUnitIds(next);
    void runPreview({ archiveUnitIds: next });
  }

  if (done) return <Done done={done} reset={() => { setFile(null); setAnalysis(null); setPreview(null); setDone(null); }} />;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><FileUpIcon className="size-4" /> 1. Upload the export</CardTitle>
          <CardDescription>A CSV from the agent&apos;s accounts system: one row per demand. Nothing is saved until you confirm.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={(e) => void onFile(e.target.files?.[0])}
            className="text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary file:px-3 file:py-1.5 file:text-primary-foreground"
          />
          {file && analysis && (
            <span className="text-sm text-muted-foreground">{file.name}: {analysis.rowCount} rows, {analysis.headers.length} columns</span>
          )}
        </CardContent>
      </Card>

      {analysis && (
        <MappingCard
          analysis={analysis}
          mapping={mapping}
          setMapping={(m) => { setMapping(m); setPreview(null); }}
          slashOrder={slashOrder}
          setSlashOrder={(o) => { setSlashOrder(o); setPreview(null); }}
          busy={busy}
          onPreview={() => void runPreview()}
        />
      )}

      {preview && (
        <PreviewView
          plan={preview.plan}
          merges={merges}
          setMerges={updateMerges}
          archiveUnitIds={archiveUnitIds}
          setArchiveUnitIds={updateArchive}
          busy={busy}
          onCommit={() => void commit()}
          filename={file?.name ?? "import"}
          mapping={mapping}
        />
      )}
    </div>
  );
}

function MappingCard({
  analysis, mapping, setMapping, slashOrder, setSlashOrder, busy, onPreview,
}: {
  analysis: Analysis;
  mapping: Mapping;
  setMapping: (m: Mapping) => void;
  slashOrder: SlashOrder | null;
  setSlashOrder: (o: SlashOrder | null) => void;
  busy: boolean;
  onPreview: () => void;
}) {
  const missing = missingRequired(mapping);
  const d = analysis.dates;
  return (
    <Card>
      <CardHeader>
        <CardTitle>2. Match the columns</CardTitle>
        <CardDescription>We&apos;ve pre-filled the obvious ones. Check them against the sample values.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
          {FIELDS.map((field) => {
            const index = mapping[field.key];
            const sample = index != null ? analysis.sample.map((r) => r[index]).filter(Boolean).slice(0, 2).join(" · ") : "";
            return (
              <div key={field.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2">
                <Label className="text-sm">
                  {field.label}
                  {field.required && <span className="text-destructive">*</span>}
                </Label>
                <div className="min-w-0">
                  <NativeSelect
                    value={index ?? ""}
                    onChange={(e) => setMapping({ ...mapping, [field.key]: e.target.value === "" ? null : Number(e.target.value) })}
                  >
                    <option value="">— not in this file —</option>
                    {analysis.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
                  </NativeSelect>
                  {sample && <p className="mt-0.5 truncate text-xs text-muted-foreground">e.g. {sample}</p>}
                </div>
              </div>
            );
          })}
        </div>

        <div className="rounded-lg border p-4">
          <p className="text-sm font-medium">How are dates like 01/10/2026 written in this file?</p>
          <p className="mt-1 text-sm text-muted-foreground">
            We never guess (rule 1). {d && d.dmyEvidence > 0 && `${d.dmyEvidence} dates only make sense as day/month (e.g. 31/10). `}
            {d && d.mdyEvidence > 0 && `${d.mdyEvidence} only make sense as month/day. `}
            {d && d.ambiguous > 0 && `${d.ambiguous} could be read either way. `}
            {d?.suggestion ? "We've pre-selected what the file suggests; please confirm." : "Choose one, or rows with ambiguous dates will be skipped."}
          </p>
          <div className="mt-3 flex flex-wrap gap-4 text-sm">
            {([["DMY", "Day/month/year (Irish)"], ["MDY", "Month/day/year (US)"], [null, "Don't know: skip ambiguous dates"]] as const).map(([value, label]) => (
              <label key={String(value)} className="flex items-center gap-2">
                <input type="radio" name="slash-order" checked={slashOrder === value} onChange={() => setSlashOrder(value)} />
                {label}
              </label>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Button onClick={onPreview} disabled={busy || missing.length > 0}>Preview import</Button>
          {missing.length > 0 && <span className="text-sm text-destructive">Map: {missing.join(", ")}</span>}
        </div>
      </CardContent>
    </Card>
  );
}

const countLine = (items: { action: string }[]) => {
  const c = { create: 0, update: 0, unchanged: 0 } as Record<string, number>;
  for (const i of items) c[i.action]++;
  return c;
};

function PreviewView({
  plan, merges, setMerges, archiveUnitIds, setArchiveUnitIds, busy, onCommit, filename, mapping,
}: {
  mapping: Mapping;
  plan: Plan;
  merges: MergeDecision[];
  setMerges: (m: MergeDecision[]) => void;
  archiveUnitIds: number[];
  setArchiveUnitIds: (ids: number[]) => void;
  busy: boolean;
  onCommit: () => void;
  filename: string;
}) {
  const owners = countLine(plan.owners);
  const receivables = countLine(plan.receivables);
  const units = countLine(plan.units);
  const nothingChanges =
    owners.create + owners.update + receivables.create + receivables.update + units.create + units.update +
      plan.unitOwnersAdd.length + plan.unitOwnersEnd.length + archiveUnitIds.length === 0;

  function downloadSkipped() {
    const csv = toCsv([["Row", ...plan.headers, "Reason"], ...plan.skipped.map((s) => [String(s.rowNumber), ...s.values, s.reasons.join("; ")])]);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${filename.replace(/\.csv$/i, "")}-skipped.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>3. Check the preview</CardTitle>
          <CardDescription>
            {plan.rowCount} rows: {plan.importedRowCount} will be imported, {plan.skipped.length} skipped.
            {nothingChanges && " Nothing in Levyline would change: this file has already been imported."}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-3">
          <Stat label="Owners" c={owners} />
          <Stat label="Receivables" c={receivables} />
          <Stat label="Units" c={units} />
        </CardContent>
      </Card>

      {plan.warnings.map((w) => (
        <Alert key={w}><SparklesIcon /><AlertTitle>Tidied</AlertTitle><AlertDescription>{w}</AlertDescription></Alert>
      ))}

      {plan.mergeSuggestions.length > 0 && (
        <Section icon={<UsersIcon className="size-4" />} title="Might be the same person" description="Rows with the same name but different or missing email. Nothing is merged unless you tick it. A shared email alone is never treated as the same person (couples share inboxes).">
          <div className="flex flex-col gap-3">
            {plan.mergeSuggestions.map((s) => {
              const decision = merges.find((m) => m.members.join() === s.members.map((x) => x.member).join());
              const set = (d: MergeDecision | null) =>
                setMerges([...merges.filter((m) => m !== decision), ...(d ? [d] : [])]);
              return (
                <div key={s.id} className="rounded-lg border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-sm font-medium">
                      <Checkbox
                        checked={!!decision}
                        onCheckedChange={(v) => set(v ? { members: s.members.map((m) => m.member), primary: (s.members.find((m) => m.existing) ?? s.members.find((m) => m.email) ?? s.members[0]).member } : null)}
                      />
                      Merge into one owner
                    </label>
                    <Badge variant="secondary">{s.reason}</Badge>
                  </div>
                  <Table className="mt-2">
                    <TableHeader><TableRow><TableHead>Keep details</TableHead><TableHead>Name</TableHead><TableHead>Email</TableHead><TableHead>Phone</TableHead><TableHead>Units</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {s.members.map((m) => (
                        <TableRow key={m.member}>
                          <TableCell>
                            <input type="radio" disabled={!decision} checked={decision?.primary === m.member} onChange={() => set({ ...decision!, primary: m.member })} aria-label={`Keep ${m.name}'s details`} />
                          </TableCell>
                          <TableCell>{m.name} {m.existing && <Badge variant="outline">in Levyline</Badge>}</TableCell>
                          <TableCell>{m.email ?? <span className="text-muted-foreground">none</span>}</TableCell>
                          <TableCell>{m.phone ?? "—"}</TableCell>
                          <TableCell className="text-xs">{m.units.join(", ") || "—"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              );
            })}
          </div>
        </Section>
      )}

      {plan.missingUnits.length > 0 && (
        <Section icon={<ArchiveIcon className="size-4" />} title="Units missing from this file" description="These units are in Levyline but not in this export. Archive them to stop chasing them; leave them if the file is partial.">
          {plan.missingUnits.map((u) => (
            <label key={u.unitId} className="flex items-center gap-2 py-1 text-sm">
              <Checkbox
                checked={archiveUnitIds.includes(u.unitId)}
                onCheckedChange={(v) => setArchiveUnitIds(v ? [...archiveUnitIds, u.unitId] : archiveUnitIds.filter((id) => id !== u.unitId))}
              />
              Archive {u.label} <span className="text-muted-foreground">({u.owners.join(", ") || "no owners"})</span>
            </label>
          ))}
        </Section>
      )}

      {plan.skipped.length > 0 && (
        <Section
          icon={<TriangleAlertIcon className="size-4 text-destructive" />}
          title={`${plan.skipped.length} rows will be skipped`}
          description="We don't guess numbers, dates or units. Fix these in the accounts system and import again."
          action={<Button variant="outline" size="sm" onClick={downloadSkipped}><DownloadIcon /> Download skipped rows</Button>}
        >
          <Table>
            <TableHeader><TableRow><TableHead>Row</TableHead><TableHead>Demand</TableHead><TableHead>Owner</TableHead><TableHead>Reason</TableHead></TableRow></TableHeader>
            <TableBody>
              {plan.skipped.map((s) => (
                <TableRow key={s.rowNumber}>
                  <TableCell>{s.rowNumber}</TableCell>
                  <TableCell>{mapping.demandRef != null ? s.values[mapping.demandRef] : ""}</TableCell>
                  <TableCell>{mapping.owner1 != null ? s.values[mapping.owner1] : ""}</TableCell>
                  <TableCell className="whitespace-normal text-sm">{s.reasons.join("; ")}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      )}

      {(plan.ownerFlags.length > 0 || plan.receivables.some((r) => r.disputeReason)) && (
        <Section icon={<TriangleAlertIcon className="size-4" />} title="Notes that change what we can do" description="Kept on the owner's page and timeline, and they stop automated emails.">
          <ul className="flex flex-col gap-1 text-sm">
            {plan.ownerFlags.map((f) => (
              <li key={`${f.ownerRef}-${f.flag}`}><Badge variant="destructive">{FLAG_LABELS[f.flag]}</Badge> {f.ownerName}: &ldquo;{f.note}&rdquo;</li>
            ))}
            {plan.receivables.filter((r) => r.disputeReason).map((r) => (
              <li key={r.demandRef}><Badge variant="destructive">Disputed</Badge> {r.demandRef}: &ldquo;{r.disputeReason}&rdquo;</li>
            ))}
          </ul>
        </Section>
      )}

      {(plan.ownersWithoutEmail.length > 0 || plan.sharedEmails.length > 0) && (
        <Section icon={<MailWarningIcon className="size-4" />} title="Contact details to check" description="Owners without a usable email can't be reached by automations.">
          <ul className="flex flex-col gap-1 text-sm">
            {plan.ownersWithoutEmail.map((o) => (
              <li key={o.ownerRef}><Badge variant="outline">No usable email</Badge> {o.name} ({o.units.join(", ")})</li>
            ))}
            {plan.sharedEmails.map((s) => (
              <li key={s.email}><Badge variant="outline">Shared email</Badge> {s.email} is used by {s.names.join(" and ")}: kept as separate owners</li>
            ))}
          </ul>
        </Section>
      )}

      <Section icon={<SparklesIcon className="size-4" />} title="What will change">
        <ChangeList plan={plan} />
      </Section>

      {plan.tidied.length > 0 && (
        <Section title={`Tidied on ${plan.tidied.length} rows`} description="Fixes we were sure about.">
          <ul className="flex flex-col gap-1 text-sm">
            {plan.tidied.map((t) => <li key={t.rowNumber}><span className="text-muted-foreground">Row {t.rowNumber}:</span> {t.notes.join("; ")}</li>)}
          </ul>
        </Section>
      )}

      <div className="sticky bottom-0 flex items-center gap-3 border-t bg-background/95 py-4 backdrop-blur">
        <Button size="lg" onClick={onCommit} disabled={busy}>
          <CircleCheckIcon /> Import {plan.importedRowCount} rows
        </Button>
        <span className="text-sm text-muted-foreground">
          {plan.skipped.length} skipped · {merges.length} merge{merges.length === 1 ? "" : "s"} · {archiveUnitIds.length} to archive
        </span>
      </div>
    </div>
  );
}

function ChangeList({ plan }: { plan: Plan }) {
  const ownersNew = plan.owners.filter((o) => o.action === "create");
  const ownersUpdated = plan.owners.filter((o) => o.action === "update" && (o.changes.length || o.keptStaffEdits.length));
  const kept = plan.owners.filter((o) => o.keptStaffEdits.length);
  const recNew = plan.receivables.filter((r) => r.action === "create");
  const recUpdated = plan.receivables.filter((r) => r.action === "update");
  return (
    <div className="grid gap-4 text-sm md:grid-cols-2">
      <div>
        <p className="font-medium">New owners ({ownersNew.length})</p>
        <ul className="mt-1 text-muted-foreground">{ownersNew.map((o) => <li key={o.ref}>{o.fields.fullName} · {o.unitLabels.join(", ")}</li>)}</ul>
      </div>
      <div>
        <p className="font-medium">Owners updated ({ownersUpdated.length})</p>
        <ul className="mt-1 text-muted-foreground">{ownersUpdated.map((o) => <li key={o.ref}>{o.fields.fullName}: {o.changes.join("; ") || "linked new import details"}</li>)}</ul>
        {kept.length > 0 && (
          <>
            <p className="mt-2 font-medium">Staff edits kept</p>
            <ul className="mt-1 text-muted-foreground">{kept.map((o) => <li key={o.ref}>{o.fields.fullName}: {o.keptStaffEdits.join("; ")}</li>)}</ul>
          </>
        )}
      </div>
      <div>
        <p className="font-medium">New receivables ({recNew.length})</p>
        <ul className="mt-1 text-muted-foreground">{recNew.map((r) => <li key={r.demandRef}>{r.demandRef} {r.demandType} {formatCents(r.amountCents)} due {formatDate(r.dueDate)}</li>)}</ul>
      </div>
      <div>
        <p className="font-medium">Receivables updated ({recUpdated.length})</p>
        <ul className="mt-1 text-muted-foreground">{recUpdated.map((r) => <li key={r.demandRef}>{r.demandRef}: {r.changes.join("; ")}</li>)}</ul>
      </div>
      {(plan.unitOwnersAdd.length > 0 || plan.unitOwnersEnd.length > 0) && (
        <div className="md:col-span-2">
          <p className="font-medium">Ownership</p>
          <ul className="mt-1 text-muted-foreground">
            {plan.unitOwnersEnd.map((e) => <li key={`end-${e.unitId}-${e.ownerId}`}>{e.ownerName} no longer listed on {e.unitLabel}</li>)}
            {plan.unitOwnersAdd.filter((a) => !ownersNew.some((o) => o.ref === a.ownerRef)).map((a) => <li key={`add-${a.unitRef}-${a.ownerRef}`}>{a.ownerName} now listed on {a.unitLabel}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

function Stat({ label, c }: { label: string; c: Record<string, number> }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-sm"><span className="text-lg font-semibold">{c.create}</span> new · <span className="font-semibold">{c.update}</span> updated · {c.unchanged} unchanged</p>
    </div>
  );
}

function Section({ icon, title, description, action, children }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="flex items-center gap-2">{icon}{title}</CardTitle>
          {description && <CardDescription className="mt-1">{description}</CardDescription>}
        </div>
        {action}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Done({ done, reset }: { done: { importId: number; summary: Summary }; reset: () => void }) {
  const s = done.summary;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><CircleCheckIcon className="size-5 text-green-600" /> Import saved</CardTitle>
        <CardDescription>
          {s.imported} of {s.rows} rows imported. Owners: {s.owners.create} new, {s.owners.update} updated. Receivables: {s.receivables.create} new, {s.receivables.update} updated.
          {s.archived > 0 && ` ${s.archived} units archived.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-3">
        <Button asChild><Link href="/owners">Go to owners</Link></Button>
        {s.skipped > 0 && (
          <Button variant="outline" asChild>
            <a href={`/api/import/${done.importId}/skipped`}><DownloadIcon /> {s.skipped} skipped rows (CSV)</a>
          </Button>
        )}
        <Button variant="ghost" onClick={reset}>Import another file</Button>
      </CardContent>
    </Card>
  );
}
