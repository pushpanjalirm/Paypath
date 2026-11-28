import { Badge } from "@/components/ui/badge";

export type StatusFlags = {
  do_not_contact: boolean;
  deceased: boolean;
  sold_note: string | null;
  automation_paused: boolean;
  paused_reason: string | null;
  disputed?: boolean;
  commitment_active?: boolean;
  commitment_broken?: boolean;
  in_automation?: boolean;
  held?: boolean;
  email?: string | null;
};

export type StatusKey =
  | "dnc" | "deceased" | "sold" | "disputed" | "commitment_broken" | "commitment_active"
  | "in_automation" | "held" | "paused" | "no_email";

export const STATUS_LABELS: Record<StatusKey, string> = {
  dnc: "Do not contact",
  deceased: "Deceased",
  sold: "Sold unit",
  disputed: "In dispute",
  commitment_broken: "Commitment broken",
  commitment_active: "Commitment active",
  in_automation: "In an automation",
  held: "Held back",
  paused: "Automation paused",
  no_email: "No usable email",
};

export function statusKeys(o: StatusFlags): StatusKey[] {
  const keys: StatusKey[] = [];
  if (o.do_not_contact) keys.push("dnc");
  if (o.deceased) keys.push("deceased");
  if (o.sold_note) keys.push("sold");
  if (o.disputed) keys.push("disputed");
  if (o.commitment_broken) keys.push("commitment_broken");
  if (o.commitment_active) keys.push("commitment_active");
  if (o.automation_paused) keys.push("paused");
  if (o.in_automation) keys.push("in_automation");
  if (o.held) keys.push("held");
  if (o.email === null) keys.push("no_email");
  return keys;
}

const VARIANT: Record<StatusKey, "destructive" | "secondary" | "outline" | "default"> = {
  dnc: "destructive",
  deceased: "destructive",
  sold: "destructive",
  disputed: "destructive",
  commitment_broken: "destructive",
  commitment_active: "default",
  in_automation: "secondary",
  held: "outline",
  paused: "outline",
  no_email: "outline",
};

export function StatusBadges({ keys, pausedReason }: { keys: StatusKey[]; pausedReason?: string | null }) {
  return (
    <div className="flex flex-wrap gap-1">
      {keys.map((k) => (
        <Badge key={k} variant={VARIANT[k]}>
          {k === "paused" && pausedReason === "replied" ? "Paused: replied" : STATUS_LABELS[k]}
        </Badge>
      ))}
    </div>
  );
}
