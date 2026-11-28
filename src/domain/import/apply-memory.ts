// Applies a plan to an in-memory snapshot. Used by tests to check that
// importing the same file twice changes nothing, and that a corrected file
// updates rather than duplicates. The database applier (src/server/import.ts)
// performs the same operations in SQL.

import type { Plan, Snapshot } from "./plan";

export function applyPlanToSnapshot(before: Snapshot, plan: Plan): Snapshot {
  const s: Snapshot = structuredClone(before);
  let nextId = Math.max(0, ...[...s.clients, ...s.developments, ...s.units, ...s.owners, ...s.receivables].map((x) => x.id)) + 1;
  const refs = new Map<string, number>();

  for (const c of plan.clients) {
    if (c.action === "create") {
      const id = nextId++;
      s.clients.push({ id, name: c.name, nameKey: c.ref.slice("client:".length) });
      refs.set(c.ref, id);
    } else refs.set(c.ref, c.id!);
  }
  for (const d of plan.developments) {
    if (d.action === "create") {
      const id = nextId++;
      s.developments.push({ id, clientId: refs.get(d.clientRef)!, name: d.name, nameKey: d.ref.split("/")[1] });
      refs.set(d.ref, id);
    } else refs.set(d.ref, d.id!);
  }
  for (const u of plan.units) {
    if (u.action === "create") {
      const id = nextId++;
      s.units.push({ id, developmentId: refs.get(u.devRef)!, unitRef: u.unitRef, block: u.block, archived: false });
      refs.set(u.ref, id);
    } else {
      const unit = s.units.find((x) => x.id === u.id)!;
      unit.block = u.block;
      unit.archived = false;
      refs.set(u.ref, u.id!);
    }
  }
  for (const o of plan.owners) {
    let id = o.id;
    if (o.action === "create") {
      id = nextId++;
      s.owners.push({ id, ...o.fields, importValues: o.importValues });
    } else {
      const owner = s.owners.find((x) => x.id === o.id)!;
      Object.assign(owner, o.fields, { importValues: o.importValues });
    }
    refs.set(o.ref, id!);
    for (const key of o.newKeys) s.ownerKeys.push({ key, ownerId: id!, isPrimary: key === o.primaryKey });
  }
  for (const a of plan.unitOwnersAdd) s.unitOwners.push({ unitId: refs.get(a.unitRef)!, ownerId: refs.get(a.ownerRef)! });
  for (const e of plan.unitOwnersEnd) {
    s.unitOwners = s.unitOwners.filter((uo) => !(uo.unitId === e.unitId && uo.ownerId === e.ownerId));
  }
  for (const r of plan.receivables) {
    const fields = {
      clientId: refs.get(r.clientRef)!, unitId: refs.get(r.unitRef)!, demandRef: r.demandRef, demandType: r.demandType,
      period: r.period, amountCents: r.amountCents, paidCents: r.paidCents, dueDate: r.dueDate, notes: r.notes,
    };
    if (r.action === "create") s.receivables.push({ id: nextId++, ...fields });
    else Object.assign(s.receivables.find((x) => x.id === r.id)!, fields);
  }
  for (const m of plan.missingUnits) {
    if (m.archive) s.units.find((u) => u.id === m.unitId)!.archived = true;
  }
  return s;
}
