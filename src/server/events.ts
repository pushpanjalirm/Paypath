import type { Db } from "./sql";
import { query } from "./sql";

export type EventKind =
  | "imported"
  | "import_updated"
  | "ownership_ended"
  | "note_flag"
  | "message_sent"
  | "message_failed"
  | "reply_received"
  | "commitment_recorded"
  | "commitment_broken"
  | "commitment_completed"
  | "instalment_paid"
  | "instalment_missed"
  | "dispute_set"
  | "dispute_cleared"
  | "dnc_set"
  | "dnc_cleared"
  | "automation_paused"
  | "automation_resumed"
  | "automation_step"
  | "automation_held"
  | "contact_updated"
  | "merged";

/** Adds an entry to an owner's timeline. */
export async function addEvent(
  db: Db,
  ownerId: number | null,
  kind: EventKind,
  summary: string,
  at: Date,
  detail?: Record<string, unknown>,
) {
  await query(
    "insert into events (owner_id, kind, summary, detail, at) values ($1, $2, $3, $4, $5)",
    [ownerId, kind, summary, detail ? JSON.stringify(detail) : null, at],
    db,
  );
}
