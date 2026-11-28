// Filling {{placeholders}} in email templates.

export type TemplateVars = Record<string, string>;

export const KNOWN_PLACEHOLDERS = [
  "owner_first_name",
  "owner_name",
  "client_name",
  "development_name",
  "unit_refs",
  "balance",
  "oldest_due_date",
  "commitment_schedule",
] as const;

export function renderTemplate(text: string, vars: TemplateVars): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => vars[name] ?? match);
}

/** Placeholders still unfilled after rendering (sendEmail refuses these). */
export function unfilledPlaceholders(text: string): string[] {
  return [...new Set([...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))];
}

export function unknownPlaceholders(text: string): string[] {
  return unfilledPlaceholders(text).filter(
    (p) => !(KNOWN_PLACEHOLDERS as readonly string[]).includes(p),
  );
}
