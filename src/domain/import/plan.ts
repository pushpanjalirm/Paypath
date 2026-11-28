// Turns an export into a plan: what will be created, updated, tidied, skipped
// and suggested, without touching the database. The same function produces
// the preview staff see and the changes that get committed, so the preview
// can't drift from what actually happens.

import { classifyNote, type NoteFlag } from "../notes";
import {
  compactKey,
  formatCents,
  nameKey,
  parseDate,
  parseEmail,
  parseMoney,
  parsePhone,
  tidyName,
  type SlashOrder,
} from "../parse";
import type { FieldKey, Mapping } from "./fields";

// ------------------------------------------------------------- snapshot ----

export type OwnerFields = {
  fullName: string;
  email: string | null;
  phone: string | null;
  corrAddress: string | null;
};
export const OWNER_FIELDS = ["fullName", "email", "phone", "corrAddress"] as const;

/** The parts of the database a plan is computed against. */
export type Snapshot = {
  clients: { id: number; name: string; nameKey: string }[];
  developments: { id: number; clientId: number; name: string; nameKey: string }[];
  units: { id: number; developmentId: number; unitRef: string; block: string | null; archived: boolean }[];
  owners: (OwnerFields & { id: number; importValues: Partial<OwnerFields> })[];
  ownerKeys: { key: string; ownerId: number; isPrimary: boolean }[];
  unitOwners: { unitId: number; ownerId: number }[]; // current ownerships only
  receivables: {
    id: number;
    clientId: number;
    unitId: number;
    demandRef: string;
    demandType: string;
    period: string | null;
    amountCents: number;
    paidCents: number;
    dueDate: string;
    notes: string | null;
  }[];
};

export const emptySnapshot = (): Snapshot => ({
  clients: [], developments: [], units: [], owners: [], ownerKeys: [], unitOwners: [], receivables: [],
});

// ------------------------------------------------------------- decisions ---

/**
 * A staff-confirmed merge. Members are candidate keys from this file
 * ("name|email") or existing owners ("owner:12"). `primary` is the member
 * whose contact details are kept.
 */
export type MergeDecision = { members: string[]; primary: string };

export type PlanOptions = {
  slashOrder: SlashOrder | null;
  merges: MergeDecision[];
  archiveUnitIds: number[];
};

// ------------------------------------------------------------------ plan ---

type Action = "create" | "update" | "unchanged";

export type ClientOp = { ref: string; action: Action; id?: number; name: string };
export type DevelopmentOp = { ref: string; clientRef: string; action: Action; id?: number; name: string };
export type UnitOp = {
  ref: string;
  devRef: string;
  action: Action;
  id?: number;
  unitRef: string;
  block: string | null;
  label: string;
  changes: string[];
};
export type OwnerOp = {
  ref: string; // "owner:<id>" for existing owners, "new:<key>" for new ones
  action: Action;
  id?: number;
  fields: OwnerFields;
  importValues: Partial<OwnerFields>;
  changes: string[];
  keptStaffEdits: string[];
  newKeys: string[];
  primaryKey: string;
  unitLabels: string[];
};
export type ReceivableOp = {
  action: Action;
  id?: number;
  rowNumber: number;
  clientRef: string;
  unitRef: string;
  demandRef: string;
  demandType: string;
  period: string | null;
  amountCents: number;
  paidCents: number;
  dueDate: string;
  notes: string | null;
  /** Set when the note is new on this import and says the charge is disputed. */
  disputeReason: string | null;
  changes: string[];
};
export type OwnerFlagOp = { ownerRef: string; ownerName: string; flag: Exclude<NoteFlag, "disputed">; note: string; rowNumber: number };

export type MergeSuggestion = {
  id: string;
  reason: string;
  members: {
    member: string;
    name: string;
    email: string | null;
    phone: string | null;
    units: string[];
    existing: boolean;
  }[];
};

export type Plan = {
  headers: string[];
  rowCount: number;
  importedRowCount: number;
  dateFormat: { chosen: SlashOrder | null };
  skipped: { rowNumber: number; values: string[]; reasons: string[] }[];
  tidied: { rowNumber: number; notes: string[] }[];
  warnings: string[];
  clients: ClientOp[];
  developments: DevelopmentOp[];
  units: UnitOp[];
  owners: OwnerOp[];
  receivables: ReceivableOp[];
  ownerFlags: OwnerFlagOp[];
  unitOwnersAdd: { unitRef: string; ownerRef: string; unitLabel: string; ownerName: string }[];
  unitOwnersEnd: { unitId: number; ownerId: number; unitLabel: string; ownerName: string }[];
  mergeSuggestions: MergeSuggestion[];
  ownersWithoutEmail: { ownerRef: string; name: string; units: string[] }[];
  sharedEmails: { email: string; names: string[] }[];
  missingUnits: { unitId: number; label: string; owners: string[]; archive: boolean }[];
};

// ------------------------------------------------------------ internals ----

type ParsedRow = {
  rowNumber: number; // 1-based line in the file, header = 1
  values: string[];
  clientName: string;
  clientKey: string;
  devName: string;
  devKey: string;
  unitRef: string;
  block: string | null;
  owners: { name: string; key: string; email: string | null; phone: string | null }[];
  address: string | null;
  demandRef: string;
  demandType: string;
  period: string | null;
  amountCents: number;
  paidCents: number;
  dueDate: string;
  notes: string | null;
};

type Candidate = {
  key: string;
  nameKey: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  unitRefs: Set<string>; // plan unit refs
  rows: number[];
};

const cell = (values: string[], mapping: Mapping, field: FieldKey): string => {
  const index = mapping[field];
  return index == null ? "" : (values[index] ?? "");
};

const unitPlanRef = (clientKey: string, devKey: string, unitRef: string) =>
  `unit:${clientKey}/${devKey}/${unitRef.toUpperCase()}`;

export function candidateKey(name: string, email: string | null): string {
  return `${nameKey(name)}|${email ?? ""}`;
}

export function planImport(
  headers: string[],
  dataRows: string[][],
  mapping: Mapping,
  snapshot: Snapshot,
  options: PlanOptions,
): Plan {
  const skipped: Plan["skipped"] = [];
  const tidiedByRow = new Map<number, string[]>();
  const warnings: string[] = [];
  const tidy = (row: number, note: string) => {
    const list = tidiedByRow.get(row) ?? [];
    list.push(note);
    tidiedByRow.set(row, list);
  };

  // Units the file mentions at all (even on skipped rows), so a unit whose
  // rows were all skipped isn't reported as "missing from the file".
  const mentionedUnits = new Set<string>();
  const clientNames = new Map<string, Map<string, number>>();
  const devNames = new Map<string, Map<string, number>>();
  const countName = (map: Map<string, Map<string, number>>, key: string, name: string) => {
    const m = map.get(key) ?? new Map();
    m.set(name, (m.get(name) ?? 0) + 1);
    map.set(key, m);
  };

  // ---- 1. parse every row on its own ----
  const parsed: (ParsedRow | null)[] = dataRows.map((values, i) => {
    const rowNumber = i + 2;
    const reasons: string[] = [];
    const get = (f: FieldKey) => cell(values, mapping, f).trim();

    const clientName = get("client").replace(/\s+/g, " ");
    const devName = get("development").replace(/\s+/g, " ");
    const unitRef = get("unitRef").toUpperCase();
    if (!clientName) reasons.push("Client is blank");
    if (!devName) reasons.push("Development is blank");
    if (!unitRef) reasons.push("Unit ref is blank (we don't guess the unit from the address)");
    if (clientName && devName && unitRef) {
      mentionedUnits.add(unitPlanRef(compactKey(clientName), compactKey(devName), unitRef));
    }

    const owner1 = tidyName(get("owner1"));
    if (!owner1.ok) reasons.push("Owner 1 is blank");
    else if (owner1.tidied) tidy(rowNumber, owner1.tidied);
    const owner2Raw = get("owner2");
    const owner2 = owner2Raw ? tidyName(owner2Raw) : null;
    if (owner2?.ok && owner2.tidied) tidy(rowNumber, owner2.tidied);

    const email = parseEmail(cell(values, mapping, "email"));
    let emailValue: string | null = null;
    if (!email.ok) tidy(rowNumber, `${email.error}: owner flagged as having no usable email`);
    else {
      emailValue = email.value;
      if (email.tidied) tidy(rowNumber, email.tidied);
    }
    const phone = parsePhone(get("phone"));
    let phoneValue: string | null = null;
    if (!phone.ok) tidy(rowNumber, `${phone.error}: not saved`);
    else {
      phoneValue = phone.value;
      if (phone.tidied) tidy(rowNumber, phone.tidied);
    }

    const demandRef = get("demandRef").toUpperCase();
    if (!demandRef) reasons.push("Demand ref is blank");
    const demandType = get("demandType").replace(/\s+/g, " ");
    if (!demandType) reasons.push("Demand type is blank");

    const amount = parseMoney(get("amount"), "Amount");
    const paid = parseMoney(get("paid"), "Paid");
    const due = parseDate(get("dueDate"), options.slashOrder, "Due date");
    for (const p of [amount, paid, due]) {
      if (!p.ok) reasons.push(p.error);
      else if (p.tidied) tidy(rowNumber, p.tidied);
    }
    const isCredit = /credit/i.test(demandType);
    if (amount.ok && isCredit && amount.value > 0) {
      reasons.push(`Credit note with a positive amount (${formatCents(amount.value)}); we won't guess the sign`);
    }
    if (amount.ok && !isCredit && amount.value < 0) {
      reasons.push(`Negative amount on a ${demandType || "demand"} that isn't a credit note`);
    }
    if (paid.ok && paid.value < 0) reasons.push("Paid is negative");
    if (amount.ok && paid.ok && !isCredit && paid.value > amount.value && amount.value >= 0) {
      tidy(rowNumber, `Paid (${formatCents(paid.value)}) is more than the amount: kept as an overpayment of ${formatCents(paid.value - amount.value)}`);
    }

    if (reasons.length) {
      skipped.push({ rowNumber, values, reasons });
      return null;
    }

    const clientKey = compactKey(clientName);
    const devKey = compactKey(devName);
    countName(clientNames, clientKey, clientName);
    countName(devNames, `${clientKey}/${devKey}`, devName);

    const owners: ParsedRow["owners"] = [];
    if (owner1.ok) owners.push({ name: owner1.value, key: candidateKey(owner1.value, emailValue), email: emailValue, phone: phoneValue });
    // The export has one email/phone per row; we treat it as Owner 1's. A
    // joint owner without their own address is flagged so staff can add one.
    if (owner2?.ok && nameKey(owner2.value) !== nameKey(owner1.ok ? owner1.value : "")) {
      owners.push({ name: owner2.value, key: candidateKey(owner2.value, null), email: null, phone: null });
    }

    const address = ["addr1", "addr2", "town", "county", "postcode"]
      .map((f) => get(f as FieldKey))
      .filter(Boolean)
      .join(", ");

    return {
      rowNumber,
      values,
      clientName,
      clientKey,
      devName,
      devKey,
      unitRef,
      block: get("block") || null,
      owners,
      address: address || null,
      demandRef,
      demandType,
      period: get("period") || null,
      amountCents: (amount as { value: number }).value,
      paidCents: (paid as { value: number }).value,
      dueDate: (due as { value: string }).value,
      notes: get("notes") || null,
    };
  });

  // ---- 2. duplicate and conflicting demands ----
  const byDemand = new Map<string, ParsedRow[]>();
  for (const row of parsed) {
    if (!row) continue;
    const k = `${row.clientKey}/${row.demandRef}`;
    byDemand.set(k, [...(byDemand.get(k) ?? []), row]);
  }
  const accepted: ParsedRow[] = [];
  const receivableSig = (r: ParsedRow) =>
    JSON.stringify([r.devKey, r.unitRef, r.demandType, r.period, r.amountCents, r.paidCents, r.dueDate, r.notes, r.owners.map((o) => o.key)]);
  for (const rows of byDemand.values()) {
    if (rows.length === 1) {
      accepted.push(rows[0]);
      continue;
    }
    const sigs = new Set(rows.map(receivableSig));
    if (sigs.size === 1) {
      accepted.push(rows[0]);
      for (const dup of rows.slice(1)) {
        skipped.push({ rowNumber: dup.rowNumber, values: dup.values, reasons: [`Exact duplicate of row ${rows[0].rowNumber} (demand ${dup.demandRef})`] });
      }
    } else {
      const lines = rows.map((r) => r.rowNumber).join(", ");
      for (const r of rows) {
        skipped.push({
          rowNumber: r.rowNumber,
          values: r.values,
          reasons: [`Demand ${r.demandRef} appears on rows ${lines} with different details; we won't pick one`],
        });
      }
    }
  }
  accepted.sort((a, b) => a.rowNumber - b.rowNumber);
  skipped.sort((a, b) => a.rowNumber - b.rowNumber);

  // ---- 3. clients, developments, units ----
  const mostCommon = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const clients: ClientOp[] = [];
  const clientIdByKey = new Map<string, number>();
  for (const [key, names] of clientNames) {
    const existing = snapshot.clients.find((c) => c.nameKey === key);
    if (existing) clientIdByKey.set(key, existing.id);
    clients.push(existing
      ? { ref: `client:${key}`, action: "unchanged", id: existing.id, name: existing.name }
      : { ref: `client:${key}`, action: "create", name: mostCommon(names) });
  }

  const developments: DevelopmentOp[] = [];
  const devIdByKey = new Map<string, number>();
  for (const [key, names] of devNames) {
    const [clientKey, devKey] = key.split("/");
    const clientId = clientIdByKey.get(clientKey);
    const existing = clientId != null
      ? snapshot.developments.find((d) => d.clientId === clientId && d.nameKey === devKey)
      : undefined;
    if (existing) devIdByKey.set(key, existing.id);
    const name = existing?.name ?? mostCommon(names);
    developments.push({ ref: `dev:${key}`, clientRef: `client:${clientKey}`, action: existing ? "unchanged" : "create", id: existing?.id, name });
    if (names.size > 1) {
      warnings.push(`Development spelt ${[...names.keys()].map((n) => `"${n}"`).join(" and ")}: treated as one, "${name}"`);
      for (const row of accepted) {
        if (`${row.clientKey}/${row.devKey}` === key && row.devName !== name) {
          tidy(row.rowNumber, `development "${row.devName}" matched to "${name}"`);
        }
      }
    }
  }

  const units = new Map<string, UnitOp>();
  const unitIdByRef = new Map<string, number>();
  for (const row of accepted) {
    const ref = unitPlanRef(row.clientKey, row.devKey, row.unitRef);
    if (units.has(ref)) continue;
    const devId = devIdByKey.get(`${row.clientKey}/${row.devKey}`);
    const existing = devId != null
      ? snapshot.units.find((u) => u.developmentId === devId && u.unitRef.toUpperCase() === row.unitRef)
      : undefined;
    const devName = developments.find((d) => d.ref === `dev:${row.clientKey}/${row.devKey}`)!.name;
    const label = `${row.unitRef}, ${devName}`;
    const changes: string[] = [];
    if (existing) {
      unitIdByRef.set(ref, existing.id);
      if (existing.archived) changes.push("back in the export: unarchived");
      if ((existing.block ?? null) !== row.block) changes.push(`block ${existing.block ?? "—"} → ${row.block ?? "—"}`);
    }
    units.set(ref, {
      ref,
      devRef: `dev:${row.clientKey}/${row.devKey}`,
      action: existing ? (changes.length ? "update" : "unchanged") : "create",
      id: existing?.id,
      unitRef: row.unitRef,
      block: row.block,
      label,
      changes,
    });
  }

  // ---- 4. owners: candidates, resolution, merges ----
  const candidates = new Map<string, Candidate>();
  for (const row of accepted) {
    const uref = unitPlanRef(row.clientKey, row.devKey, row.unitRef);
    for (const o of row.owners) {
      let c = candidates.get(o.key);
      if (!c) {
        c = { key: o.key, nameKey: nameKey(o.name), name: o.name, email: o.email, phone: o.phone, address: row.address, unitRefs: new Set(), rows: [] };
        candidates.set(o.key, c);
      } else if (o.phone && c.phone !== o.phone) {
        if (!c.phone) c.phone = o.phone;
        else tidy(row.rowNumber, `${o.name}: phone ${o.phone} differs from ${c.phone} on row ${c.rows[0]}; kept ${c.phone}`);
      }
      c.unitRefs.add(uref);
      c.rows.push(row.rowNumber);
    }
  }

  const ownerById = new Map(snapshot.owners.map((o) => [o.id, o]));
  const keyOwner = new Map(snapshot.ownerKeys.map((k) => [k.key, k.ownerId]));

  // Resolve each candidate to an existing owner where we can be sure.
  const resolved = new Map<string, number | null>();
  const matchedByKey = new Set(
    [...candidates.keys()].map((k) => keyOwner.get(k)).filter((x): x is number => x != null),
  );
  for (const c of candidates.values()) {
    let ownerId = keyOwner.get(c.key) ?? null;
    if (ownerId == null) {
      // Same name on the same unit as an existing owner: that's them with a
      // changed email (rule 3: a corrected file updates, it doesn't duplicate).
      const unitIds = [...c.unitRefs].map((r) => unitIdByRef.get(r)).filter((x): x is number => x != null);
      const matches = new Set(
        snapshot.unitOwners
          .filter((uo) => unitIds.includes(uo.unitId))
          .map((uo) => uo.ownerId)
          .filter((id) => nameKey(ownerById.get(id)?.fullName ?? "") === c.nameKey),
      );
      // ...unless that owner's old details are also in this file: then the
      // file holds two versions of them, so staff decide (merge suggestion).
      if (matches.size === 1 && !matchedByKey.has([...matches][0])) ownerId = [...matches][0];
    }
    resolved.set(c.key, ownerId);
  }

  // Suggestions are computed before merges are applied, so an accepted
  // suggestion stays on screen and can be unticked.
  const mergeSuggestions = suggestMerges(candidates, resolved, snapshot, units);

  // Apply staff-confirmed merges with union-find over "targets".
  const target = new Map<string, string>(); // candidate key -> owner ref
  for (const c of candidates.values()) {
    const id = resolved.get(c.key);
    target.set(c.key, id != null ? `owner:${id}` : `new:${c.key}`);
  }
  const primaryFor = new Map<string, string>(); // owner ref -> primary member
  for (const merge of options.merges) {
    const members = merge.members.filter((m) => m.startsWith("owner:") || candidates.has(m));
    if (members.length < 2) continue;
    const refs = new Set(members.map((m) => (m.startsWith("owner:") ? m : target.get(m)!)));
    const existingRefs = [...refs].filter((r) => r.startsWith("owner:"));
    if (existingRefs.length > 1) {
      warnings.push(`Can't merge ${existingRefs.length} owners who are already separate in Levyline during an import; merge skipped`);
      continue;
    }
    const primaryRef = merge.primary.startsWith("owner:") ? merge.primary : target.get(merge.primary);
    const into = existingRefs[0] ?? primaryRef ?? [...refs][0];
    for (const [key, ref] of target) if (refs.has(ref)) target.set(key, into);
    primaryFor.set(into, merge.primary);
  }

  const owners: OwnerOp[] = [];
  const ownerOpByRef = new Map<string, OwnerOp>();
  const membersByRef = new Map<string, Candidate[]>();
  for (const c of candidates.values()) {
    const ref = target.get(c.key)!;
    membersByRef.set(ref, [...(membersByRef.get(ref) ?? []), c]);
  }
  const existingPrimaryKey = new Map(snapshot.ownerKeys.filter((k) => k.isPrimary).map((k) => [k.ownerId, k.key]));
  for (const [ref, members] of membersByRef) {
    const existingId = ref.startsWith("owner:") ? Number(ref.slice(6)) : null;
    const existing = existingId != null ? ownerById.get(existingId) : undefined;
    const chosen = primaryFor.get(ref);
    const primary =
      members.find((m) => m.key === chosen) ??
      (existing ? members.find((m) => m.key === existingPrimaryKey.get(existing.id)) : undefined) ??
      members.find((m) => m.email) ??
      members[0];
    const fileValues: OwnerFields = { fullName: primary.name, email: primary.email, phone: primary.phone, corrAddress: primary.address };
    const unitLabels = [...new Set(members.flatMap((m) => [...m.unitRefs]))].map((r) => units.get(r)!.label);
    const newKeys = members.map((m) => m.key).filter((k) => !keyOwner.has(k));

    if (!existing) {
      const op: OwnerOp = { ref, action: "create", fields: fileValues, importValues: fileValues, changes: [], keptStaffEdits: [], newKeys, primaryKey: primary.key, unitLabels };
      owners.push(op);
      ownerOpByRef.set(ref, op);
      continue;
    }
    // Rule: a staff edit survives a re-import unless the file changed that field.
    const fields: OwnerFields = { fullName: existing.fullName, email: existing.email, phone: existing.phone, corrAddress: existing.corrAddress };
    const importValues: Partial<OwnerFields> = { ...existing.importValues };
    const changes: string[] = [];
    const keptStaffEdits: string[] = [];
    for (const f of OWNER_FIELDS) {
      const fileValue = fileValues[f];
      const lastImported = existing.importValues[f] ?? null;
      if (fileValue == null) continue; // a blank in the file never wipes what we have
      if (fileValue !== lastImported) {
        if (fileValue !== existing[f]) changes.push(`${f} ${existing[f] ?? "—"} → ${fileValue}`);
        fields[f] = fileValue;
        importValues[f] = fileValue;
      } else if (existing[f] !== fileValue) {
        keptStaffEdits.push(`${f}: kept ${existing[f] ?? "—"} (staff edit; the file still says ${fileValue})`);
      }
    }
    const importValuesChanged = OWNER_FIELDS.some((f) => (existing.importValues[f] ?? null) !== (importValues[f] ?? null));
    const op: OwnerOp = {
      ref, action: changes.length || newKeys.length || importValuesChanged ? "update" : "unchanged", id: existing.id,
      fields, importValues, changes, keptStaffEdits, newKeys, primaryKey: primary.key, unitLabels,
    };
    owners.push(op);
    ownerOpByRef.set(ref, op);
  }

  // ---- 5. unit ownership ----
  const unitOwnerRefs = new Map<string, Set<string>>();
  for (const row of accepted) {
    const uref = unitPlanRef(row.clientKey, row.devKey, row.unitRef);
    const set = unitOwnerRefs.get(uref) ?? new Set<string>();
    for (const o of row.owners) set.add(target.get(o.key)!);
    unitOwnerRefs.set(uref, set);
  }
  const unitOwnersAdd: Plan["unitOwnersAdd"] = [];
  const unitOwnersEnd: Plan["unitOwnersEnd"] = [];
  for (const [uref, ownerRefs] of unitOwnerRefs) {
    const unit = units.get(uref)!;
    const current = new Set(unit.id != null ? snapshot.unitOwners.filter((uo) => uo.unitId === unit.id).map((uo) => `owner:${uo.ownerId}`) : []);
    for (const ref of ownerRefs) {
      if (!current.has(ref)) unitOwnersAdd.push({ unitRef: uref, ownerRef: ref, unitLabel: unit.label, ownerName: ownerOpByRef.get(ref)!.fields.fullName });
    }
    for (const ref of current) {
      if (!ownerRefs.has(ref)) {
        const id = Number(ref.slice(6));
        unitOwnersEnd.push({ unitId: unit.id!, ownerId: id, unitLabel: unit.label, ownerName: ownerById.get(id)?.fullName ?? `Owner ${id}` });
      }
    }
  }

  // ---- 6. receivables and note flags ----
  const receivables: ReceivableOp[] = [];
  const ownerFlags: OwnerFlagOp[] = [];
  for (const row of accepted) {
    const clientId = clientIdByKey.get(row.clientKey);
    const existing = clientId != null ? snapshot.receivables.find((r) => r.clientId === clientId && r.demandRef === row.demandRef) : undefined;
    const uref = unitPlanRef(row.clientKey, row.devKey, row.unitRef);
    const changes: string[] = [];
    if (existing) {
      const unitId = unitIdByRef.get(uref);
      if (existing.unitId !== unitId) changes.push("moved to another unit");
      if (existing.demandType !== row.demandType) changes.push(`type ${existing.demandType} → ${row.demandType}`);
      if ((existing.period ?? null) !== row.period) changes.push(`period ${existing.period ?? "—"} → ${row.period ?? "—"}`);
      if (existing.amountCents !== row.amountCents) changes.push(`amount ${formatCents(existing.amountCents)} → ${formatCents(row.amountCents)}`);
      if (existing.paidCents !== row.paidCents) changes.push(`paid ${formatCents(existing.paidCents)} → ${formatCents(row.paidCents)}`);
      if (existing.dueDate !== row.dueDate) changes.push(`due ${existing.dueDate} → ${row.dueDate}`);
      if ((existing.notes ?? null) !== row.notes) changes.push(`notes "${existing.notes ?? ""}" → "${row.notes ?? ""}"`);
    }
    // Only a note that is new (or changed) on this import sets flags, so a
    // flag staff have cleared isn't switched back on by the same old note.
    const noteIsNew = !existing || (existing.notes ?? null) !== row.notes;
    const flags = noteIsNew ? classifyNote(row.notes) : [];
    receivables.push({
      action: existing ? (changes.length ? "update" : "unchanged") : "create",
      id: existing?.id,
      rowNumber: row.rowNumber,
      clientRef: `client:${row.clientKey}`,
      unitRef: uref,
      demandRef: row.demandRef,
      demandType: row.demandType,
      period: row.period,
      amountCents: row.amountCents,
      paidCents: row.paidCents,
      dueDate: row.dueDate,
      notes: row.notes,
      disputeReason: flags.includes("disputed") ? row.notes : null,
      changes,
    });
    for (const flag of flags) {
      if (flag === "disputed") continue;
      for (const o of row.owners) {
        const ref = target.get(o.key)!;
        if (!ownerFlags.some((f) => f.ownerRef === ref && f.flag === flag)) {
          ownerFlags.push({ ownerRef: ref, ownerName: ownerOpByRef.get(ref)!.fields.fullName, flag, note: row.notes!, rowNumber: row.rowNumber });
        }
      }
    }
  }

  // ---- 7. things staff need to know ----
  const ownersWithoutEmail = owners
    .filter((o) => !o.fields.email)
    .map((o) => ({ ownerRef: o.ref, name: o.fields.fullName, units: o.unitLabels }));

  const byEmail = new Map<string, Set<string>>();
  for (const o of owners) {
    if (o.fields.email) byEmail.set(o.fields.email, new Set([...(byEmail.get(o.fields.email) ?? []), o.fields.fullName]));
  }
  const sharedEmails = [...byEmail.entries()]
    .filter(([, names]) => names.size > 1)
    .map(([email, names]) => ({ email, names: [...names] }));

  const fileClientIds = new Set(clientIdByKey.values());
  const devById = new Map(snapshot.developments.map((d) => [d.id, d]));
  const clientById = new Map(snapshot.clients.map((c) => [c.id, c]));
  const missingUnits = snapshot.units
    .filter((u) => !u.archived)
    .filter((u) => fileClientIds.has(devById.get(u.developmentId)!.clientId))
    .filter((u) => {
      const dev = devById.get(u.developmentId)!;
      const ref = unitPlanRef(clientById.get(dev.clientId)!.nameKey, dev.nameKey, u.unitRef);
      return !mentionedUnits.has(ref);
    })
    .map((u) => ({
      unitId: u.id,
      label: `${u.unitRef}, ${devById.get(u.developmentId)!.name}`,
      owners: snapshot.unitOwners.filter((uo) => uo.unitId === u.id).map((uo) => ownerById.get(uo.ownerId)?.fullName ?? ""),
      archive: options.archiveUnitIds.includes(u.id),
    }));

  return {
    headers,
    rowCount: dataRows.length,
    importedRowCount: accepted.length,
    dateFormat: { chosen: options.slashOrder },
    skipped,
    tidied: [...tidiedByRow.entries()].filter(([row]) => accepted.some((r) => r.rowNumber === row)).map(([rowNumber, notes]) => ({ rowNumber, notes })).sort((a, b) => a.rowNumber - b.rowNumber),
    warnings,
    clients,
    developments,
    units: [...units.values()],
    owners,
    receivables,
    ownerFlags,
    unitOwnersAdd,
    unitOwnersEnd,
    mergeSuggestions,
    ownersWithoutEmail,
    sharedEmails,
    missingUnits,
  };
}

/**
 * Rule 2: rows that look like the same person are suggested, never merged.
 * "Looks like" = the same name (ignoring case and accents) but a different
 * email or none. A shared email on its own is never a reason to suggest.
 */
function suggestMerges(
  candidates: Map<string, Candidate>,
  resolved: Map<string, number | null>,
  snapshot: Snapshot,
  units: Map<string, UnitOp>,
): MergeSuggestion[] {
  const byName = new Map<string, Candidate[]>();
  for (const c of candidates.values()) byName.set(c.nameKey, [...(byName.get(c.nameKey) ?? []), c]);

  const suggestions: MergeSuggestion[] = [];
  for (const [nk, group] of byName) {
    const resolvedIds = new Set(group.map((c) => resolved.get(c.key)).filter((x): x is number => x != null));
    const otherExisting = snapshot.owners.filter((o) => nameKey(o.fullName) === nk && !resolvedIds.has(o.id));
    const distinctTargets = new Set(group.map((c) => resolved.get(c.key) ?? `new:${c.key}`)).size;
    const hasNew = group.some((c) => resolved.get(c.key) == null);
    // Only suggest when something new is involved: two owners staff already
    // kept separate aren't re-suggested on every import.
    if (!hasNew || distinctTargets + otherExisting.length < 2) continue;

    const members: MergeSuggestion["members"] = [];
    const seenExisting = new Set<number>();
    for (const c of group) {
      const id = resolved.get(c.key);
      if (id != null) {
        if (seenExisting.has(id)) continue;
        seenExisting.add(id);
        const o = snapshot.owners.find((x) => x.id === id)!;
        members.push({ member: `owner:${id}`, name: o.fullName, email: o.email, phone: o.phone, units: [...c.unitRefs].map((r) => units.get(r)!.label), existing: true });
      } else {
        members.push({ member: c.key, name: c.name, email: c.email, phone: c.phone, units: [...c.unitRefs].map((r) => units.get(r)!.label), existing: false });
      }
    }
    for (const o of otherExisting) {
      members.push({ member: `owner:${o.id}`, name: o.fullName, email: o.email, phone: o.phone, units: [], existing: true });
    }
    const phones = new Set(members.map((m) => m.phone).filter(Boolean));
    const samePhone = phones.size === 1 && members.every((m) => m.phone);
    suggestions.push({
      id: `name:${nk}`,
      reason: samePhone ? "Same name and phone, different email" : "Same name, different or missing email",
      members,
    });
  }
  return suggestions;
}
