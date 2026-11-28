"use client";

import Link from "next/link";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

import type { Detail } from "./owner-view";

export function OwnerAutomations({ detail, reload }: { detail: Detail; reload: () => Promise<void> }) {
  if (!detail.enrollments.length) {
    return <p className="text-sm text-muted-foreground">Not in any automation. Add owners from the <Link className="underline" href="/automations">Automations</Link> page.</p>;
  }
  async function remove(id: number) {
    await api(`/api/enrollments/${id}/cancel`, { body: {} }).catch((e) => toast.error(e.message));
    await reload();
  }
  return (
    <div className="flex flex-col gap-3">
      {detail.owner.automation_paused && (
        <p className="text-sm text-muted-foreground">
          Automated emails are paused for this owner{detail.owner.paused_reason === "replied" ? " because they replied" : ""}. Use Resume automation at the top when you&apos;re ready.
        </p>
      )}
      {detail.enrollments.map((e) => (
        <Card key={e.id}>
          <CardHeader className="flex flex-row items-start justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Link className="hover:underline" href={`/automations/${e.automation_id}`}>{e.name}</Link>
                <Badge variant={e.status === "active" ? (e.held_reason ? "outline" : "default") : "secondary"}>{e.status === "active" && e.held_reason ? "held" : e.status}</Badge>
              </CardTitle>
              <CardDescription>
                Started {formatDateTime(e.started_at)}
                {e.status === "active" ? ` · now at: ${e.current_step}` : ` · ${e.exit_reason ?? ""}`}
                {e.wait_until && ` · until ${formatDateTime(e.wait_until)}`}
              </CardDescription>
              {e.held_reason && <p className="mt-1 text-sm text-amber-700 dark:text-amber-400">Held back: {e.held_reason}</p>}
            </div>
            {e.status === "active" && <Button size="sm" variant="ghost" onClick={() => void remove(e.id)}>Remove</Button>}
          </CardHeader>
          <CardContent>
            <ol className="flex flex-col gap-1 text-sm">
              {e.steps.map((s) => (
                <li key={`${s.node_id}`} className="flex gap-3">
                  <span className="w-28 shrink-0 text-xs text-muted-foreground">{formatDateTime(s.at)}</span>
                  <span className="font-medium">{s.label}</span>
                  <span className="text-muted-foreground">
                    {s.kind === "branch" ? (s.outcome === "yes" ? "→ Yes" : "→ No") : s.kind === "email" ? `${s.outcome}${s.message_status ? ` (${s.message_status})` : ""}` : s.outcome}
                  </span>
                </li>
              ))}
              {!e.steps.length && <li className="text-muted-foreground">No steps yet.</li>}
            </ol>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
