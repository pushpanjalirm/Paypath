import { isUsableEmail, parsePhone, tidyName } from "@/domain/parse";
import { now } from "@/server/clock";
import { addEvent } from "@/server/events";
import { badRequest, body, handler, idParam, json, type IdContext } from "@/server/http";
import { ownerDetail } from "@/server/owner-detail";
import { one, query, transaction } from "@/server/sql";

export const GET = handler(async (_req: Request, ctx: IdContext) => {
  const detail = await ownerDetail(await idParam(ctx));
  if (!detail) return badRequest("Owner not found", 404);
  return json(detail);
});

type Patch = {
  fullName?: string;
  email?: string | null;
  phone?: string | null;
  doNotContact?: boolean;
  dncReason?: string | null;
  automationPaused?: boolean;
  clearDeceased?: boolean;
  clearSold?: boolean;
};

// Staff actions on an owner. Contact edits don't touch import_values, which
// is how a later re-import knows these were staff changes and keeps them.
export const PATCH = handler(async (req: Request, ctx: IdContext) => {
  const id = await idParam(ctx);
  const patch = await body<Patch>(req);
  const at = await now();

  return transaction(async (db) => {
    const owner = await one<{ full_name: string; email: string | null; phone: string | null; do_not_contact: boolean; automation_paused: boolean }>(
      "select full_name, email, phone, do_not_contact, automation_paused from owners where id = $1 for update", [id], db);
    if (!owner) return badRequest("Owner not found", 404);

    if (patch.fullName !== undefined) {
      const name = tidyName(patch.fullName);
      if (!name.ok) return badRequest(name.error);
      if (name.value !== owner.full_name) {
        await query("update owners set full_name = $2 where id = $1", [id, name.value], db);
        await addEvent(db, id, "contact_updated", `Name changed from ${owner.full_name} to ${name.value}`, at);
      }
    }
    if (patch.email !== undefined) {
      const email = patch.email?.trim().toLowerCase() || null;
      if (email && !isUsableEmail(email)) return badRequest(`"${patch.email}" isn't a usable email address`);
      if (email !== owner.email) {
        await query("update owners set email = $2 where id = $1", [id, email], db);
        await addEvent(db, id, "contact_updated", `Email changed from ${owner.email ?? "none"} to ${email ?? "none"}`, at);
      }
    }
    if (patch.phone !== undefined) {
      const phone = parsePhone(patch.phone ?? "");
      if (!phone.ok) return badRequest(phone.error);
      if (phone.value !== owner.phone) {
        await query("update owners set phone = $2 where id = $1", [id, phone.value], db);
        await addEvent(db, id, "contact_updated", `Phone changed from ${owner.phone ?? "none"} to ${phone.value ?? "none"}`, at);
      }
    }
    if (patch.doNotContact !== undefined && patch.doNotContact !== owner.do_not_contact) {
      await query("update owners set do_not_contact = $2, dnc_reason = $3 where id = $1", [id, patch.doNotContact, patch.doNotContact ? patch.dncReason || "Set by staff" : null], db);
      await addEvent(db, id, patch.doNotContact ? "dnc_set" : "dnc_cleared",
        patch.doNotContact ? `Marked do not contact${patch.dncReason ? `: ${patch.dncReason}` : ""}` : "Do not contact cleared", at);
      if (patch.doNotContact) {
        // Rule 5: anything still waiting to go out is cancelled.
        await query("update messages set status = 'cancelled', last_error = 'Owner marked do not contact' where owner_id = $1 and status = 'queued'", [id], db);
      }
    }
    if (patch.automationPaused !== undefined && patch.automationPaused !== owner.automation_paused) {
      await query("update owners set automation_paused = $2, paused_reason = $3 where id = $1", [id, patch.automationPaused, patch.automationPaused ? "staff" : null], db);
      await addEvent(db, id, patch.automationPaused ? "automation_paused" : "automation_resumed",
        patch.automationPaused ? "Automated emails paused by staff" : "Automated emails resumed by staff", at);
      // Let held owners be re-checked straight away.
      if (!patch.automationPaused) await query("update automation_enrollments set updated_at = now() - interval '1 hour' where owner_id = $1 and status = 'active'", [id], db);
    }
    if (patch.clearDeceased) {
      await query("update owners set deceased = false where id = $1", [id], db);
      await addEvent(db, id, "note_flag", "Deceased flag cleared by staff", at);
    }
    if (patch.clearSold) {
      await query("update owners set sold_note = null where id = $1", [id], db);
      await addEvent(db, id, "note_flag", "Sold-unit flag cleared by staff", at);
    }
    return json({ ok: true });
  });
});
