import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { nextNode, validateFlow, type FlowEdge, type FlowGraph, type FlowNode, type StepData } from "./flow";

const node = (id: string, data: StepData): FlowNode => ({ id, position: { x: 0, y: 0 }, data });
const edge = (source: string, target: string, sourceHandle?: string): FlowEdge => ({ id: `${source}-${sourceHandle ?? ""}-${target}`, source, target, sourceHandle });
const email = (subject = "Reminder: {{balance}}"): StepData => ({ kind: "email", templateId: "t", subject, body: "Dear {{owner_first_name}}" });

const good = (): FlowGraph => ({
  nodes: [
    node("start", { kind: "start" }),
    node("e1", email()),
    node("w", { kind: "wait", minutes: 5 }),
    node("b", { kind: "branch", condition: "has_replied" }),
    node("e2", email("Final reminder")),
    node("end", { kind: "end" }),
  ],
  edges: [edge("start", "e1"), edge("e1", "w"), edge("w", "b"), edge("b", "end", "yes"), edge("b", "e2", "no"), edge("e2", "end")],
});

describe("validateFlow", () => {
  it("accepts a connected flow", () => {
    assert.deepEqual(validateFlow(good()), []);
  });
  it("reports a dead end", () => {
    const g = good();
    g.edges = g.edges.filter((e) => e.source !== "e2");
    assert.ok(validateFlow(g).some((i) => i.nodeId === "e2" && /dead end/.test(i.message)));
  });
  it("needs both exits of a Branch", () => {
    const g = good();
    g.edges = g.edges.filter((e) => e.sourceHandle !== "no");
    const issues = validateFlow(g);
    assert.ok(issues.some((i) => i.nodeId === "b" && /NO exit/.test(i.message)));
    assert.ok(issues.some((i) => i.nodeId === "e2" && /isn't connected/.test(i.message)));
  });
  it("rejects loops so nobody gets the same step twice", () => {
    const g = good();
    g.edges = g.edges.map((e) => (e.source === "e2" ? edge("e2", "w") : e));
    assert.ok(validateFlow(g).some((i) => /loops/.test(i.message)));
  });
  it("needs exactly one Start, an End and an email", () => {
    assert.ok(validateFlow({ nodes: [], edges: [] }).length >= 3);
    const g = good();
    g.nodes.push(node("start2", { kind: "start" }));
    assert.ok(validateFlow(g).some((i) => /exactly one Start/.test(i.message)));
  });
  it("checks step settings", () => {
    const g = good();
    g.nodes = g.nodes.map((n) => (n.id === "w" ? node("w", { kind: "wait", minutes: 0 }) : n.id === "e1" ? node("e1", email("Hi {{owner_nickname}}")) : n));
    const messages = validateFlow(g).map((i) => i.message).join("\n");
    assert.match(messages, /whole number of minutes/);
    assert.match(messages, /unknown placeholder \{\{owner_nickname\}\}/);
  });
  it("needs an amount for 'Balance over'", () => {
    const g = good();
    g.nodes = g.nodes.map((n) => (n.id === "b" ? node("b", { kind: "branch", condition: "balance_over" }) : n));
    assert.ok(validateFlow(g).some((i) => /amount/.test(i.message)));
  });
});

describe("nextNode", () => {
  it("follows the YES and NO exits", () => {
    assert.equal(nextNode(good(), "b", "yes")?.id, "end");
    assert.equal(nextNode(good(), "b", "no")?.id, "e2");
    assert.equal(nextNode(good(), "start")?.id, "e1");
  });
});
