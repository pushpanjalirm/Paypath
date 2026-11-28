// The fields an export can be mapped onto, and a best-effort pre-fill of the
// mapping from the file's headers.

export const FIELDS = [
  { key: "client", label: "Client (managing agent)", required: true, aliases: ["client", "managing agent", "agent"] },
  { key: "development", label: "Development", required: true, aliases: ["development", "estate", "building", "property", "scheme"] },
  { key: "block", label: "Block", required: false, aliases: ["block"] },
  { key: "unitRef", label: "Unit ref", required: true, aliases: ["unit ref", "unit", "unit reference", "apartment", "unit id"] },
  { key: "owner1", label: "Owner 1 name", required: true, aliases: ["owner 1", "owner", "owner name", "owner1", "name"] },
  { key: "owner2", label: "Owner 2 name (joint owner)", required: false, aliases: ["owner 2", "owner2", "joint owner", "second owner"] },
  { key: "email", label: "Owner email", required: false, aliases: ["owner email", "email", "e-mail", "email address"] },
  { key: "phone", label: "Owner phone", required: false, aliases: ["owner phone", "phone", "mobile", "telephone", "tel"] },
  { key: "addr1", label: "Correspondence address 1", required: false, aliases: ["corr address 1", "address 1", "address line 1"] },
  { key: "addr2", label: "Correspondence address 2", required: false, aliases: ["corr address 2", "address 2", "address line 2"] },
  { key: "town", label: "Town", required: false, aliases: ["corr town", "town", "city"] },
  { key: "county", label: "County / country", required: false, aliases: ["corr county", "county"] },
  { key: "postcode", label: "Postcode / Eircode", required: false, aliases: ["corr postcode", "postcode", "eircode", "post code"] },
  { key: "demandRef", label: "Demand ref", required: true, aliases: ["demand ref", "demand reference", "invoice", "invoice ref", "reference", "ref"] },
  { key: "demandType", label: "Demand type", required: true, aliases: ["demand type", "type", "charge type"] },
  { key: "period", label: "Period", required: false, aliases: ["period", "year", "financial year"] },
  { key: "amount", label: "Amount", required: true, aliases: ["amount", "charge", "value", "total"] },
  { key: "paid", label: "Paid", required: true, aliases: ["paid", "amount paid", "received"] },
  { key: "dueDate", label: "Due date", required: true, aliases: ["due date", "due", "date due"] },
  { key: "notes", label: "Notes", required: false, aliases: ["notes", "note", "comments", "comment", "memo"] },
] as const;

export type FieldKey = (typeof FIELDS)[number]["key"];
export type Mapping = Partial<Record<FieldKey, number | null>>;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function suggestMapping(headers: string[]): Mapping {
  const normalised = headers.map(norm);
  const used = new Set<number>();
  const mapping: Mapping = {};
  // Exact alias matches first, so "Owner 1" doesn't get claimed by "owner".
  for (const pass of ["exact", "contains"] as const) {
    for (const field of FIELDS) {
      if (mapping[field.key] != null) continue;
      const index = normalised.findIndex(
        (h, i) =>
          !used.has(i) &&
          field.aliases.some((a) => (pass === "exact" ? h === a : h.includes(a))),
      );
      if (index >= 0) {
        mapping[field.key] = index;
        used.add(index);
      }
    }
  }
  for (const field of FIELDS) if (mapping[field.key] === undefined) mapping[field.key] = null;
  return mapping;
}

export function missingRequired(mapping: Mapping): string[] {
  return FIELDS.filter((f) => f.required && mapping[f.key] == null).map((f) => f.label);
}
