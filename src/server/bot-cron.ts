import { parseCronExpression, validateCronExpression } from "@getpaseo/protocol/schedule/cron-expression";
import { HttpError } from "./route-context.ts";

const minute = 60_000, day = 1440 * minute;

function wallClock(timeZone: string) {
  let formatter: Intl.DateTimeFormat;
  try {
    // Intl also accepts fixed offsets, which are not IANA zone names.
    if (/^[+-]/.test(timeZone)) throw new RangeError();
    formatter = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric",
      day: "numeric", hour: "numeric", minute: "numeric" });
  } catch { throw new HttpError(400, "Invalid IANA timezone."); }
  return (utc: number) => {
    const parts: Record<string, number> = {};
    for (const p of formatter.formatToParts(utc)) if (p.type !== "literal") parts[p.type] = Number(p.value);
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  };
}

/** First UTC minute strictly after `after`. A repeated local minute belongs to its earlier occurrence. */
export function nextBotRun(cron: string, after: number, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const error = validateCronExpression(cron);
  if (error) throw new HttpError(400, error);
  const fields = parseCronExpression(cron), wall = wallClock(timezone);
  const [, , domRaw, , dowRaw] = cron.trim().split(/\s+/);
  const domWild = domRaw === "*", dowWild = dowRaw === "*";
  const end = new Date(after);
  end.setUTCFullYear(end.getUTCFullYear() + 4);
  for (let utc = (Math.floor(after / minute) + 1) * minute; utc <= end.getTime();) {
    const slot = wall(utc), local = new Date(slot);
    const dom = fields.dayOfMonth.matches(local.getUTCDate()), dow = fields.dayOfWeek.matches(local.getUTCDay());
    const dateMatches = fields.month.matches(local.getUTCMonth() + 1) &&
      (domWild || dowWild ? dom && dow : dom || dow);
    const hour = local.getUTCHours(), min = local.getUTCMinutes();
    let step = 1;
    if (!dateMatches) step = 1440 - hour * 60 - min;
    else if (!fields.hour.matches(hour)) step = 60 - min;
    else if (fields.minute.matches(min)) {
      // Also works across calls/restarts inside a fold, including non-hour offset changes.
      const priorOffset = wall(utc - day) - (utc - day), earlier = slot - priorOffset;
      if (earlier >= utc || wall(earlier) !== slot) return utc;
    }
    // Jump over ineligible days/hours only within a constant-offset interval. At an
    // offset boundary walk actual UTC minutes, never synthesize a nonexistent time.
    if (step > 1 && wall(utc + step * minute) !== slot + step * minute) step = 1;
    utc += step * minute;
  }
  throw new HttpError(400, "Cron has no matching time in the next four years.");
}
