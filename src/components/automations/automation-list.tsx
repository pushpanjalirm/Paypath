"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { NativeSelect } from "@/components/native-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";

type Row = { id: number; name: string; status: string; client: string | null; active_owners: number; held_owners: number };

export function AutomationList() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [clients, setClients] = useState<{ id: number; name: string }[]>([]);
  const [name, setName] = useState("");
  const [clientId, setClientId] = useState<number | null>(null);

  useEffect(() => {
    void api<{ automations: Row[] }>("/api/automations").then((d) => setRows(d.automations));
    void api<{ clients: { id: number; name: string }[] }>("/api/clients").then((d) => {
      setClients(d.clients);
      setClientId(d.clients[0]?.id ?? null);
    });
  }, []);

  async function create() {
    try {
      const { id } = await api<{ id: number }>("/api/automations", { body: { name, clientId } });
      router.push(`/automations/${id}`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader><CardTitle>New automation</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Input className="max-w-xs" placeholder="e.g. Overdue service charge" value={name} onChange={(e) => setName(e.target.value)} />
          <NativeSelect className="w-auto" value={clientId ?? ""} onChange={(e) => setClientId(Number(e.target.value) || null)} aria-label="Client">
            {!clients.length && <option value="">Import owners first</option>}
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </NativeSelect>
          <Button onClick={() => void create()} disabled={!name.trim()}>Create and design</Button>
        </CardContent>
      </Card>

      <div className="flex flex-col gap-2">
        {rows?.map((r) => (
          <Link key={r.id} href={`/automations/${r.id}`} className="flex items-center gap-3 rounded-xl border p-4 hover:bg-muted/50">
            <span className="font-medium">{r.name}</span>
            <Badge variant={r.status === "active" ? "default" : "secondary"}>{r.status === "active" ? "On" : r.status}</Badge>
            <span className="text-sm text-muted-foreground">{r.client ?? "No client"}</span>
            <span className="ml-auto text-sm text-muted-foreground">{r.active_owners} owners in it{r.held_owners ? ` · ${r.held_owners} held back` : ""}</span>
          </Link>
        ))}
        {rows && !rows.length && <p className="text-sm text-muted-foreground">No automations yet.</p>}
      </div>
    </div>
  );
}
