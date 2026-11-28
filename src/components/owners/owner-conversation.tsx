"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { BanIcon, CopyIcon, EyeIcon, PlusIcon, RotateCwIcon, SendIcon } from "lucide-react";

import { NativeSelect } from "@/components/native-select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { stripQuotedReply } from "@/domain/replies";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import type { Detail } from "./owner-view";

type Template = { id: string; subject: string; body: string; placeholders: string[] };
type Message = Detail["messages"][number];

const SOURCE_LABEL: Record<string, string> = { manual: "Staff", automation: "Automation", commitment: "Commitment confirmation", reply: "Owner" };

export function OwnerConversation({ detail, reload }: { detail: Detail; reload: () => Promise<void> }) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [threadId, setThreadId] = useState<number | "new" | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [clientId, setClientId] = useState<number | null>(detail.balances[0]?.clientId ?? null);
  const [recipients, setRecipients] = useState<number[]>([detail.owner.id]);
  const [preview, setPreview] = useState<{ subject: string; body: string; unfilled: string[] } | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    void api<{ templates: Template[] }>("/api/templates").then((d) => setTemplates(d.templates));
  }, []);

  // Default: the thread with the newest message.
  const threads = useMemo(() => {
    const last = (id: number) => detail.messages.filter((m) => m.thread_id === id).at(-1)?.at ?? "";
    return [...detail.threads].sort((a, b) => last(b.id).localeCompare(last(a.id)));
  }, [detail.threads, detail.messages]);
  const selected = threadId ?? threads[0]?.id ?? "new";
  const thread = typeof selected === "number" ? detail.threads.find((t) => t.id === selected) : undefined;
  const messages = detail.messages.filter((m) => m.thread_id === selected);

  const owner = detail.owner;
  const possible = [
    { id: owner.id, full_name: owner.full_name, email: owner.email, do_not_contact: owner.do_not_contact, self: true },
    ...detail.jointOwners.map((j) => ({ ...j, self: false })),
  ];

  function applyTemplate(id: string) {
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    setSubject(t.subject);
    setBody(t.body);
    setPreview(null);
  }

  async function showPreview() {
    try {
      setPreview(await api(`/api/owners/${owner.id}/render`, { body: { subject: thread ? `Re: ${thread.subject}` : subject, body, clientId } }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function send() {
    // Rule 4: a note saying the owner died or sold changes what staff do too.
    if (owner.deceased && !window.confirm("This owner is recorded as deceased. Send only if you're writing to the estate. Send anyway?")) return;
    if (owner.sold_note && !window.confirm(`The export says: "${owner.sold_note}". Send anyway?`)) return;
    setSending(true);
    try {
      const { results } = await api<{ results: { name: string; status?: string; error?: string }[] }>(`/api/owners/${owner.id}/messages`, {
        body: { recipientIds: recipients, threadId: thread?.id ?? null, clientId, subject: thread ? `Re: ${thread.subject}` : subject, body },
      });
      for (const r of results) {
        if (r.error) toast.error(`${r.name}: ${r.error}`);
        else toast.success(`Sent to ${r.name}`);
      }
      if (results.some((r) => !r.error)) {
        setBody("");
        setPreview(null);
        if (!thread) setSubject("");
      }
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function retry(id: number) {
    try {
      const { message } = await api<{ message: { status: string; last_error: string | null } }>(`/api/messages/${id}/retry`, { body: {} });
      if (message.status === "sent") toast.success("Sent");
      else if (message.status === "failed") toast.error(`Still failing: ${message.last_error}`);
      else toast.info("Handed back to the automation to retry");
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="grid min-h-[520px] gap-4 md:grid-cols-[240px_1fr]">
      <aside className="flex flex-col gap-1 rounded-xl border p-2">
        <Button variant={selected === "new" ? "secondary" : "ghost"} size="sm" className="justify-start" onClick={() => { setThreadId("new"); setSubject(""); }}>
          <PlusIcon /> New message
        </Button>
        {threads.map((t) => {
          const ms = detail.messages.filter((m) => m.thread_id === t.id);
          const unread = ms.some((m) => m.direction === "in" && !m.read_at);
          return (
            <button
              key={t.id}
              onClick={() => setThreadId(t.id)}
              className={cn("rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted", selected === t.id && "bg-muted")}
            >
              <span className={cn("line-clamp-2", unread && "font-semibold")}>{unread && "● "}{t.subject}</span>
              <span className="text-xs text-muted-foreground">{ms.length} message{ms.length === 1 ? "" : "s"} · {formatDateTime(ms.at(-1)?.at)}</span>
            </button>
          );
        })}
      </aside>

      <section className="flex min-w-0 flex-col rounded-xl border">
        <header className="border-b px-4 py-2.5 text-sm font-medium">{thread ? thread.subject : "New message"}</header>
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
          {messages.map((m) => <Bubble key={m.id} m={m} onRetry={() => void retry(m.id)} />)}
          {!messages.length && <p className="text-sm text-muted-foreground">{thread ? "No messages." : "Write a new email below, or start from a template."}</p>}
        </div>

        <footer className="flex flex-col gap-2 border-t p-3">
          {owner.do_not_contact ? (
            <Alert variant="destructive"><BanIcon /><AlertDescription>Do not contact: no email can be sent to this owner, by hand or automation.</AlertDescription></Alert>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect className="w-auto" defaultValue="" onChange={(e) => { applyTemplate(e.target.value); e.target.value = ""; }} aria-label="Start from a template">
                  <option value="">Start from a template…</option>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.id}</option>)}
                </NativeSelect>
                {detail.balances.length > 1 && (
                  <NativeSelect className="w-auto" value={clientId ?? ""} onChange={(e) => setClientId(Number(e.target.value))} aria-label="About which client">
                    {detail.balances.map((b) => <option key={b.clientId} value={b.clientId}>About: {b.client}</option>)}
                  </NativeSelect>
                )}
              </div>
              {possible.length > 1 && (
                <div className="flex flex-wrap gap-3 text-sm">
                  <span className="text-muted-foreground">To:</span>
                  {possible.map((p) => {
                    const blocked = p.do_not_contact ? "do not contact" : !p.email ? "no email" : null;
                    return (
                      <label key={p.id} className={cn("flex items-center gap-1.5", blocked && "text-muted-foreground")}>
                        <Checkbox
                          disabled={!!blocked}
                          checked={recipients.includes(p.id) && !blocked}
                          onCheckedChange={(v) => setRecipients(v ? [...recipients, p.id] : recipients.filter((id) => id !== p.id))}
                        />
                        {p.full_name}{blocked && ` (${blocked})`}
                      </label>
                    );
                  })}
                  <span className="text-xs text-muted-foreground">Each joint owner gets their own copy; their reply lands on their own page.</span>
                </div>
              )}
              {!thread && <Input placeholder="Subject" value={subject} onChange={(e) => { setSubject(e.target.value); setPreview(null); }} />}
              <Textarea rows={5} placeholder="Message… placeholders like {{owner_first_name}} are filled in for each recipient" value={body} onChange={(e) => { setBody(e.target.value); setPreview(null); }} />
              {preview && (
                <div className="rounded-lg bg-muted p-3 text-sm">
                  <p className="font-medium">{preview.subject}</p>
                  <pre className="mt-1 font-sans whitespace-pre-wrap">{preview.body}</pre>
                  {preview.unfilled.length > 0 && <p className="mt-2 text-destructive">Can&apos;t fill: {preview.unfilled.join(", ")}</p>}
                </div>
              )}
              <div className="flex items-center gap-2">
                <Button variant="outline" onClick={() => void showPreview()} disabled={!body.trim()}><EyeIcon /> Preview for {owner.full_name.split(" ")[0]}</Button>
                <Button onClick={() => void send()} disabled={sending || !body.trim() || (!thread && !subject.trim()) || !recipients.length}><SendIcon /> {sending ? "Sending…" : "Send"}</Button>
                {!owner.email && <span className="text-sm text-destructive">This owner has no usable email.</span>}
              </div>
            </>
          )}
        </footer>
      </section>
    </div>
  );
}

function Bubble({ m, onRetry }: { m: Message; onRetry: () => void }) {
  const inbound = m.direction === "in";
  const [full, setFull] = useState(false);
  const text = inbound && !full ? stripQuotedReply(m.body) : m.body;
  const command = m.reply_address
    ? `npm run email:simulate-reply -- --to ${m.reply_address} --text "Thanks, I can pay on Friday"`
    : null;
  return (
    <div className={cn("flex max-w-[85%] flex-col gap-1", inbound ? "self-start" : "self-end items-end")}>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{SOURCE_LABEL[m.source] ?? m.source}</span>
        {!inbound && m.to_email && <span>to {m.to_email}</span>}
        <span>{formatDateTime(m.at)}</span>
        {!inbound && <StatusBadge status={m.status} />}
      </div>
      <div className={cn("rounded-2xl px-3.5 py-2.5 text-sm", inbound ? "rounded-tl-sm bg-muted" : "rounded-tr-sm bg-primary text-primary-foreground")}>
        <pre className="font-sans whitespace-pre-wrap">{text}</pre>
        {inbound && stripQuotedReply(m.body) !== m.body.trim() && (
          <button className="mt-1 text-xs underline opacity-70" onClick={() => setFull(!full)}>{full ? "Hide quoted text" : "Show quoted text"}</button>
        )}
      </div>
      {!inbound && (m.status === "failed" || (m.status === "cancelled" && m.last_error)) && (
        <div className="flex items-center gap-2 text-xs text-destructive">
          {m.last_error}
          {m.status === "failed" && <Button size="xs" variant="outline" onClick={onRetry}><RotateCwIcon /> Retry</Button>}
        </div>
      )}
      {!inbound && m.status === "queued" && m.last_error && <p className="text-xs text-muted-foreground">{m.last_error}</p>}
      {!inbound && m.status === "sent" && command && process.env.NODE_ENV !== "production" && (
        <button
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          title={command}
          onClick={() => void navigator.clipboard.writeText(command).then(() => toast.success("Command copied: run it in a terminal to simulate a reply"))}
        >
          <CopyIcon className="size-3" /> Copy simulate-reply command
        </button>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const variant = status === "sent" ? "secondary" : status === "failed" ? "destructive" : "outline";
  const label = status === "queued" ? "sending…" : status === "sending" ? "sending…" : status;
  return <Badge variant={variant}>{label}</Badge>;
}
