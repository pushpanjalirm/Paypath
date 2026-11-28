// Resend posts here when someone replies to one of our emails (email.received).
// `npm run email:simulate-reply` posts the same shape locally.
//
// 1. Verify the svix signature against the raw body (reject forgeries).
// 2. Fetch the reply's content with getReceivedEmail().
// 3. Match it to an owner by the reply+<token>@ address we put in Reply-To.
//    No match: it's kept as an unmatched reply for staff to attach (rule 7).
// 4. Idempotent: the Resend email id is unique on messages, so a webhook that
//    arrives twice (or two racing) is stored once. If fetching fails we return
//    500 and record nothing, so Resend's retry gets a clean second chance.

import { Webhook } from "svix";

import { receiveReply } from "@/server/messaging";

type ReceivedEvent = {
  type: string;
  data: { email_id: string; to?: string[]; received_for?: string[] };
};

export async function POST(req: Request) {
  const raw = await req.text();
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "RESEND_WEBHOOK_SECRET is not set" }, { status: 500 });

  let event: ReceivedEvent;
  try {
    new Webhook(secret).verify(raw, {
      "svix-id": req.headers.get("svix-id") ?? "",
      "svix-timestamp": req.headers.get("svix-timestamp") ?? "",
      "svix-signature": req.headers.get("svix-signature") ?? "",
    });
    event = JSON.parse(raw) as ReceivedEvent;
  } catch {
    return Response.json({ error: "Invalid signature" }, { status: 401 });
  }

  if (event.type !== "email.received") return Response.json({ ignored: event.type });
  if (!event.data?.email_id) return Response.json({ error: "No email_id" }, { status: 400 });

  try {
    const result = await receiveReply(event.data.email_id, event.data);
    return Response.json(result);
  } catch (error) {
    console.error("[webhook] could not process reply", error);
    return Response.json({ error: "Could not process the reply yet; please retry" }, { status: 500 });
  }
}

