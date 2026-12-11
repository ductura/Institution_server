/**
 * NF-O-ALARMI-SRV (Ductus#2064): the operator's board of alarms and incidents
 * (migration 20261221990000_ops_alarm_board.sql). The same rules as the
 * database's checks, so the server refuses what the database would and names
 * nothing the database could not hold. An alarm stays a kind of the system
 * (alarm.ts); an incident names at most an institution, never a person, a
 * work or a submission (PRODUCT §3, §5).
 */

/** The states of an incident; "resolved" closes it for good. */
export const OPS_INCIDENT_STATES = [
  "investigating",
  "identified",
  "monitoring",
  "resolved",
] as const;
export type OpsIncidentState = (typeof OPS_INCIDENT_STATES)[number];

/** What the operator's journal records. */
export const OPS_JOURNAL_KINDS = [
  "alarm_acknowledged",
  "incident_opened",
  "incident_updated",
] as const;
export type OpsJournalKind = (typeof OPS_JOURNAL_KINDS)[number];

/** The longest note of the operator, in characters (code points). */
export const OPS_NOTE_MAX = 2000;
/** The longest public message for the institutions, in characters (code points). */
export const OPS_PUBLIC_MESSAGE_MAX = 500;
/** How long a resolved incident's public message is still shown, in days. */
export const OPS_NOTICE_RESOLVED_DAYS = 7;

/** A control character other than the line feed (U+000A): U+0000 to U+001F and U+007F. */
function isControl(codePoint: number): boolean {
  return (codePoint <= 0x1f && codePoint !== 0x0a) || codePoint === 0x7f;
}
// The database trims spaces only (btrim); the server refuses any whitespace at
// either end, so it is never looser.
const EDGE_SPACE = /^\s|\s$/u;

/**
 * An operator's text the database takes: 1 to `max` characters, no control
 * character but the line feed, no whitespace at either end.
 */
export function isOperatorText(value: unknown, max: number): value is string {
  if (typeof value !== "string") return false;
  const characters = [...value];
  return (
    characters.length >= 1 &&
    characters.length <= max &&
    !characters.some((character) => isControl(character.codePointAt(0)!)) &&
    !EDGE_SPACE.test(value)
  );
}

export function isOpsIncidentState(value: unknown): value is OpsIncidentState {
  return typeof value === "string" && (OPS_INCIDENT_STATES as readonly string[]).includes(value);
}

/** An incident opens in any state but resolved. */
export function canOpenIn(state: unknown): state is Exclude<OpsIncidentState, "resolved"> {
  return isOpsIncidentState(state) && state !== "resolved";
}

export function isOpsJournalKind(value: unknown): value is OpsJournalKind {
  return typeof value === "string" && (OPS_JOURNAL_KINDS as readonly string[]).includes(value);
}

/**
 * The shape a journal row must have, as the database's check: an
 * acknowledgment names its alarm and nothing else; an opening or update names
 * its incident, its state and its note.
 */
export function journalShapeHolds(entry: {
  readonly kind: OpsJournalKind;
  readonly alarmId: string | null;
  readonly incidentId: string | null;
  readonly state: OpsIncidentState | null;
  readonly note: string | null;
  readonly publicMessage: string | null;
}): boolean {
  if (entry.kind === "alarm_acknowledged") {
    return (
      entry.alarmId !== null &&
      entry.incidentId === null &&
      entry.state === null &&
      entry.note === null &&
      entry.publicMessage === null
    );
  }
  return entry.incidentId !== null && entry.state !== null && entry.note !== null;
}
