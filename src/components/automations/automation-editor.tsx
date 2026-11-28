"use client";

import { useCallback, useEffect, useMemo, useState, type DragEvent } from "react";
import {
  addEdge,
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
} from "@xyflow/react";
import Link from "next/link";
import { toast } from "sonner";
import { ClockIcon, GitBranchIcon, MailIcon, PauseIcon, PlayIcon, SaveIcon, UserPlusIcon } from "lucide-react";

import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { BRANCH_LABELS, validateFlow, type BranchCondition, type FlowGraph, type StepData } from "@/domain/flow";
import { KNOWN_PLACEHOLDERS } from "@/domain/templates";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

import { EnrollDialog } from "./enroll-dialog";
import { StepNode, type StepFlowNode, type StepNodeData } from "./step-node";

type Template = { id: string; subject: string; body: string };
type Enrollment = {
  id: number; owner_id: number; full_name: string; status: string; current_node_id: string;
  wait_until: string | null; held_reason: string | null; exit_reason: string | null; started_at: string;
};
type AutomationData = {
  automation: { id: number; name: string; client_id: number | null; status: "draft" | "active" | "paused"; graph: FlowGraph; published_graph: FlowGraph | null };
  enrollments: Enrollment[];
};

const nodeTypes = { step: StepNode };

// Postgres jsonb reorders keys, so compare graphs with sorted keys.
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function AutomationEditor({ id }: { id: number }) {
  return (
    <ReactFlowProvider>
      <Editor id={id} />
    </ReactFlowProvider>
  );
}

function Editor({ id }: { id: number }) {
  const [data, setData] = useState<AutomationData | null>(null);
  const [name, setName] = useState("");
  const [clientId, setClientId] = useState<number | null>(null);
  const [clients, setClients] = useState<{ id: number; name: string }[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [nodes, setNodes, onNodesChange] = useNodesState<StepFlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [enrollOpen, setEnrollOpen] = useState(false);
  const { screenToFlowPosition } = useReactFlow();

  const load = useCallback(async (resetCanvas: boolean) => {
    const d = await api<AutomationData>(`/api/automations/${id}`);
    setData(d);
    if (resetCanvas) {
      setName(d.automation.name);
      setClientId(d.automation.client_id);
      setNodes(d.automation.graph.nodes.map((n): StepFlowNode => ({ id: n.id, position: n.position, type: "step", data: n.data as StepNodeData, deletable: n.data.kind !== "start" })));
      setEdges(d.automation.graph.edges.map((e) => ({ ...e })));
      setDirty(false);
    }
  }, [id, setNodes, setEdges]);

  useEffect(() => {
    void load(true);
    void api<{ clients: { id: number; name: string }[] }>("/api/clients").then((d) => setClients(d.clients));
    void api<{ templates: Template[] }>("/api/templates").then((d) => setTemplates(d.templates));
    const t = setInterval(() => void load(false), 5000);
    return () => clearInterval(t);
  }, [load]);

  const graph: FlowGraph = useMemo(() => ({
    nodes: nodes.map((n) => {
      const { issues: _i, activeCount: _a, ...stepData } = n.data;
      return { id: n.id, type: "step", position: n.position, data: stepData as StepData };
    }),
    edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null })),
  }), [nodes, edges]);
  const issues = useMemo(() => validateFlow(graph), [graph]);

  // Show issue counts and how many owners are on each step.
  const activeByNode = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of data?.enrollments ?? []) if (e.status === "active") m.set(e.current_node_id, (m.get(e.current_node_id) ?? 0) + 1);
    return m;
  }, [data]);
  const displayNodes = useMemo(() => nodes.map((n) => ({
    ...n,
    data: { ...n.data, issues: issues.filter((i) => i.nodeId === n.id).length, activeCount: activeByNode.get(n.id) ?? 0 },
  })), [nodes, issues, activeByNode]);

  const onConnect = useCallback((c: Connection) => {
    setEdges((eds) => addEdge(
      { ...c, id: `e-${c.source}-${c.sourceHandle ?? "out"}-${c.target}`, label: c.sourceHandle ? c.sourceHandle.toUpperCase() : undefined },
      // One exit leads to one step: a new connection replaces the old one.
      eds.filter((e) => !(e.source === c.source && (e.sourceHandle ?? null) === (c.sourceHandle ?? null))),
    ));
    setDirty(true);
  }, [setEdges]);

  const defaults = useCallback((kind: StepData["kind"]): StepData => {
    if (kind === "email") {
      const t = templates.find((x) => x.id === "friendly-reminder") ?? templates[0];
      return { kind, templateId: t?.id ?? "", subject: t?.subject ?? "", body: t?.body ?? "" };
    }
    if (kind === "wait") return { kind, minutes: 60 };
    if (kind === "branch") return { kind, condition: "has_replied" };
    return { kind } as StepData;
  }, [templates]);

  function onDrop(e: DragEvent) {
    e.preventDefault();
    const kind = e.dataTransfer.getData("application/levyline-step") as StepData["kind"];
    if (!kind) return;
    const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const nodeId = `${kind}-${crypto.randomUUID().slice(0, 8)}`;
    setNodes((ns) => [...ns, { id: nodeId, type: "step" as const, position, data: defaults(kind) as StepNodeData }]);
    setSelectedId(nodeId);
    setDirty(true);
  }

  function updateNode(nodeId: string, patch: Partial<StepData>) {
    setNodes((ns) => ns.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, ...patch } as StepNodeData } : n)));
    setDirty(true);
  }

  async function save() {
    try {
      await api(`/api/automations/${id}`, { method: "PUT", body: { name, clientId, graph } });
      setDirty(false);
      toast.success(data?.automation.status === "active" ? "Saved. Turn it on again to publish changes to owners." : "Saved");
      await load(false);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function activate() {
    try {
      await api(`/api/automations/${id}`, { method: "PUT", body: { name, clientId, graph } });
      await api(`/api/automations/${id}/activate`, { body: {} });
      setDirty(false);
      toast.success("Automation is on");
      await load(false);
    } catch (e) {
      const errors = (e as Error & { errors?: string[] }).errors;
      toast.error(errors?.length ? `Fix before turning on: ${errors.join("; ")}` : (e as Error).message);
    }
  }

  async function pause() {
    await api(`/api/automations/${id}/pause`, { body: {} });
    toast.success("Paused: owners stay where they are");
    await load(false);
  }

  if (!data) return <><PageHeader title="Automation" /><p className="p-6 text-muted-foreground">Loading…</p></>;
  const selected = nodes.find((n) => n.id === selectedId);
  const status = data.automation.status;
  const publishedDiffers = status === "active" && stable(data.automation.published_graph) !== stable(graph);

  return (
    <>
      <PageHeader
        title={name || "Automation"}
        description="Drag steps from the left, connect them, then turn it on"
        actions={
          <>
            <Badge variant={status === "active" ? "default" : "secondary"}>{status === "active" ? "On" : status === "paused" ? "Paused" : "Draft"}</Badge>
            <Button variant="outline" size="sm" onClick={() => void save()} disabled={!dirty}><SaveIcon /> Save</Button>
            {status === "active" ? (
              <>
                {publishedDiffers && <Button size="sm" onClick={() => void activate()} disabled={issues.length > 0}>Publish changes</Button>}
                <Button variant="outline" size="sm" onClick={() => void pause()}><PauseIcon /> Pause</Button>
                <Button size="sm" onClick={() => setEnrollOpen(true)}><UserPlusIcon /> Add owners</Button>
              </>
            ) : (
              <Button size="sm" onClick={() => void activate()} disabled={issues.length > 0 || !clientId}><PlayIcon /> Turn on</Button>
            )}
          </>
        }
      />
      <div className="grid flex-1 grid-cols-[200px_1fr_320px] overflow-hidden" style={{ height: "calc(100vh - 3.5rem)" }}>
        <aside className="flex flex-col gap-3 border-r p-3">
          <div className="grid gap-1">
            <Label>Name</Label>
            <Input value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} />
          </div>
          <div className="grid gap-1">
            <Label>Chases for client</Label>
            <NativeSelect value={clientId ?? ""} onChange={(e) => { setClientId(e.target.value ? Number(e.target.value) : null); setDirty(true); }}>
              <option value="">Choose…</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </NativeSelect>
          </div>
          <p className="mt-2 text-xs font-medium text-muted-foreground">STEPS: drag onto the canvas</p>
          {([["email", "Send email", MailIcon], ["wait", "Wait", ClockIcon], ["branch", "Branch (yes/no)", GitBranchIcon]] as const).map(([kind, label, Icon]) => (
            <div
              key={kind}
              draggable
              onDragStart={(e) => { e.dataTransfer.setData("application/levyline-step", kind); e.dataTransfer.effectAllowed = "move"; }}
              className="flex cursor-grab items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm shadow-xs active:cursor-grabbing"
            >
              <Icon className="size-4 text-muted-foreground" /> {label}
            </div>
          ))}
          <div className="mt-auto rounded-lg border p-2 text-xs">
            <p className="font-medium">{issues.length ? `${issues.length} thing${issues.length === 1 ? "" : "s"} to fix` : "Ready to go live"}</p>
            <ul className="mt-1 flex flex-col gap-1 text-muted-foreground">
              {issues.slice(0, 8).map((i, n) => (
                <li key={n}><button className="text-left hover:underline" onClick={() => i.nodeId && setSelectedId(i.nodeId)}>{i.message}</button></li>
              ))}
            </ul>
          </div>
        </aside>

        <div className="relative" onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }} onDrop={onDrop}>
          <ReactFlow
            nodes={displayNodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={(c) => { onNodesChange(c); if (c.some((x) => x.type !== "select" && x.type !== "dimensions")) setDirty(true); }}
            onEdgesChange={(c) => { onEdgesChange(c); if (c.some((x) => x.type === "remove")) setDirty(true); }}
            onConnect={onConnect}
            onNodeClick={(_, n) => setSelectedId(n.id)}
            onPaneClick={() => setSelectedId(null)}
            isValidConnection={(c) => c.source !== c.target && nodes.find((n) => n.id === c.target)?.data.kind !== "start"}
            deleteKeyCode={["Backspace", "Delete"]}
            fitView
          >
            <Background gap={20} />
            <Controls />
            <MiniMap pannable zoomable />
          </ReactFlow>
        </div>

        <aside className="flex flex-col gap-4 overflow-y-auto border-l p-3">
          {selected ? (
            <Inspector
              key={selected.id}
              automationId={id}
              clientId={clientId}
              node={selected}
              templates={templates}
              onChange={(p) => updateNode(selected.id, p)}
              onDelete={selected.data.kind !== "start" ? () => { setNodes((ns) => ns.filter((n) => n.id !== selected.id)); setEdges((es) => es.filter((e) => e.source !== selected.id && e.target !== selected.id)); setSelectedId(null); setDirty(true); } : undefined}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Select a step to edit it. Connect a step&apos;s bottom handle to the next step&apos;s top. A Branch has a YES and a NO exit; both must be used.</p>
          )}
          <Enrollments enrollments={data.enrollments} graph={data.automation.published_graph} />
        </aside>
      </div>
      <EnrollDialog open={enrollOpen} onOpenChange={setEnrollOpen} automationId={id} clientName={clients.find((c) => c.id === clientId)?.name ?? null} enrolledIds={data.enrollments.filter((e) => e.status === "active").map((e) => e.owner_id)} onDone={() => load(false)} />
    </>
  );
}

function Inspector({
  automationId, clientId, node, templates, onChange, onDelete,
}: {
  automationId: number;
  clientId: number | null;
  node: StepFlowNode;
  templates: Template[];
  onChange: (p: Partial<StepData>) => void;
  onDelete?: () => void;
}) {
  const d = node.data;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold">{{ start: "Start", end: "End", email: "Send email", wait: "Wait", branch: "Branch" }[d.kind]}</p>
        {onDelete && <Button size="xs" variant="ghost" onClick={onDelete}>Delete step</Button>}
      </div>
      {d.kind === "email" && <EmailInspector automationId={automationId} clientId={clientId} d={d} templates={templates} onChange={onChange} />}
      {d.kind === "wait" && (
        <div className="grid gap-1">
          <Label>Minutes to wait</Label>
          <Input type="number" min={1} value={d.minutes} onChange={(e) => onChange({ minutes: Math.round(Number(e.target.value)) })} />
          <p className="text-xs text-muted-foreground">On the app clock: with a sped-up clock, minutes pass faster (see README).</p>
        </div>
      )}
      {d.kind === "branch" && (
        <div className="grid gap-2">
          <Label>Question about the owner (answered at that moment)</Label>
          <NativeSelect value={d.condition} onChange={(e) => onChange({ condition: e.target.value as BranchCondition })}>
            {Object.entries(BRANCH_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </NativeSelect>
          {d.condition === "balance_over" && (
            <>
              <Label>Amount (€)</Label>
              <Input type="number" min={1} value={d.amountEuros ?? ""} onChange={(e) => onChange({ amountEuros: Number(e.target.value) })} />
              <p className="text-xs text-muted-foreground">Compares what they owe this automation&apos;s client.</p>
            </>
          )}
        </div>
      )}
      {(d.kind === "start" || d.kind === "end") && <p className="text-sm text-muted-foreground">{d.kind === "start" ? "Owners you add begin here." : "Owners finish here."}</p>}
    </div>
  );
}

function EmailInspector({
  automationId, clientId, d, templates, onChange,
}: {
  automationId: number;
  clientId: number | null;
  d: Extract<StepData, { kind: "email" }>;
  templates: Template[];
  onChange: (p: Partial<StepData>) => void;
}) {
  const [owners, setOwners] = useState<{ id: number; full_name: string; clients: string[] }[]>([]);
  const [ownerId, setOwnerId] = useState<number | null>(null);
  const [preview, setPreview] = useState<{ subject: string; body: string; unfilled: string[] } | null>(null);

  useEffect(() => {
    void api<{ owners: { id: number; full_name: string; clients: string[] }[] }>("/api/owners").then((r) => setOwners(r.owners));
  }, [clientId]);

  async function runPreview() {
    if (!ownerId) return;
    try {
      setPreview(await api(`/api/automations/${automationId}/preview`, { body: { ownerId, subject: d.subject, body: d.body } }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="grid gap-2">
      <Label>Template</Label>
      <NativeSelect
        value={d.templateId}
        onChange={(e) => {
          const t = templates.find((x) => x.id === e.target.value);
          if (t) onChange({ templateId: t.id, subject: t.subject, body: t.body });
        }}
      >
        {templates.map((t) => <option key={t.id} value={t.id}>{t.id}</option>)}
      </NativeSelect>
      <Label>Subject</Label>
      <Input value={d.subject} onChange={(e) => { onChange({ subject: e.target.value }); setPreview(null); }} />
      <Label>Message</Label>
      <Textarea rows={10} value={d.body} onChange={(e) => { onChange({ body: e.target.value }); setPreview(null); }} />
      <p className="text-xs text-muted-foreground">Placeholders: {KNOWN_PLACEHOLDERS.filter((p) => p !== "commitment_schedule").map((p) => `{{${p}}}`).join(" ")}</p>
      <div className="mt-2 grid gap-1 rounded-lg border p-2">
        <Label>Preview with a real owner</Label>
        <NativeSelect value={ownerId ?? ""} onChange={(e) => { setOwnerId(Number(e.target.value) || null); setPreview(null); }}>
          <option value="">Choose an owner…</option>
          {owners.map((o) => <option key={o.id} value={o.id}>{o.full_name}</option>)}
        </NativeSelect>
        <Button size="sm" variant="outline" onClick={() => void runPreview()} disabled={!ownerId || !clientId}>Preview</Button>
        {!clientId && <p className="text-xs text-muted-foreground">Choose the client first.</p>}
        {preview && (
          <div className="rounded bg-muted p-2 text-xs">
            <p className="font-medium">{preview.subject}</p>
            <pre className="mt-1 font-sans whitespace-pre-wrap">{preview.body}</pre>
            {preview.unfilled.length > 0 && <p className="mt-1 text-destructive">Nothing to fill for: {preview.unfilled.join(", ")} (this owner would be held back)</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function Enrollments({ enrollments, graph }: { enrollments: Enrollment[]; graph: FlowGraph | null }) {
  if (!enrollments.length) return null;
  const stepName = (nodeId: string) => {
    const n = graph?.nodes.find((x) => x.id === nodeId);
    return n ? n.data.kind === "email" ? `Email: ${n.data.subject}` : n.data.kind === "wait" ? `Wait ${n.data.minutes} min` : n.data.kind : nodeId;
  };
  return (
    <div className="border-t pt-3">
      <p className="text-sm font-semibold">Owners ({enrollments.filter((e) => e.status === "active").length} active)</p>
      <ul className="mt-2 flex flex-col gap-2 text-xs">
        {enrollments.map((e) => (
          <li key={e.id} className="rounded-lg border p-2">
            <div className="flex items-center justify-between gap-2">
              <Link href={`/owners/${e.owner_id}`} className="font-medium hover:underline">{e.full_name}</Link>
              <Badge variant={e.status === "active" ? (e.held_reason ? "outline" : "default") : "secondary"}>{e.status === "active" && e.held_reason ? "held" : e.status}</Badge>
            </div>
            {e.status === "active" ? (
              <p className="text-muted-foreground">At: {stepName(e.current_node_id)}{e.wait_until && ` · until ${formatDateTime(e.wait_until)}`}</p>
            ) : (
              <p className="text-muted-foreground">{e.exit_reason}</p>
            )}
            {e.held_reason && <p className="text-amber-700 dark:text-amber-400">{e.held_reason}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}
