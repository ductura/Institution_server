// STU-KALENDAR-VEZA (Ductus#2071): the iCalendar (RFC 5545) text of a student's
// deadline feed. Pure: the deadlines, the words and the instant come in, the
// text goes out. One VEVENT per deadline at its exact instant in UTC with no
// end (an event of no length, RFC 5545 3.6.1), the assignment's title and its
// course only: no name or id of a person and no state of a submission ever
// reach the feed. Lines end in CRLF and are folded at 75 octets without
// splitting a code point (3.1); text values are escaped (3.3.11).

/** One deadline of the feed, as the database port hands it over. */
export type CalendarDeadline = {
  readonly assignmentId: string;
  /** The course; null for the assignment of a mentorship. */
  readonly courseName: string | null;
  readonly title: string;
  /** Date.toISOString of the effective deadline. */
  readonly dueAt: string;
};

/** The words of the feed, from the message catalogue (locales, calendarFeed). */
export type CalendarWords = {
  /** The name a calendar application shows for the subscription. */
  readonly calendarName: string;
  /** The title of an event; `{title}` is the assignment's title. */
  readonly summary: string;
  /** The description of the deadline of a mentorship, which has no course. */
  readonly mentorship: string;
};

/** The product identifier of the feed (RFC 5545 3.7.3). */
export const CALENDAR_PRODID = "-//Ductura//Rokovi//HR";
/** How often a calendar application is asked to read the feed again. */
export const CALENDAR_REFRESH = "PT1H";

const MAX_OCTETS = 75;
const encoder = new TextEncoder();

/** A TEXT value (RFC 5545 3.3.11): backslash, semicolon, comma and line breaks escaped; other controls dropped. */
export function icsEscapeText(value: string): string {
  return value
    .replace(/\r\n?/gu, "\n")
    .replace(/[\\;,\n]/gu, (c) => (c === "\n" ? "\\n" : `\\${c}`))
    .replace(/[\u0000-\u001f\u007f]/gu, "")
    .replace(/\p{Cs}/gu, "�");
}

/** One content line folded at 75 octets: continuations start with one space (3.1). */
export function icsFoldLine(line: string): string {
  if (encoder.encode(line).byteLength <= MAX_OCTETS) return line;
  const parts: string[] = [];
  let current = "";
  let octets = 0;
  for (const point of line) {
    const size = encoder.encode(point).byteLength;
    // The first line holds 75 octets, each continuation 74 after its space.
    const room = parts.length === 0 ? MAX_OCTETS : MAX_OCTETS - 1;
    if (octets + size > room) {
      parts.push(current);
      current = "";
      octets = 0;
    }
    current += point;
    octets += size;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

/** A DATE-TIME in UTC (3.3.5 form 2), or null for an instant that cannot be read. */
export function icsUtcStamp(instant: string | Date): string | null {
  const date = typeof instant === "string" ? new Date(instant) : instant;
  if (Number.isNaN(date.getTime())) return null;
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/u, "Z")
    .replace(/[-:]/gu, "");
}

/**
 * The whole calendar. A deadline whose instant cannot be read is left out
 * (the port has already checked every row, so this never happens in use).
 */
export function renderDeadlineCalendar(
  deadlines: readonly CalendarDeadline[],
  words: CalendarWords,
  now: Date,
): string {
  const stamp = icsUtcStamp(now);
  if (stamp === null) throw new Error("the instant of the feed cannot be read");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${CALENDAR_PRODID}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscapeText(words.calendarName)}`,
    `X-PUBLISHED-TTL:${CALENDAR_REFRESH}`,
    `REFRESH-INTERVAL;VALUE=DURATION:${CALENDAR_REFRESH}`,
  ];
  for (const deadline of deadlines) {
    const start = icsUtcStamp(deadline.dueAt);
    if (start === null) continue;
    lines.push(
      "BEGIN:VEVENT",
      `UID:rok-${deadline.assignmentId}@ductura`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${start}`,
      `SUMMARY:${icsEscapeText(words.summary.replace("{title}", () => deadline.title))}`,
      `DESCRIPTION:${icsEscapeText(deadline.courseName ?? words.mentorship)}`,
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(icsFoldLine).join("\r\n")}\r\n`;
}
