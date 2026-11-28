import { handler, json } from "@/server/http";
import { query } from "@/server/sql";

// Replies that couldn't be matched to an owner (rule 7: never lost).
export const GET = handler(async () =>
  json({
    replies: await query(
      `select id, from_email, to_email, subject, body, at from messages
       where direction = 'in' and owner_id is null order by at desc`),
  }));
