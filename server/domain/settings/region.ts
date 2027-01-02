// POST-SRV-REGIJA-KLJUCEVI (Daniel 12. 12. 2026.): the personal keys of the
// region and the pure rule that gives a user's time zone, which reminders and
// quiet hours use. No I/O and no Intl: the zone rule is written out, so the
// host's own zone never matters.

/** Europe/Zagreb is the default; the list is closed: European zones and UTC. */
export const DEFAULT_TIME_ZONE = "Europe/Zagreb";
export const TIME_ZONES: readonly string[] = Object.freeze([
  "Europe/Zagreb",
  "UTC",
  "Europe/Amsterdam",
  "Europe/Athens",
  "Europe/Belgrade",
  "Europe/Berlin",
  "Europe/Brussels",
  "Europe/Bucharest",
  "Europe/Budapest",
  "Europe/Copenhagen",
  "Europe/Dublin",
  "Europe/Helsinki",
  "Europe/Istanbul",
  "Europe/Kyiv",
  "Europe/Lisbon",
  "Europe/Ljubljana",
  "Europe/London",
  "Europe/Madrid",
  "Europe/Oslo",
  "Europe/Paris",
  "Europe/Prague",
  "Europe/Rome",
  "Europe/Sarajevo",
  "Europe/Skopje",
  "Europe/Sofia",
  "Europe/Stockholm",
  "Europe/Vienna",
  "Europe/Warsaw",
  "Europe/Zurich",
]);

/** dd.mm.gggg., gggg-mm-dd and d. mjesec gggg. */
export const DATE_FORMATS: readonly string[] = Object.freeze([
  "dd.mm.yyyy",
  "yyyy-mm-dd",
  "d.month.yyyy",
]);
export const TIME_FORMATS: readonly string[] = Object.freeze(["24h", "12h"]);
export const WEEK_STARTS: readonly string[] = Object.freeze(["monday", "sunday"]);

/** One personal row, as far as the zone rule reads it. */
export type ZoneRow = { readonly key: string; readonly value: unknown };

/**
 * The time zone of a user from their own personal rows: the stored value when
 * it is on the closed list, else Europe/Zagreb (a missing row, a foreign key,
 * or a value that no longer fits all give the default).
 */
export function timeZoneOf(rows: readonly ZoneRow[]): string {
  const row = rows.find((candidate) => candidate.key === "locale.time_zone");
  return typeof row?.value === "string" && TIME_ZONES.includes(row.value)
    ? row.value
    : DEFAULT_TIME_ZONE;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

const HOUR_MS = 3_600_000;

// Standard offset in hours of each zone; every zone but UTC and Istanbul (fixed
// +3 since 2016) follows the EU rule: summer time (one hour more) from 01:00
// UTC on the last Sunday of March to 01:00 UTC on the last Sunday of October.
const WET = ["Europe/Dublin", "Europe/Lisbon", "Europe/London"];
const EET = ["Europe/Athens", "Europe/Bucharest", "Europe/Helsinki", "Europe/Kyiv", "Europe/Sofia"];

function standardHours(zone: string): number {
  if (zone === "UTC") return 0;
  if (zone === "Europe/Istanbul") return 3;
  if (WET.includes(zone)) return 0;
  return EET.includes(zone) ? 2 : 1;
}

/** 01:00 UTC on the last Sunday of a month (0-based), as epoch milliseconds. */
function lastSundayOneUtc(year: number, month: number): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0));
  return Date.UTC(year, month, lastDay.getUTCDate() - lastDay.getUTCDay(), 1);
}

function offsetMs(epochMs: number, zone: string): number {
  const base = standardHours(zone) * HOUR_MS;
  if (zone === "UTC" || zone === "Europe/Istanbul") return base;
  const year = new Date(epochMs).getUTCFullYear();
  const summer = epochMs >= lastSundayOneUtc(year, 2) && epochMs < lastSundayOneUtc(year, 9);
  return base + (summer ? HOUR_MS : 0);
}

/** Whether summer time holds in a zone of the list at an instant; null off the list or for a bad instant. */
export function summerTimeAt(epochMs: number, zone: string): boolean | null {
  if (!Number.isFinite(epochMs) || !TIME_ZONES.includes(zone)) return null;
  return offsetMs(epochMs, zone) !== standardHours(zone) * HOUR_MS;
}

/** The wall clock of an instant in a zone of the list; null off the list or for a bad instant. */
export function wallParts(
  epochMs: number,
  zone: string,
): { readonly minuteOfDay: number; readonly weekday: number } | null {
  if (!Number.isFinite(epochMs) || !TIME_ZONES.includes(zone)) return null;
  const wall = new Date(epochMs + offsetMs(epochMs, zone));
  return { minuteOfDay: wall.getUTCHours() * 60 + wall.getUTCMinutes(), weekday: wall.getUTCDay() };
}

/** The wall date of an instant in a zone of the list; null for an instant or zone that is none. */
export function wallDate(
  epochMs: number,
  zone: string,
): { readonly day: number; readonly month: number; readonly year: number } | null {
  if (!Number.isFinite(epochMs) || !TIME_ZONES.includes(zone)) return null;
  const wall = new Date(epochMs + offsetMs(epochMs, zone));
  return { day: wall.getUTCDate(), month: wall.getUTCMonth() + 1, year: wall.getUTCFullYear() };
}

/**
 * The instant of a wall time ("YYYY-MM-DDTHH:MM") in a zone of the list, as
 * ISO 8601 UTC; null for text that is not a real wall time or a zone off the
 * list. In the hour skipped by the change to summer time the reminder falls
 * at the same minute after the gap (the offset before the change is applied);
 * in the hour that occurs twice at the end of summer time the first one holds.
 */
export function wallInstant(local: string, zone: string): string | null {
  const match = LOCAL.exec(local);
  if (match === null || !TIME_ZONES.includes(zone)) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(wall);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour
  )
    return null;
  const before = offsetMs(wall - 36 * HOUR_MS, zone);
  const after = offsetMs(wall + 36 * HOUR_MS, zone);
  // The candidates are the instants that read this wall time; the earliest
  // wins (the first of a repeated hour). None: the wall time is in the gap.
  const candidates = [...new Set([before, after])]
    .map((offset) => wall - offset)
    .filter((epoch) => offsetMs(epoch, zone) === wall - epoch)
    .sort((a, b) => a - b);
  const epoch = candidates[0] ?? wall - before;
  return new Date(epoch).toISOString();
}
