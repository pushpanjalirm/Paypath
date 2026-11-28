import { formatCents } from "@/domain/parse";

export { formatCents };

const dateTime = new Intl.DateTimeFormat("en-IE", {
  timeZone: "Europe/Dublin",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const dateOnly = new Intl.DateTimeFormat("en-IE", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** App-clock timestamps, shown in Irish time. */
export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  return dateTime.format(new Date(value));
}

/** "2026-10-01" -> "1 Oct 2026" */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return dateOnly.format(new Date(`${iso}T00:00:00Z`));
}

export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "—";
  const m = phone.match(/^\+353(\d{2})(\d{3})(\d{3,4})$/);
  return m ? `0${m[1]} ${m[2]} ${m[3]}` : phone;
}
