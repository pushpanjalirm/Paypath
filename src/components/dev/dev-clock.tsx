"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { irishLocalToInstant } from "@/domain/time";
import { api } from "@/lib/api";

type Clock = { now: string; irishDate: string; withinContactHours: boolean; dayMinutes: number; frozen: boolean; source: string };

const irish = new Intl.DateTimeFormat("en-IE", { timeZone: "Europe/Dublin", weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function DevClock() {
  const [clock, setClock] = useState<Clock | null>(null);
  const [at, setAt] = useState("");
  const [dayMinutes, setDayMinutes] = useState("1440");

  const load = async () => {
    const c = await api<Clock>("/api/clock");
    setClock(c);
    return c;
  };
  useEffect(() => {
    void load().then((c) => setDayMinutes(String(c.dayMinutes)));
    const t = setInterval(() => void load(), 1000);
    return () => clearInterval(t);
  }, []);

  async function set(body: Record<string, unknown>, message: string) {
    try {
      await api("/api/clock", { body });
      toast.success(message);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  if (!clock) return <p className="text-muted-foreground">Loading…</p>;
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardDescription>App time (Irish)</CardDescription>
          <CardTitle className="text-2xl">{irish.format(new Date(clock.now))}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Badge variant={clock.withinContactHours ? "default" : "outline"}>{clock.withinContactHours ? "Inside contact hours" : "Outside contact hours"}</Badge>
          <Badge variant="secondary">A day lasts {clock.dayMinutes} real minutes</Badge>
          {clock.frozen && <Badge variant="destructive">Frozen</Badge>}
          <Badge variant="outline">From {clock.source === "env" ? "environment variables" : "this page"}</Badge>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Set the time</CardTitle><CardDescription>Entered as Irish local time.</CardDescription></CardHeader>
        <CardContent className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1">
            <Label htmlFor="at">App time</Label>
            <Input id="at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
          </div>
          <Button onClick={() => void set({ appNow: irishLocalToIso(at) }, "Clock set")} disabled={!at}>Set</Button>
          <Button variant="outline" onClick={() => void set({ frozen: !clock.frozen }, clock.frozen ? "Clock running" : "Clock frozen")}>{clock.frozen ? "Unfreeze" : "Freeze"}</Button>
          {[[60, "+1 hour"], [60 * 12, "+12 hours"], [60 * 24, "+1 day"], [60 * 24 * 3, "+3 days"]].map(([m, label]) => (
            <Button key={label} variant="outline" onClick={() => void set({ advanceMinutes: m }, `Advanced ${label}`)}>{label}</Button>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Speed</CardTitle><CardDescription>1440 = real time. 5 = a day lasts 5 real minutes, so Waits, contact hours and the one-email-per-day limit all move 288× faster.</CardDescription></CardHeader>
        <CardContent className="flex items-end gap-2">
          <div className="grid gap-1">
            <Label htmlFor="day">Real minutes per day</Label>
            <Input id="day" type="number" min={1} value={dayMinutes} onChange={(e) => setDayMinutes(e.target.value)} />
          </div>
          <Button onClick={() => void set({ dayMinutes: Number(dayMinutes) }, "Speed set")}>Apply</Button>
          <Button variant="ghost" onClick={() => void set({ reset: true }, "Back to real time")}>Reset to real time</Button>
          <Button variant="ghost" onClick={() => void api("/api/worker/tick", { body: {} }).then(() => toast.success("Worker ran"))}>Run worker now</Button>
        </CardContent>
      </Card>
    </div>
  );
}

// "2026-11-28T19:55" entered as Irish local time -> ISO instant.
function irishLocalToIso(local: string): string {
  const [date, time] = local.split("T");
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return irishLocalToInstant(y, m, d, hh, mm).toISOString();
}
