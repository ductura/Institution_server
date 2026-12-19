// POST-SRV-SAZETAK (Daniel 12. 12. 2026., settings and sounds): the schedule of
// the notification digest of one person, from their own personal rows. Pure
// rules, no I/O. The database makes the digest (institution.list_notification_digests,
// migration 20261225210000) with these values and its own clock.
import { defaultOf } from "./catalogue.ts";
import { timeZoneOf, type ZoneRow } from "./region.ts";

const FREQUENCIES = ["off", "daily", "weekly"] as const;
export type DigestFrequency = (typeof FREQUENCIES)[number];

export type DigestSchedule = {
  readonly frequency: DigestFrequency;
  /** The hour of the day (0 to 23) in timeZone at which a period starts. */
  readonly hour: number;
  readonly timeZone: string;
  /** The first day of a weekly period. */
  readonly weekStart: "monday" | "sunday";
};

const isFrequency = (value: unknown): value is DigestFrequency =>
  typeof value === "string" && (FREQUENCIES as readonly string[]).includes(value);

const isHour = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 23;

/** From the person's own personal rows; a missing or misfit value gives the default. */
export function digestScheduleOf(rows: readonly ZoneRow[]): DigestSchedule {
  const value = (key: string): unknown => rows.find((row) => row.key === key)?.value;
  const frequency = value("notifications.digest");
  const hour = value("notifications.digest_hour");
  const weekStart = value("locale.week_start");
  const fallbackFrequency = defaultOf("notifications.digest");
  const fallbackHour = defaultOf("notifications.digest_hour");
  return {
    frequency: isFrequency(frequency)
      ? frequency
      : isFrequency(fallbackFrequency)
        ? fallbackFrequency
        : "off",
    hour: isHour(hour) ? hour : isHour(fallbackHour) ? fallbackHour : 8,
    timeZone: timeZoneOf(rows),
    // locale.week_start holds monday or sunday; anything else is its default, monday.
    weekStart: weekStart === "sunday" ? "sunday" : "monday",
  };
}
