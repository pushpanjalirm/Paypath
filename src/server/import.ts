import { createHash } from "node:crypto";

import { parseCsv } from "@/domain/csv";
import { suggestMapping, type Mapping, missingRequired } from "@/domain/import/fields";
import { planImport, type Plan, type PlanOptions, type Snapshot } from "@/domain/import/plan";
import { FLAG_LABELS } from "@/domain/notes";
import { centsToDecimal, decimalToCents, detectSlashOrder } from "@/domain/parse";

import { now } from "./clock";
import { addEvent } from "./events";
import { type Db, pool, query, transaction } from "./sql";

export async function loadSnapshot(db: Db = pool): Promise<Snapshot> {
  // Sequential: inside a transaction this runs on one client, which can't run queries in parallel.
  const clients = await query<{ id: number; name: string; name_key: string }>("select id, name, name_key from clients", [], db);
  const developments = await query<{ id: number; client_id: number; name: string; name_key: string }>("select id, client_id, name, name_key from developments", [], db);
  const units = await query<{ id: number; development_id: number; unit_ref: string; block: string | null; archived: boolean }>(
      "select id, development_id, unit_ref, block, archived_at is not null as archived from units", [], db);
  const owners = await query<{ id: number; full_name: string; email: string | null; phone: string | null; corr_address: string | null; import_values: Record<string, string | null> }>(
      "select id, full_name, email, phone, corr_address, import_values from owners", [], db);
  const ownerKeys = await query<{ key: string; owner_id: number; is_primary: boolean }>("select key, owner_id, is_primary from owner_import_keys", [], db);
  const unitOwners = await query<{ unit_id: number; owner_id: number }>("select unit_id, owner_id from unit_owners where ended_at is null", [], db);
  const receivables = await query<{ id: number; client_id: number; unit_id: number; demand_ref: string; demand_type: string; period: string | null; amount: string; paid: string; due_date: string; notes: string | null }>(
      "select id, client_id, unit_id, demand_ref, demand_type, period, amount, paid, due_date, notes from receivables", [], db);
  return {
    clients: clients.map((c) => ({ id: c.id, name: c.name, nameKey: c.name_key })),
    developments: developments.map((d) => ({ id: d.id, clientId: d.client_id, name: d.name, nameKey: d.name_key })),
    units: units.map((u) => ({ id: u.id, developmentId: u.development_id, unitRef: u.unit_ref, block: u.block, archived: u.archived })),
    owners: owners.map((o) => ({
      id: o.id, fullName: o.full_name, email: o.email, phone: o.phone, corrAddress: o.corr_address,
      importValues: o.import_values ?? {},
    })),
    ownerKeys: ownerKeys.map((k) => ({ key: k.key, ownerId: k.owner_id, isPrimary: k.is_primary })),
    unitOwners: unitOwners.map((uo) => ({ unitId: uo.unit_id, ownerId: uo.owner_id })),
    receivables: receivables.map((r) => ({
      id: r.id, clientId: r.client_id, unitId: r.unit_id, demandRef: r.demand_ref, demandType: r.demand_type, period: r.period,
      amountCents: decimalToCents(r.amount), paidCents: decimalToCents(r.paid), dueDate: r.due_date, notes: r.notes,
    })),
  };
}

/** Headers, a suggested mapping and a suggested date format for a file. */
export function analyzeCsv(csvText: string, mapping?: Mapping) {
  const [headers = [], ...rows] = parseCsv(csvText);
  const finalMapping = mapping ?? suggestMapping(headers);
  const dueIndex = finalMapping.dueDate;
  const dates = dueIndex != null ? detectSlashOrder(rows.map((r) => r[dueIndex] ?? "")) : null;
  return { headers, rows, mapping: finalMapping, dates, sample: rows.slice(0, 5) };
}

export type PreviewInput = { csvText: string; mapping: Mapping; options: PlanOptions };

function signature(plan: Plan) {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 16);
}

export async function previewImport(input: PreviewInput) {
  const { headers, rows } = analyzeCsv(input.csvText, input.mapping);
  const missing = missingRequired(input.mapping);
  if (missing.length) return { error: `Map these fields first: ${missing.join(", ")}` } as const;
  const plan = planImport(headers, rows, input.mapping, await loadSnapshot(), input.options);
  return { plan, signature: signature(plan) } as const;
}

/**
 * Re-plans inside a transaction (with a lock so two imports can't interleave)
 * and refuses if the result differs from what staff previewed.
 */
export async function commitImport(input: PreviewInput & { signature: string; filename?: string }) {
  const { headers, rows } = analyzeCsv(input.csvText, input.mapping);
  const at = await now();
  return transaction(async (db) => {
    await db.query("select pg_advisory_xact_lock(4201)");
    const plan = planImport(headers, rows, input.mapping, await loadSnapshot(db), input.options);
    if (signature(plan) !== input.signature) {
      return { error: "The data changed since you previewed this import. Preview it again." } as const;
    }
    const importId = await applyPlan(db, plan, at, input);
    return { importId, plan } as const;
  });
}

async function applyPlan(db: Db, plan: Plan, at: Date, input: PreviewInput & { filename?: string }) {
  const refs = new Map<string, number>();
  const id = async (sql: string, params: unknown[]) => (await query<{ id: number }>(sql, params, db))[0].id;

  for (const c of plan.clients) {
    refs.set(c.ref, c.action === "create"
      ? await id("insert into clients (name, name_key) values ($1, $2) returning id", [c.name, c.ref.slice(7)])
      : c.id!);
  }
  for (const d of plan.developments) {
    refs.set(d.ref, d.action === "create"
      ? await id("insert into developments (client_id, name, name_key) values ($1, $2, $3) returning id", [refs.get(d.clientRef), d.name, d.ref.split("/")[1]])
      : d.id!);
  }
  for (const u of plan.units) {
    if (u.action === "create") {
      refs.set(u.ref, await id("insert into units (development_id, unit_ref, block) values ($1, $2, $3) returning id", [refs.get(u.devRef), u.unitRef, u.block]));
    } else {
      if (u.action === "update") await query("update units set block = $2, archived_at = null where id = $1", [u.id, u.block], db);
      refs.set(u.ref, u.id!);
    }
  }

  for (const o of plan.owners) {
    let ownerId = o.id;
    if (o.action === "create") {
      ownerId = await id(
        "insert into owners (full_name, email, phone, corr_address, import_values) values ($1, $2, $3, $4, $5) returning id",
        [o.fields.fullName, o.fields.email, o.fields.phone, o.fields.corrAddress, JSON.stringify(o.importValues)],
      );
      await addEvent(db, ownerId, "imported", `Imported from ${input.filename ?? "an export"}`, at, { units: o.unitLabels });
    } else if (o.action === "update") {
      await query(
        "update owners set full_name = $2, email = $3, phone = $4, corr_address = $5, import_values = $6 where id = $1",
        [o.id, o.fields.fullName, o.fields.email, o.fields.phone, o.fields.corrAddress, JSON.stringify(o.importValues)],
        db,
      );
      if (o.changes.length) await addEvent(db, o.id!, "import_updated", `Import updated: ${o.changes.join("; ")}`, at);
    }
    if (o.keptStaffEdits.length) await addEvent(db, ownerId!, "import_updated", `Import kept staff edits: ${o.keptStaffEdits.join("; ")}`, at);
    refs.set(o.ref, ownerId!);
    if (o.newKeys.includes(o.primaryKey)) {
      await query("update owner_import_keys set is_primary = false where owner_id = $1", [ownerId], db);
    }
    for (const key of o.newKeys) {
      await query("insert into owner_import_keys (key, owner_id, is_primary) values ($1, $2, $3) on conflict (key) do nothing", [key, ownerId, key === o.primaryKey], db);
    }
    const mergedHere = input.options.merges.some((m) => m.members.includes(`owner:${o.id}`) || m.members.some((k) => o.newKeys.includes(k)));
    if (mergedHere) {
      await addEvent(db, ownerId!, "merged", "Rows that looked like the same person were merged into this owner (confirmed by staff)", at, { keys: o.newKeys });
    }
  }

  for (const a of plan.unitOwnersAdd) {
    await query("insert into unit_owners (unit_id, owner_id) values ($1, $2) on conflict do nothing", [refs.get(a.unitRef), refs.get(a.ownerRef)], db);
    await addEvent(db, refs.get(a.ownerRef)!, "imported", `Listed as an owner of ${a.unitLabel}`, at);
  }
  for (const e of plan.unitOwnersEnd) {
    await query("update unit_owners set ended_at = $3 where unit_id = $1 and owner_id = $2 and ended_at is null", [e.unitId, e.ownerId, at], db);
    await addEvent(db, e.ownerId, "ownership_ended", `No longer listed as an owner of ${e.unitLabel} in the latest export`, at);
  }

  // Receivables: who to tell on their timeline.
  const ownersOfUnit = async (unitId: number) =>
    (await query<{ owner_id: number }>("select owner_id from unit_owners where unit_id = $1 and ended_at is null", [unitId], db)).map((r) => r.owner_id);

  for (const r of plan.receivables) {
    const unitId = refs.get(r.unitRef)!;
    const params = [refs.get(r.clientRef), unitId, r.demandRef, r.demandType, r.period, centsToDecimal(r.amountCents), centsToDecimal(r.paidCents), r.dueDate, r.notes];
    if (r.action === "create") {
      await query(
        `insert into receivables (client_id, unit_id, demand_ref, demand_type, period, amount, paid, due_date, notes)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, params, db);
    } else if (r.action === "update") {
      await query(
        `update receivables set unit_id = $2, demand_type = $4, period = $5, amount = $6, paid = $7, due_date = $8, notes = $9, updated_at = now()
         where client_id = $1 and demand_ref = $3`, params, db);
      for (const ownerId of await ownersOfUnit(unitId)) {
        await addEvent(db, ownerId, "import_updated", `${r.demandRef} updated: ${r.changes.join("; ")}`, at);
      }
    }
    if (r.disputeReason) {
      await query("update receivables set disputed = true, dispute_reason = $3 where client_id = $1 and demand_ref = $2", [refs.get(r.clientRef), r.demandRef, r.disputeReason], db);
      for (const ownerId of await ownersOfUnit(unitId)) {
        await addEvent(db, ownerId, "dispute_set", `${r.demandRef} marked disputed from the export's note: "${r.disputeReason}"`, at);
      }
    }
  }

  for (const f of plan.ownerFlags) {
    const ownerId = refs.get(f.ownerRef)!;
    if (f.flag === "do_not_contact") {
      await query("update owners set do_not_contact = true, dnc_reason = $2 where id = $1", [ownerId, f.note], db);
    } else if (f.flag === "deceased") {
      await query("update owners set deceased = true where id = $1", [ownerId], db);
    } else if (f.flag === "sold") {
      await query("update owners set sold_note = $2 where id = $1", [ownerId, f.note], db);
    }
    await addEvent(db, ownerId, "note_flag", `${FLAG_LABELS[f.flag]} (from the export's note: "${f.note}")`, at);
  }

  for (const m of plan.missingUnits.filter((u) => u.archive)) {
    await query("update units set archived_at = $2 where id = $1", [m.unitId, at], db);
    const owners = await query<{ owner_id: number }>("select owner_id from unit_owners where unit_id = $1 and ended_at is null", [m.unitId], db);
    for (const o of owners) await addEvent(db, o.owner_id, "import_updated", `${m.label} archived: it's no longer in the export`, at);
  }

  const summary = {
    rows: plan.rowCount,
    imported: plan.importedRowCount,
    skipped: plan.skipped.length,
    owners: countActions(plan.owners),
    receivables: countActions(plan.receivables),
    units: countActions(plan.units),
    archived: plan.missingUnits.filter((u) => u.archive).length,
  };
  const csvHash = createHash("sha256").update(input.csvText).digest("hex");
  return id(
    "insert into imports (filename, file_hash, summary, skipped_rows) values ($1, $2, $3, $4) returning id",
    [input.filename ?? null, csvHash, JSON.stringify(summary), JSON.stringify({ headers: plan.headers, rows: plan.skipped })],
  );
}

export function countActions(items: { action: string }[]) {
  return {
    create: items.filter((i) => i.action === "create").length,
    update: items.filter((i) => i.action === "update").length,
    unchanged: items.filter((i) => i.action === "unchanged").length,
  };
}
