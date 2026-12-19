// POST-SRV-OBAVIJESTI-KANALI: the value of notifications.reminder_offsets as
// the days before a deadline on which a reminder is made. Pure rules, no I/O.
// The push worker's app.worker_push_deadline_reminders reads the same row in SQL
// with the same map and the default 1_3 (migration 20261225420000): a change
// here needs a migration that changes it there (410-push-reminder-offsets.sql).
const OFFSET_DAYS: Readonly<Record<string, readonly number[]>> = Object.freeze({
  off: Object.freeze([]),
  "1": Object.freeze([1]),
  "3": Object.freeze([3]),
  "7": Object.freeze([7]),
  "1_3": Object.freeze([1, 3]),
  "1_3_7": Object.freeze([1, 3, 7]),
});

/** The days of a chosen value; a value outside the closed list gives none. */
export function reminderDays(offset: unknown): readonly number[] {
  return typeof offset === "string" && Object.hasOwn(OFFSET_DAYS, offset)
    ? (OFFSET_DAYS[offset] as readonly number[])
    : [];
}

/** Is a reminder due when `daysLeft` whole days remain to the deadline? */
export function isReminderDue(offset: unknown, daysLeft: number): boolean {
  return Number.isSafeInteger(daysLeft) && reminderDays(offset).includes(daysLeft);
}
