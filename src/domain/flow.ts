// Automation graphs: the shape saved from the canvas, validation before an
// automation can go live, and walking from one step to the next.

import { unknownPlaceholders } from "./templates";

export type BranchCondition = "has_replied" | "has_commitment" | "balance_over" | "commitment_broken";

export const BRANCH_LABELS: Record<BranchCondition, string> = {
  has_replied: "Has replied?",
  has_commitment: "Has an active commitment?",
  balance_over: "Balance over €…?",
  commitment_broken: "Has a broken commitment?",
};

export type StepData =
  | { kind: "start" }
  | { kind: "end" }
  | { kind: "email"; templateId: string; subject: string; body: string }
  | { kind: "wait"; minutes: number }
  | { kind: "branch"; condition: BranchCondition; amountEuros?: number };

export type FlowNode = { id: string; type?: string; position: { x: number; y: number }; data: StepData };
export type FlowEdge = { id: string; source: string; target: string; sourceHandle?: string | null };
export type FlowGraph = { nodes: FlowNode[]; edges: FlowEdge[] };

export type FlowIssue = { nodeId?: string; message: string };

const describe = (n: FlowNode) => {
  switch (n.data.kind) {
    case "email": return `Send email "${n.data.subject || "untitled"}"`;
    case "wait": return `Wait ${n.data.minutes} min`;
    case "branch": return BRANCH_LABELS[n.data.condition] ?? "Branch";
    default: return n.data.kind === "start" ? "Start" : "End";
  }
};

export function validateFlow(graph: FlowGraph): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const { nodes, edges } = graph;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const starts = nodes.filter((n) => n.data.kind === "start");
  const ends = nodes.filter((n) => n.data.kind === "end");
  if (starts.length !== 1) issues.push({ message: `There must be exactly one Start (found ${starts.length})` });
  if (ends.length < 1) issues.push({ message: "Add an End step" });
  if (!nodes.some((n) => n.data.kind === "email")) issues.push({ message: "Add at least one Send email step" });

  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) issues.push({ message: "A connection points at a step that no longer exists" });
  }
  const out = (id: string, handle?: string) =>
    edges.filter((e) => e.source === id && (handle === undefined || (e.sourceHandle ?? null) === handle));

  for (const n of nodes) {
    const label = describe(n);
    const d = n.data;
    if (d.kind === "end") {
      if (out(n.id).length) issues.push({ nodeId: n.id, message: "End can't lead anywhere" });
    } else if (d.kind === "branch") {
      for (const handle of ["yes", "no"]) {
        const c = out(n.id, handle).length;
        if (c === 0) issues.push({ nodeId: n.id, message: `"${label}": connect the ${handle.toUpperCase()} exit` });
        if (c > 1) issues.push({ nodeId: n.id, message: `"${label}": the ${handle.toUpperCase()} exit goes to more than one step` });
      }
      if (d.condition === "balance_over" && !(Number(d.amountEuros) > 0)) {
        issues.push({ nodeId: n.id, message: `"${label}": set the amount to compare the balance with` });
      }
    } else {
      const c = out(n.id).length;
      if (c === 0) issues.push({ nodeId: n.id, message: `"${label}" is a dead end: connect it to the next step` });
      if (c > 1) issues.push({ nodeId: n.id, message: `"${label}" leads to more than one step; use a Branch to split` });
    }
    if (d.kind !== "start" && !edges.some((e) => e.target === n.id)) {
      issues.push({ nodeId: n.id, message: `"${label}" isn't connected from anything` });
    }
    if (d.kind === "email") {
      if (!d.subject.trim()) issues.push({ nodeId: n.id, message: `"${label}": the subject is empty` });
      if (!d.body.trim()) issues.push({ nodeId: n.id, message: `"${label}": the message is empty` });
      const unknown = unknownPlaceholders(`${d.subject}\n${d.body}`);
      if (unknown.length) issues.push({ nodeId: n.id, message: `"${label}": unknown placeholder ${unknown.map((u) => `{{${u}}}`).join(", ")}` });
    }
    if (d.kind === "wait" && !(Number.isInteger(d.minutes) && d.minutes > 0)) {
      issues.push({ nodeId: n.id, message: `"${label}": wait a whole number of minutes, more than 0` });
    }
  }

  if (starts.length === 1) {
    // Everything reachable from Start, and no loops: an owner only ever moves
    // forward, so they can't be emailed by the same step twice.
    const reachable = new Set<string>();
    const stack = [starts[0].id];
    while (stack.length) {
      const id = stack.pop()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      for (const e of out(id)) stack.push(e.target);
    }
    for (const n of nodes) {
      if (!reachable.has(n.id) && n.data.kind !== "start") {
        issues.push({ nodeId: n.id, message: `"${describe(n)}" can't be reached from Start` });
      }
    }
    if (hasCycle(nodes, edges)) issues.push({ message: "The flow loops back on itself; automations must always move forward to an End" });
  }

  // De-duplicate identical messages (e.g. reached + unconnected on one node).
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.nodeId ?? ""}:${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function hasCycle(nodes: FlowNode[], edges: FlowEdge[]): boolean {
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const e of edges.filter((x) => x.source === id)) if (visit(e.target)) return true;
    state.set(id, 2);
    return false;
  };
  return nodes.some((n) => visit(n.id));
}

export function startNode(graph: FlowGraph): FlowNode | undefined {
  return graph.nodes.find((n) => n.data.kind === "start");
}

/** The step after `nodeId`; for a Branch pass "yes" or "no". */
export function nextNode(graph: FlowGraph, nodeId: string, handle?: "yes" | "no"): FlowNode | undefined {
  const edge = graph.edges.find(
    (e) => e.source === nodeId && (handle ? e.sourceHandle === handle : true),
  );
  return edge ? graph.nodes.find((n) => n.id === edge.target) : undefined;
}

export function describeNode(n: FlowNode | undefined): string {
  return n ? describe(n) : "Unknown step";
}
