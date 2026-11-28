// Import rules 1-4, run against the real sample exports in data/.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { parseCsv } from "../csv";
import { applyPlanToSnapshot } from "./apply-memory";
import { suggestMapping } from "./fields";
import { emptySnapshot, planImport, type PlanOptions, type Snapshot } from "./plan";

const load = (file: string) => {
  const [headers, ...rows] = parseCsv(readFileSync(path.join(process.cwd(), "data", file), "utf8"));
  return { headers, rows, mapping: suggestMapping(headers) };
};
const first = load("owners-and-receivables.csv");
const update = load("owners-and-receivables-update.csv");
const opts = (o: Partial<PlanOptions> = {}): PlanOptions => ({ slashOrder: "DMY", merges: [], archiveUnitIds: [], ...o });
const plan = (file: typeof first, snapshot: Snapshot = emptySnapshot(), o?: Partial<PlanOptions>) =>
  planImport(file.headers, file.rows, file.mapping, snapshot, opts(o));
const changes = (p: ReturnType<typeof plan>) =>
  [...p.clients, ...p.developments, ...p.units, ...p.owners, ...p.receivables].filter((x) => x.action !== "unchanged").length +
  p.unitOwnersAdd.length + p.unitOwnersEnd.length;
const skipReason = (p: ReturnType<typeof plan>, demandRef: string) =>
  p.skipped.filter((s) => s.values[first.mapping.demandRef!] === demandRef).map((s) => s.reasons.join("; "));

describe("column mapping", () => {
  it("pre-fills every column of the sample export", () => {
    assert.deepEqual(Object.values(first.mapping).filter((v) => v == null), []);
    assert.equal(first.headers[first.mapping.owner1!], "Owner 1");
    assert.equal(first.headers[first.mapping.owner2!], "Owner 2");
    assert.equal(first.headers[first.mapping.email!], "Owner Email");
  });
});

describe("first import: messy rows", () => {
  const p = plan(first);

  it("skips rows it can't be sure of, with a reason (rule 1)", () => {
    assert.match(skipReason(p, "D-1021")[0], /1\.340,00.*ambiguous/);
    assert.match(skipReason(p, "D-1154")[0], /Amount is blank/);
    assert.match(skipReason(p, "D-1161")[0], /not a number/);
    assert.match(skipReason(p, "D-1182")[0], /31\/09\/2026.*doesn't exist/);
    assert.match(skipReason(p, "D-1133")[0], /Unit ref is blank/);
  });

  it("imports one copy of an exact duplicate row", () => {
    assert.match(skipReason(p, "D-1042")[0], /Exact duplicate/);
    assert.equal(p.receivables.filter((r) => r.demandRef === "D-1042").length, 1);
  });

  it("skips both versions of a demand that appears twice with different amounts", () => {
    assert.equal(skipReason(p, "D-1049").length, 2);
    assert.ok(!p.receivables.some((r) => r.demandRef === "D-1049"));
  });

  it("skips ambiguous dates when staff haven't chosen a format", () => {
    const unsure = plan(first, emptySnapshot(), { slashOrder: null });
    assert.ok(unsure.skipped.some((s) => s.reasons.some((r) => /day\/month or month\/day/.test(r))));
    assert.ok(unsure.skipped.length > p.skipped.length);
  });

  it("tidies what it is sure of and lists it", () => {
    const notes = p.tidied.flatMap((t) => t.notes).join("\n");
    assert.match(notes, /FERGAL QUINN.*Fergal Quinn/);
    assert.match(notes, /€1,495\.00/);
    assert.match(notes, /1 Oct 2026/);
    assert.match(notes, /Harbourview.*Harbour View/);
    assert.equal(p.developments.filter((d) => d.name === "Harbour View").length, 1);
  });

  it("never merges people just because they share an email (rule 2)", () => {
    const sharing = p.owners.filter((o) => o.fields.email === "liam.gallagher26@example.com").map((o) => o.fields.fullName);
    assert.deepEqual(sharing.sort(), ["Liam Gallagher", "Úna Daly"]);
    assert.deepEqual(p.sharedEmails.map((s) => s.email), ["liam.gallagher26@example.com"]);
    assert.ok(!p.mergeSuggestions.some((s) => s.members.some((m) => m.name === "Liam Gallagher")));
  });

  it("treats the same name and email as the same person despite case and spaces", () => {
    assert.equal(p.owners.filter((o) => o.fields.fullName === "Aoife Byrne").length, 1);
    assert.equal(p.owners.filter((o) => o.fields.fullName === "Sorcha Mac Giolla").length, 1);
  });

  it("suggests, but doesn't make, a merge for the same name with a different or no email", () => {
    const declan = p.mergeSuggestions.find((s) => s.members.every((m) => m.name === "Declan Kennedy"));
    assert.ok(declan, "Declan Kennedy suggestion");
    assert.equal(declan.members.length, 2);
    assert.equal(p.owners.filter((o) => o.fields.fullName === "Declan Kennedy").length, 2);
  });

  it("merges only when staff confirm, keeping the chosen person's details", () => {
    const s = p.mergeSuggestions.find((x) => x.members.every((m) => m.name === "Declan Kennedy"))!;
    const withEmail = s.members.find((m) => m.email)!;
    const merged = plan(first, emptySnapshot(), { merges: [{ members: s.members.map((m) => m.member), primary: withEmail.member }] });
    const declans = merged.owners.filter((o) => o.fields.fullName === "Declan Kennedy");
    assert.equal(declans.length, 1);
    assert.equal(declans[0].fields.email, "declan.kennedy28@example.com");
    assert.equal(declans[0].unitLabels.length, 2);
  });

  it("flags owners with no usable email", () => {
    const names = p.ownersWithoutEmail.map((o) => o.name).sort();
    assert.deepEqual(names, ["Declan Kennedy", "Emer O'Brien", "Gráinne Nolan", "Pádraig Murphy"]);
  });

  it("adds a joint owner from Owner 2", () => {
    const add = p.unitOwnersAdd.filter((a) => a.unitLabel.startsWith("HA-A04")).map((a) => a.ownerName).sort();
    assert.deepEqual(add, ["Emer O'Brien", "Niamh Kelly"]);
  });

  it("turns notes into flags without losing them (rule 4)", () => {
    const flags = p.ownerFlags.map((f) => `${f.ownerName}:${f.flag}`).sort();
    assert.deepEqual(flags, ["Cathal Lynch:sold", "Eoin Fitzgerald:do_not_contact", "Róisín Ní Bhriain:deceased"]);
    const d1091 = p.receivables.find((r) => r.demandRef === "D-1091")!;
    assert.match(d1091.disputeReason!, /water ingress/);
    assert.equal(p.receivables.find((r) => r.demandRef === "D-1119")!.notes, "Refund of 2025 overcharge");
  });

  it("keeps credit notes negative and records overpayments", () => {
    assert.equal(p.receivables.find((r) => r.demandRef === "D-1119")!.amountCents, -12000);
    assert.ok(p.tidied.some((t) => t.notes.some((n) => /overpayment of €125\.00/.test(n))));
  });
});

describe("importing again (rule 3)", () => {
  const p1 = plan(first);
  const afterFirst = applyPlanToSnapshot(emptySnapshot(), p1);

  it("changes nothing when the same file is imported twice", () => {
    const again = plan(first, afterFirst);
    assert.equal(changes(again), 0);
    assert.equal(again.mergeSuggestions.length, 0, "suggestions already decided aren't repeated");
    const twice = applyPlanToSnapshot(afterFirst, again);
    assert.equal(twice.owners.length, afterFirst.owners.length);
    assert.equal(twice.receivables.length, afterFirst.receivables.length);
    assert.equal(twice.units.length, afterFirst.units.length);
  });

  it("updates from the corrected export rather than duplicating", () => {
    const p2 = plan(update, afterFirst);
    const after = applyPlanToSnapshot(afterFirst, p2);
    // Rows skipped the first time are now fixed and imported.
    for (const ref of ["D-1021", "D-1049", "D-1133", "D-1154", "D-1161", "D-1182"]) {
      assert.equal(p2.receivables.find((r) => r.demandRef === ref)?.action, "create", ref);
    }
    assert.equal(p2.skipped.length, 0);
    // Payments came in.
    assert.match(p2.receivables.find((r) => r.demandRef === "D-1273")!.changes.join(), /paid €0\.00 → €1,150\.00/);
    assert.match(p2.receivables.find((r) => r.demandRef === "D-1210")!.changes.join(), /paid €0\.00 → €500\.00/);
    // One email changed: same person, same unit, updated in place.
    const deirdre = p2.owners.find((o) => o.fields.fullName === "Deirdre Dunne")!;
    assert.equal(deirdre.action, "update");
    assert.equal(deirdre.fields.email, "deirdre.dunne.home@example.com");
    // A fixed email.
    assert.equal(p2.owners.find((o) => o.fields.fullName === "Pádraig Murphy")!.fields.email, "padraig.murphy6@example.com");
    // No duplicate receivables or owners for anyone already there.
    const refs = after.receivables.map((r) => r.demandRef);
    assert.equal(new Set(refs).size, refs.length);
    assert.equal(after.owners.filter((o) => o.fullName === "Deirdre Dunne").length, 1);
  });

  it("moves a unit to its new owner", () => {
    const p2 = plan(update, afterFirst);
    assert.deepEqual(p2.unitOwnersEnd.map((e) => `${e.ownerName}@${e.unitLabel}`), ["Cathal Lynch@RI-N04, Riverside Quarter"]);
    assert.ok(p2.unitOwnersAdd.some((a) => a.ownerName === "Ruth Delaney" && a.unitLabel.startsWith("RI-N04")));
  });

  it("lists units missing from the new file and archives only if staff choose", () => {
    const p2 = plan(update, afterFirst);
    assert.deepEqual(p2.missingUnits.map((u) => u.label), ["MI-106, Millbrook Court"]);
    assert.equal(applyPlanToSnapshot(afterFirst, p2).units.find((u) => u.unitRef === "MI-106")!.archived, false);
    const unitId = p2.missingUnits[0].unitId;
    const archived = applyPlanToSnapshot(afterFirst, plan(update, afterFirst, { archiveUnitIds: [unitId] }));
    assert.equal(archived.units.find((u) => u.id === unitId)!.archived, true);
  });

  it("asks staff about a second version of an owner's email in the same file", () => {
    const p2 = plan(update, afterFirst);
    const una = p2.mergeSuggestions.find((s) => s.members.some((m) => m.name === "Úna Daly"));
    assert.ok(una);
    assert.ok(una.members.some((m) => m.existing));
    assert.match(una.reason, /phone/);
  });

  it("keeps a staff edit through a re-import when the file didn't change that field", () => {
    const edited = structuredClone(afterFirst);
    const fiona = edited.owners.find((o) => o.fullName === "Fiona Tierney")!;
    fiona.email = "fiona.new@example.com"; // staff correction, import_values untouched
    const p2 = plan(update, edited);
    const op = p2.owners.find((o) => o.id === fiona.id)!;
    assert.equal(op.fields.email, "fiona.new@example.com");
    assert.equal(op.keptStaffEdits.length, 1);
  });

  it("lets the file win when the file itself changed the field", () => {
    const edited = structuredClone(afterFirst);
    const deirdre = edited.owners.find((o) => o.fullName === "Deirdre Dunne")!;
    deirdre.email = "staff.typed@example.com";
    const op = plan(update, edited).owners.find((o) => o.id === deirdre.id)!;
    assert.equal(op.fields.email, "deirdre.dunne.home@example.com");
  });

  it("doesn't re-flag a dispute staff cleared when the note hasn't changed", () => {
    const p2 = plan(update, afterFirst);
    assert.equal(p2.receivables.find((r) => r.demandRef === "D-1091")!.disputeReason, null);
    assert.equal(p2.ownerFlags.find((f) => f.ownerName === "Eoin Fitzgerald"), undefined);
  });
});
