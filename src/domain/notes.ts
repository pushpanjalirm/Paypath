// Rule 4: notes that say the owner must not be contacted, is disputing the
// charge, has died or has sold the unit must not be lost, and must change what
// staff and automations can do. We keep every note verbatim on the receivable
// and the owner's timeline, and also turn these four into flags.

export type NoteFlag = "do_not_contact" | "disputed" | "deceased" | "sold";

const PATTERNS: [NoteFlag, RegExp][] = [
  ["do_not_contact", /\b(dnc|do\s*not\s*contact|don'?t\s*contact|no\s*contact|solicitor)\b/i],
  ["disputed", /\b(disput\w*|query|queried|contest\w*)\b/i],
  ["deceased", /\b(deceased|died|passed\s*away|late\s+owner|estate\s+of|probate)\b/i],
  ["sold", /\b(sold|sale\s+agreed|new\s+owner\s+not\s+(yet\s+)?registered)\b/i],
];

export function classifyNote(note: string | null | undefined): NoteFlag[] {
  if (!note?.trim()) return [];
  return PATTERNS.filter(([, re]) => re.test(note)).map(([flag]) => flag);
}

export const FLAG_LABELS: Record<NoteFlag, string> = {
  do_not_contact: "Do not contact",
  disputed: "Disputed",
  deceased: "Deceased",
  sold: "Sold unit",
};
