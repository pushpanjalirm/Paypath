"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { ClockIcon, FlagIcon, GitBranchIcon, MailIcon, PlayIcon } from "lucide-react";

import { BRANCH_LABELS, type StepData } from "@/domain/flow";
import { cn } from "@/lib/utils";

export type StepNodeData = StepData & { issues?: number; activeCount?: number };
export type StepFlowNode = Node<StepNodeData, "step">;

const ICONS = { start: PlayIcon, end: FlagIcon, email: MailIcon, wait: ClockIcon, branch: GitBranchIcon };
const TITLES = { start: "Start", end: "End", email: "Send email", wait: "Wait", branch: "Branch" };

export function stepSummary(d: StepData): string {
  switch (d.kind) {
    case "email": return d.subject || "No subject yet";
    case "wait": return `${d.minutes} minute${d.minutes === 1 ? "" : "s"}`;
    case "branch": return d.condition === "balance_over" ? `Balance over €${d.amountEuros ?? "?"}?` : BRANCH_LABELS[d.condition];
    case "start": return "Owners enter here";
    case "end": return "Owners leave here";
  }
}

export function StepNode({ data, selected }: NodeProps<StepFlowNode>) {
  const Icon = ICONS[data.kind];
  return (
    <div
      className={cn(
        "w-56 rounded-xl border bg-card px-3 py-2.5 text-card-foreground shadow-sm",
        selected && "ring-2 ring-primary",
        !!data.issues && "border-destructive",
        (data.kind === "start" || data.kind === "end") && "w-40 rounded-full text-center",
      )}
    >
      {data.kind !== "start" && <Handle type="target" position={Position.Top} />}
      <div className={cn("flex items-center gap-2 text-sm font-medium", (data.kind === "start" || data.kind === "end") && "justify-center")}>
        <Icon className="size-4 text-muted-foreground" />
        {TITLES[data.kind]}
        {!!data.activeCount && <span className="ml-auto rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{data.activeCount}</span>}
      </div>
      <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{stepSummary(data)}</p>
      {data.kind === "branch" ? (
        <>
          <Handle type="source" position={Position.Bottom} id="yes" style={{ left: "28%" }} />
          <Handle type="source" position={Position.Bottom} id="no" style={{ left: "72%" }} />
          <div className="mt-1 flex justify-between px-6 text-[10px] font-semibold text-muted-foreground"><span>YES</span><span>NO</span></div>
        </>
      ) : data.kind !== "end" ? (
        <Handle type="source" position={Position.Bottom} />
      ) : null}
    </div>
  );
}
