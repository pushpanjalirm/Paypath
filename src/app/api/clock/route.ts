import { irishDate, isWithinContactHours } from "@/domain/time";
import { getClockSettings, now, setClock } from "@/server/clock";
import { badRequest, body, handler, json } from "@/server/http";

export const GET = handler(async () => {
  const settings = await getClockSettings();
  const at = await now();
  return json({ ...settings, now: at, irishDate: irishDate(at), withinContactHours: isWithinContactHours(at) });
});

export const POST = handler(async (req: Request) => {
  if (process.env.NODE_ENV === "production" && process.env.LEVYLINE_ALLOW_CLOCK !== "1") {
    return badRequest("The clock can only be changed in development", 403);
  }
  const input = await body<{ appNow?: string | null; dayMinutes?: number; frozen?: boolean; reset?: boolean; advanceMinutes?: number }>(req);
  if (input.advanceMinutes) {
    const at = await now();
    await setClock({ appNow: new Date(at.getTime() + input.advanceMinutes * 60_000).toISOString() });
  } else {
    await setClock(input);
  }
  return json({ ok: true });
});
