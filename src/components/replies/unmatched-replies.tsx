"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { stripQuotedReply } from "@/domain/replies";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

type Reply = { id: number; from_email: string; to_email: string; subject: string; body: string; at: string };

export function UnmatchedReplies() {
  const [replies, setReplies] = useState<Reply[] | null>(null);
  const [owners, setOwners] = useState<{ id: number; full_name: string; email: string | null }[]>([]);
  const [choice, setChoice] = useState<Record<number, number>>({});

  const load = () => api<{ replies: Reply[] }>("/api/replies").then((d) => setReplies(d.replies));
  useEffect(() => {
    void load();
    void api<{ owners: { id: number; full_name: string; email: string | null }[] }>("/api/owners").then((d) => setOwners(d.owners));
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, []);

  async function attach(id: number) {
    try {
      await api(`/api/replies/${id}/attach`, { body: { ownerId: choice[id] } });
      toast.success("Attached: it's now in their conversation, and their automations are paused");
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  if (!replies) return <p className="text-muted-foreground">Loading…</p>;
  if (!replies.length) return <p className="text-muted-foreground">No unmatched replies. Every reply has been matched to an owner.</p>;
  return (
    <div className="flex flex-col gap-3">
      {replies.map((r) => (
        <Card key={r.id}>
          <CardHeader>
            <CardTitle>{r.subject}</CardTitle>
            <CardDescription>From {r.from_email} to {r.to_email} · {formatDateTime(r.at)}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <pre className="rounded-lg bg-muted p-3 font-sans text-sm whitespace-pre-wrap">{stripQuotedReply(r.body)}</pre>
            <div className="flex gap-2">
              <NativeSelect value={choice[r.id] ?? ""} onChange={(e) => setChoice({ ...choice, [r.id]: Number(e.target.value) })} aria-label="Owner">
                <option value="">Attach to owner…</option>
                {owners.map((o) => <option key={o.id} value={o.id}>{o.full_name}{o.email ? ` (${o.email})` : ""}</option>)}
              </NativeSelect>
              <Button onClick={() => void attach(r.id)} disabled={!choice[r.id]}>Attach</Button>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
