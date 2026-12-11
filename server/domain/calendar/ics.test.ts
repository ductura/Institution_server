// STU-KALENDAR-VEZA: the iCalendar text of the deadline feed, over invented deadlines.
import { describe, expect, it } from "vitest";

import { icsEscapeText, icsFoldLine, renderDeadlineCalendar, icsUtcStamp } from "./index.ts";

const WORDS = {
  calendarName: "Demo: rokovi",
  summary: "Rok: {title}",
  mentorship: "Mentorski rad",
};
const NOW = new Date("2026-12-11T09:00:00.123Z");
const COURSE = {
  assignmentId: "3b7e2f4a-9c1d-4e8b-a5f6-0d2c4b6a8e91",
  courseName: "Demo kolegij",
  title: "Demo esej",
  dueAt: "2026-12-18T22:59:00.000Z",
};
const MENTORSHIP = {
  assignmentId: "c4a1e9d2-7b3f-4a65-8e0c-1f2d3b4c5a69",
  courseName: null,
  title: "Demo završni rad",
  dueAt: "2027-01-15T11:00:00.000Z",
};
const octets = (line: string) => new TextEncoder().encode(line).byteLength;

describe("renderDeadlineCalendar", () => {
  it("writes one event per deadline in UTC, with only the title and the course", () => {
    const text = renderDeadlineCalendar([COURSE, MENTORSHIP], WORDS, NOW);
    expect(text.split("\r\n")).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Ductura//Rokovi//HR",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "X-WR-CALNAME:Demo: rokovi",
      "X-PUBLISHED-TTL:PT1H",
      "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
      "BEGIN:VEVENT",
      `UID:rok-${COURSE.assignmentId}@ductura`,
      "DTSTAMP:20261211T090000Z",
      "DTSTART:20261218T225900Z",
      "SUMMARY:Rok: Demo esej",
      "DESCRIPTION:Demo kolegij",
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
      "BEGIN:VEVENT",
      `UID:rok-${MENTORSHIP.assignmentId}@ductura`,
      "DTSTAMP:20261211T090000Z",
      "DTSTART:20270115T110000Z",
      "SUMMARY:Rok: Demo završni rad",
      "DESCRIPTION:Mentorski rad",
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ]);
  });

  it("is a valid empty calendar without deadlines", () => {
    const text = renderDeadlineCalendar([], WORDS, NOW);
    expect(text.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(text.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(text).not.toContain("VEVENT");
  });

  it("escapes a hostile title so it cannot add a property or an event", () => {
    const title = "A;B,C\\D\r\nEND:VEVENT\nBEGIN:VEVENT\u0007";
    const text = renderDeadlineCalendar([{ ...COURSE, title }], WORDS, NOW);
    expect(text).toContain("SUMMARY:Rok: A\\;B\\,C\\\\D\\nEND:VEVENT\\nBEGIN:VEVENT\r\n");
    expect(text.split("\r\n").filter((line) => line === "BEGIN:VEVENT")).toHaveLength(1);
  });

  it("does not expand a $ pattern of the title in the summary", () => {
    const text = renderDeadlineCalendar([{ ...COURSE, title: "$& $1 $$" }], WORDS, NOW);
    expect(text).toContain("SUMMARY:Rok: $& $1 $$\r\n");
  });

  it("leaves out a deadline whose instant cannot be read", () => {
    const text = renderDeadlineCalendar([{ ...COURSE, dueAt: "nije-trenutak" }], WORDS, NOW);
    expect(text).not.toContain("VEVENT");
  });

  it("folds long lines at 75 octets without splitting a character", () => {
    const title = "Čćžšđ ".repeat(40);
    const text = renderDeadlineCalendar([{ ...COURSE, title }], WORDS, NOW);
    const lines = text.split("\r\n");
    for (const line of lines) expect(octets(line)).toBeLessThanOrEqual(75);
    expect(lines.some((line) => line.startsWith(" "))).toBe(true);
    expect(text).not.toContain("�");
    const unfolded = text.replace(/\r\n /gu, "");
    expect(unfolded).toContain(`SUMMARY:Rok: ${title}\r\n`);
  });
});

describe("parts", () => {
  it("escapes text values", () => {
    expect(icsEscapeText("a,b;c\\d\ne\rf\u0000")).toBe("a\\,b\\;c\\\\d\\ne\\nf");
  });

  it("keeps a short line whole and folds a long one", () => {
    expect(icsFoldLine("x".repeat(75))).toBe("x".repeat(75));
    expect(icsFoldLine("x".repeat(76))).toBe(`${"x".repeat(75)}\r\n x`);
  });

  it("writes an instant in the UTC form of RFC 5545", () => {
    expect(icsUtcStamp("2026-12-18T22:59:07.999Z")).toBe("20261218T225907Z");
    expect(icsUtcStamp("")).toBeNull();
  });
});
