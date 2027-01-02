// POST-SRV-TIHI-SATI: quiet hours, boundaries (midnight, summer time) and the delay of reminders.
import { describe, expect, it } from "vitest";

import {
  deliverAtMs,
  isQuietAt,
  quietHoursOf,
  SETTINGS_CATALOGUE,
  summerTimeAt,
  type QuietHours,
} from "./index.ts";

const base: QuietHours = {
  enabled: true,
  startMinute: 22 * 60,
  endMinute: 7 * 60,
  weekend: false,
  timeZone: "Europe/Zagreb",
};
const at = (iso: string): number => Date.parse(iso);

it("tells summer time from standard time by the zone and the instant", () => {
  const zagreb = (iso: string) => summerTimeAt(at(iso), "Europe/Zagreb");
  expect(zagreb("2026-03-29T00:59:59Z")).toBe(false);
  expect(zagreb("2026-03-29T01:00:00Z")).toBe(true);
  expect(zagreb("2026-10-25T00:59:59Z")).toBe(true);
  expect(zagreb("2026-10-25T01:00:00Z")).toBe(false);
  expect(summerTimeAt(Number.NaN, "Europe/Zagreb")).toBeNull();
  expect(summerTimeAt(0, "Mars/Base")).toBeNull();
});

describe("quiet hours catalogue keys", () => {
  it("has the four personal keys with bounds 0..1439", () => {
    const keys = SETTINGS_CATALOGUE.filter((d) => d.key.startsWith("notifications.quiet."));
    expect(keys.map((d) => d.key)).toEqual([
      "notifications.quiet.enabled",
      "notifications.quiet.start_minute",
      "notifications.quiet.end_minute",
      "notifications.quiet.weekend",
    ]);
    for (const d of keys) expect(d.levels).toEqual(["personal"]);
  });
});

describe("quietHoursOf", () => {
  it("defaults to off, 22:00 to 07:00, Zagreb, and drops misfit values", () => {
    expect(quietHoursOf([])).toEqual(base && { ...base, enabled: false });
    const q = quietHoursOf([
      { key: "notifications.quiet.enabled", value: true },
      { key: "notifications.quiet.start_minute", value: 1440 },
      { key: "notifications.quiet.end_minute", value: "x" },
    ]);
    expect([q.enabled, q.startMinute, q.endMinute]).toEqual([true, 1320, 420]);
  });
});

describe("isQuietAt", () => {
  it("crosses midnight and is half open at the end", () => {
    expect(isQuietAt(base, at("2026-12-14T21:59:00+01:00"))).toBe(false);
    expect(isQuietAt(base, at("2026-12-14T22:00:00+01:00"))).toBe(true);
    expect(isQuietAt(base, at("2026-12-15T00:00:00+01:00"))).toBe(true);
    expect(isQuietAt(base, at("2026-12-15T06:59:00+01:00"))).toBe(true);
    expect(isQuietAt(base, at("2026-12-15T07:00:00+01:00"))).toBe(false);
  });
  it("is never quiet when off, or when start equals end", () => {
    expect(isQuietAt({ ...base, enabled: false }, at("2026-12-15T01:00:00+01:00"))).toBe(false);
    expect(
      isQuietAt({ ...base, startMinute: 60, endMinute: 60 }, at("2026-12-15T01:00:00+01:00")),
    ).toBe(false);
  });
  it("works inside one day (start before end), midnight edges 0 and 1439", () => {
    const day = { ...base, startMinute: 0, endMinute: 60 };
    expect(isQuietAt(day, at("2026-12-15T00:00:00+01:00"))).toBe(true);
    expect(isQuietAt(day, at("2026-12-15T01:00:00+01:00"))).toBe(false);
    const late = { ...base, startMinute: 1439, endMinute: 0 };
    expect(isQuietAt(late, at("2026-12-15T23:59:00+01:00"))).toBe(true);
    expect(isQuietAt(late, at("2026-12-16T00:00:00+01:00"))).toBe(false);
  });
  it("reads the person's zone, not the host's: the same instant differs by zone", () => {
    const instant = at("2026-12-15T22:30:00Z");
    expect(isQuietAt({ ...base, timeZone: "UTC" }, instant)).toBe(true);
    expect(isQuietAt({ ...base, timeZone: "Europe/London" }, instant)).toBe(true);
    expect(isQuietAt({ ...base, timeZone: "Europe/Zagreb" }, at("2026-12-15T20:30:00Z"))).toBe(
      false,
    );
  });
  it("follows summer time: 22:00 local is 20:00 UTC in July, 21:00 UTC in December", () => {
    expect(isQuietAt(base, at("2026-07-15T19:59:00Z"))).toBe(false);
    expect(isQuietAt(base, at("2026-07-15T20:00:00Z"))).toBe(true);
    expect(isQuietAt(base, at("2026-12-15T20:59:00Z"))).toBe(false);
    expect(isQuietAt(base, at("2026-12-15T21:00:00Z"))).toBe(true);
  });
  it("treats the whole Saturday and Sunday as quiet with weekend on", () => {
    const w = { ...base, weekend: true };
    expect(isQuietAt(w, at("2026-12-19T12:00:00+01:00"))).toBe(true); // Saturday
    expect(isQuietAt(w, at("2026-12-20T12:00:00+01:00"))).toBe(true); // Sunday
    expect(isQuietAt(w, at("2026-12-21T12:00:00+01:00"))).toBe(false); // Monday noon
    expect(isQuietAt(base, at("2026-12-19T12:00:00+01:00"))).toBe(false);
  });
});

describe("deliverAtMs (delay of reminders, push and e-mail)", () => {
  it("holds a deadline reminder made at 23:30 until 07:00 local", () => {
    expect(deliverAtMs(base, "deadline_reminder", at("2026-12-14T23:30:00+01:00"))).toBe(
      at("2026-12-15T07:00:00+01:00"),
    );
  });
  it("holds across the change to summer time (2026-03-29, 02:00 skipped)", () => {
    // 01:30 local on the night of the change is quiet; the end 07:00 is already summer time (+02:00).
    expect(deliverAtMs(base, "message_posted", at("2026-03-29T01:30:00+01:00"))).toBe(
      at("2026-03-29T07:00:00+02:00"),
    );
  });
  it("holds across the change back (2026-10-25, 03:00 repeated)", () => {
    expect(deliverAtMs(base, "message_posted", at("2026-10-25T00:30:00Z"))).toBe(
      at("2026-10-25T07:00:00+01:00"),
    );
  });
  it("holds a weekend reminder until Monday 07:00 when weekend and night are both quiet", () => {
    const w = { ...base, weekend: true };
    expect(deliverAtMs(w, "deadline_reminder", at("2026-12-19T10:00:00+01:00"))).toBe(
      at("2026-12-21T07:00:00+01:00"),
    );
  });
  it("lets mandatory kinds and not-quiet moments go at once", () => {
    const now = at("2026-12-15T01:00:00+01:00");
    for (const kind of ["account_security", "deadline_decision", "institution_notice"])
      expect(deliverAtMs(base, kind, now)).toBe(now);
    const noon = at("2026-12-15T12:00:00+01:00");
    expect(deliverAtMs(base, "deadline_reminder", noon)).toBe(noon);
    expect(deliverAtMs({ ...base, enabled: false }, "deadline_reminder", now)).toBe(now);
  });
  it("returns exactly the end minute at the first quiet minute of the window", () => {
    expect(deliverAtMs(base, "deadline_reminder", at("2026-12-14T22:00:00+01:00"))).toBe(
      at("2026-12-15T07:00:00+01:00"),
    );
  });
});
