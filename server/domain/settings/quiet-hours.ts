// POST-SRV-TIHI-SATI (Daniel 12. 12. 2026., settings and sounds): quiet hours.
// In quiet hours a notification is still stored in the app, but reminders, push
// and e-mail wait for the end of the period; mandatory kinds go at once. Pure
// rules, no I/O. The wall clock is read in the person's own time zone (timeZoneOf),
// so summer time moves the period with the clock, never the host's zone.
import { MANDATORY_NOTIFICATION_KINDS, defaultOf } from "./catalogue.ts";
import { timeZoneOf, wallParts, type ZoneRow } from "./region.ts";

const MINUTE_MS = 60_000;
// A period is at most a weekend plus a night; the search never goes past 4 days.
const SEARCH_LIMIT_MINUTES = 4 * 24 * 60;

/** The quiet-hours settings of one person, already on the catalogue's bounds. */
export type QuietHours = {
  readonly enabled: boolean;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly weekend: boolean;
  readonly timeZone: string;
};

const minuteOf = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1439
    ? value
    : fallback;

/** From the person's own personal rows; a missing or misfit value gives the default. */
export function quietHoursOf(rows: readonly ZoneRow[]): QuietHours {
  const value = (key: string): unknown => rows.find((row) => row.key === key)?.value;
  const flag = (key: string): boolean => {
    const stored = value(key);
    return typeof stored === "boolean" ? stored : defaultOf(key) === true;
  };
  return {
    enabled: flag("notifications.quiet.enabled"),
    startMinute: minuteOf(
      value("notifications.quiet.start_minute"),
      minuteOf(defaultOf("notifications.quiet.start_minute"), 1320),
    ),
    endMinute: minuteOf(
      value("notifications.quiet.end_minute"),
      minuteOf(defaultOf("notifications.quiet.end_minute"), 420),
    ),
    weekend: flag("notifications.quiet.weekend"),
    timeZone: timeZoneOf(rows),
  };
}

/** Is this instant (epoch ms) inside quiet hours? Off, or a bad instant: no. */
export function isQuietAt(quiet: QuietHours, epochMs: number): boolean {
  if (!quiet.enabled) return false;
  const parts = wallParts(epochMs, quiet.timeZone);
  if (parts === null) return false;
  if (quiet.weekend && (parts.weekday === 0 || parts.weekday === 6)) return true;
  const { startMinute: start, endMinute: end } = quiet;
  if (start === end) return false; // an empty window, not a whole day
  return start < end
    ? parts.minuteOfDay >= start && parts.minuteOfDay < end
    : parts.minuteOfDay >= start || parts.minuteOfDay < end;
}

/** Kinds that never wait: the mandatory ones (account security, deadline decision, notice). */
export function waitsForQuietEnd(kind: unknown): boolean {
  return typeof kind === "string" && !MANDATORY_NOTIFICATION_KINDS.has(kind);
}

/**
 * When may a reminder, push or e-mail of `kind` go, given it is made at `nowMs`?
 * Now (the same instant) when the kind is mandatory or it is not quiet; else the
 * first whole minute after the quiet period ends. The in-app row is never held
 * back: this is only for the other channels.
 */
export function deliverAtMs(quiet: QuietHours, kind: unknown, nowMs: number): number {
  if (!Number.isFinite(nowMs) || !waitsForQuietEnd(kind) || !isQuietAt(quiet, nowMs)) return nowMs;
  const start = Math.floor(nowMs / MINUTE_MS) * MINUTE_MS;
  for (let step = 1; step <= SEARCH_LIMIT_MINUTES; step += 1) {
    const at = start + step * MINUTE_MS;
    if (!isQuietAt(quiet, at)) return at;
  }
  return nowMs; // unreachable: no setting keeps a whole 4 days quiet; never hold forever
}
