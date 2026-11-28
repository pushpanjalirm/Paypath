"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { decimalToCents } from "@/domain/parse";
import { stripQuotedReply } from "@/domain/replies";
import { api } from "@/lib/api";
import { formatCents, formatDateTime } from "@/lib/format";

type Data = {
  replies: { id: number; owner_id: number; full_name: string; subject: string; body: string; at: string }[];
  broken: { id: number; owner_id: number; full_name: string; client: string; broken_at: string }[];
  held: { id: number; owner_id: number; full_name: string; automation: string; held_reason: string }[];
  failed: { id: number; owner_id: number; full_name: string; subject: string; last_error: string }[];
  unmatched: number;
  totals: { charged: string; paid: string; outstanding: string };
};

export function Dashboard() {
  const [data, setData] = useState<Data | null>(null);
  useEffect(() => {
    const load = () => api<Data>("/api/dashboard").then(setData).catch(() => {});
    void load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  if (!data) return <p className="text-muted-foreground">Loading…</p>;
  const charged = decimalToCents(data.totals.charged);
  const paid = decimalToCents(data.totals.paid);
  const pct = charged > 0 ? Math.round((paid / charged) * 100) : 0;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <Card size="sm"><CardHeader><CardDescription>Outstanding</CardDescription><CardTitle className="text-xl tabular-nums">{formatCents(decimalToCents(data.totals.outstanding))}</CardTitle></CardHeader></Card>
        <Card size="sm"><CardHeader><CardDescription>Collected</CardDescription><CardTitle className="text-xl tabular-nums">{formatCents(paid)} <span className="text-sm font-normal text-muted-foreground">of {formatCents(charged)} ({pct}%)</span></CardTitle></CardHeader>
          <CardContent><div className="h-2 rounded-full bg-muted"><div className="h-2 rounded-full bg-primary" style={{ width: `${pct}%` }} /></div></CardContent></Card>
        <Card size="sm"><CardHeader><CardDescription>Unmatched replies</CardDescription><CardTitle className="text-xl">{data.unmatched > 0 ? <Link className="underline" href="/replies">{data.unmatched} to attach</Link> : "None"}</CardTitle></CardHeader></Card>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <List title="New replies" empty="No unread replies." items={data.replies.map((r) => ({ key: r.id, href: `/owners/${r.owner_id}`, title: r.full_name, meta: formatDateTime(r.at), text: stripQuotedReply(r.body).slice(0, 140) }))} />
        <List title="Broken commitments" empty="None." items={data.broken.map((b) => ({ key: b.id, href: `/owners/${b.owner_id}`, title: b.full_name, meta: b.client, text: `Broken ${formatDateTime(b.broken_at)}: chase again` }))} />
        <List title="Held back from automations" empty="Nobody is held back." items={data.held.map((h) => ({ key: h.id, href: `/owners/${h.owner_id}`, title: h.full_name, meta: h.automation, text: h.held_reason }))} />
        <List title="Failed emails" empty="No failed sends." items={data.failed.map((f) => ({ key: f.id, href: `/owners/${f.owner_id}`, title: f.full_name, meta: f.subject, text: f.last_error }))} />
      </div>
    </div>
  );
}

function List({ title, empty, items }: { title: string; empty: string; items: { key: number; href: string; title: string; meta: string; text: string }[] }) {
  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2">{title} {items.length > 0 && <Badge variant="secondary">{items.length}</Badge>}</CardTitle></CardHeader>
      <CardContent>
        {items.length ? (
          <ul className="flex flex-col divide-y">
            {items.map((i) => (
              <li key={i.key} className="py-2 text-sm">
                <Link href={i.href} className="font-medium hover:underline">{i.title}</Link> <span className="text-xs text-muted-foreground">{i.meta}</span>
                <p className="line-clamp-2 text-muted-foreground">{i.text}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">{empty}</p>}
      </CardContent>
    </Card>
  );
}
