"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { MessageSquareIcon, SearchIcon } from "lucide-react";

import { NativeSelect } from "@/components/native-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { decimalToCents } from "@/domain/parse";
import { api } from "@/lib/api";
import { formatCents, formatDateTime, formatPhone } from "@/lib/format";
import type { Serialized } from "@/lib/serialized";
import type { OwnerListRow } from "@/server/owners";

import { STATUS_LABELS, StatusBadges, statusKeys, type StatusKey } from "./status-badges";

type Row = Serialized<OwnerListRow>;
type Sort = "name" | "balance" | "last_message";

export function OwnersTable() {
  const router = useRouter();
  const [owners, setOwners] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("balance");
  const [status, setStatus] = useState<StatusKey | "">("");
  const [contact, setContact] = useState<"" | "no_email" | "no_phone">("");

  useEffect(() => {
    const load = () => api<{ owners: Row[] }>("/api/owners").then((d) => setOwners(d.owners)).catch((e) => setError(e.message));
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, []);

  const rows = useMemo(() => {
    if (!owners) return [];
    const q = search.trim().toLowerCase();
    return owners
      .map((o) => ({ ...o, keys: statusKeys(o), cents: decimalToCents(o.balance) }))
      .filter((o) =>
        !q ||
        [o.full_name, o.email ?? "", o.phone ?? "", ...o.units, ...o.developments].some((v) => v.toLowerCase().includes(q)))
      .filter((o) => !status || o.keys.includes(status))
      .filter((o) => (contact === "no_email" ? !o.email : contact === "no_phone" ? !o.phone : true))
      .sort((a, b) =>
        sort === "balance" ? b.cents - a.cents
          : sort === "last_message" ? (b.last_message_at ?? "").localeCompare(a.last_message_at ?? "")
            : a.full_name.localeCompare(b.full_name));
  }, [owners, search, sort, status, contact]);

  if (error) return <p className="text-destructive">{error}</p>;
  if (!owners) return <p className="text-muted-foreground">Loading…</p>;
  if (!owners.length) {
    return (
      <div className="rounded-xl border p-10 text-center">
        <p className="font-medium">No owners yet</p>
        <p className="mt-1 text-sm text-muted-foreground">Import the agent&apos;s export to get started.</p>
        <Button className="mt-4" asChild><Link href="/import">Import a file</Link></Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <SearchIcon className="absolute top-2 left-2 size-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search name, email, unit…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <NativeSelect className="w-auto" value={status} onChange={(e) => setStatus(e.target.value as StatusKey | "")} aria-label="Filter by status">
          <option value="">Any status</option>
          {Object.entries(STATUS_LABELS).filter(([k]) => k !== "no_email").map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </NativeSelect>
        <NativeSelect className="w-auto" value={contact} onChange={(e) => setContact(e.target.value as typeof contact)} aria-label="Filter by contact details">
          <option value="">Any contact details</option>
          <option value="no_email">Missing email</option>
          <option value="no_phone">Missing phone</option>
        </NativeSelect>
        <NativeSelect className="w-auto" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
          <option value="balance">Sort: balance (highest first)</option>
          <option value="last_message">Sort: last message (newest first)</option>
          <option value="name">Sort: name</option>
        </NativeSelect>
        <span className="ml-auto text-sm text-muted-foreground">{rows.length} of {owners.length} owners</span>
      </div>

      <div className="rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Owner</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Developments / units</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead>Last message</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((o) => (
              <TableRow key={o.id} className="cursor-pointer" onClick={() => router.push(`/owners/${o.id}`)}>
                <TableCell className="font-medium">
                  <Link href={`/owners/${o.id}`} onClick={(e) => e.stopPropagation()} className="hover:underline">{o.full_name}</Link>
                  {o.unread > 0 && <Badge className="ml-2"><MessageSquareIcon /> {o.unread} new</Badge>}
                </TableCell>
                <TableCell className={`text-right tabular-nums ${o.cents > 0 ? "" : "text-muted-foreground"}`}>{formatCents(o.cents)}</TableCell>
                <TableCell><StatusBadges keys={o.keys} pausedReason={o.paused_reason} /></TableCell>
                <TableCell className="text-xs">
                  <div>{o.developments.join(", ") || <span className="text-muted-foreground">No current units</span>}</div>
                  <div className="text-muted-foreground">{o.units.join(", ")}</div>
                </TableCell>
                <TableCell className="text-xs">{o.email ?? <span className="text-destructive">none</span>}</TableCell>
                <TableCell className="text-xs whitespace-nowrap">{formatPhone(o.phone)}</TableCell>
                <TableCell className="text-xs whitespace-nowrap">
                  {formatDateTime(o.last_message_at)}
                  {o.last_reply_at && o.last_reply_at === o.last_message_at && <span className="block text-muted-foreground">from owner</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
