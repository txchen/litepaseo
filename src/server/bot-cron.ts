import { parseCronExpression, validateCronExpression } from "@getpaseo/protocol/schedule/cron-expression";
import { z } from "zod";
import { HttpError } from "./route-context.ts";

const minute = 60_000, day = 1440 * minute;

export const MISSED_RUN_GRACE_MS = 5 * minute;
const timestamp = z.iso.datetime({ offset: true });

function durationMs(value: string) {
  const match = /^([1-9]\d*)([mhd])$/.exec(value);
  if (!match) throw new HttpError(400, "Expected a positive duration such as 30m, 2h or 1d.");
  return Number(match[1]) * (match[2] === "d" ? day : match[2] === "h" ? 60 * minute : minute);
}

export function formatBotOnce(value: string, now = Date.now()) {
  if (!value.startsWith("+")) return `@once ${value}`;
  const target = new Date(now + durationMs(value.slice(1)));
  if (!Number.isFinite(target.getTime())) throw new HttpError(400, "Invalid relative run time.");
  return `@once ${target.toISOString()}`;
}

export function parseBotSchedule(cron: string) {
  if (cron.startsWith("@every ")) {
    const intervalMs = durationMs(cron.slice(7));
    if (intervalMs > 30 * day) throw new HttpError(400, "Interval must be between 1m and 30d.");
    return { kind: "interval", intervalMs } as const;
  }
  if (cron.startsWith("@once ")) {
    const iso = cron.slice(6).replace(/(T\d{2}:\d{2})(?=Z|[+-])/, "$1:00");
    if (!timestamp.safeParse(iso).success) throw new HttpError(400, "Expected an ISO timestamp with Z or a timezone offset.");
    return { kind: "once", targetMs: Date.parse(iso) } as const;
  }
  const error = validateCronExpression(cron);
  if (error) throw new HttpError(400, error);
  return { kind: "cron", fields: parseCronExpression(cron) } as const;
}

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

/** Strictly after `after`, except initial scheduling admits a recently missed one-time slot.
 * A repeated local cron minute belongs to its earlier occurrence. */
export function nextBotRun(cron: string, after: number, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone, { initial = false } = {}) {
  const parsed = parseBotSchedule(cron);
  if (parsed.kind === "interval") return after + parsed.intervalMs;
  if (parsed.kind === "once") {
    const eligible = initial ? after - parsed.targetMs <= MISSED_RUN_GRACE_MS : after < parsed.targetMs;
    return eligible ? parsed.targetMs : null;
  }
  const { fields } = parsed, wall = wallClock(timezone);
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
