import type { FlowGraph } from "./flow";

/** A new automation starts with Start and End on the canvas, unconnected. */
export function defaultGraph(): FlowGraph {
  return {
    nodes: [
      { id: "start", type: "step", position: { x: 0, y: 0 }, data: { kind: "start" } },
      { id: "end", type: "step", position: { x: 0, y: 480 }, data: { kind: "end" } },
    ],
    edges: [],
  };
}
