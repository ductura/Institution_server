// POST-SRV-SAZETAK: the digest schedule of a person from their own rows.
import { describe, expect, it } from "vitest";

import { digestScheduleOf } from "./digest.ts";

describe("digestScheduleOf", () => {
  it("gives the defaults without rows: off, 8 o'clock, Zagreb, weeks from Monday", () => {
    expect(digestScheduleOf([])).toEqual({
      frequency: "off",
      hour: 8,
      timeZone: "Europe/Zagreb",
      weekStart: "monday",
    });
  });

  it("takes the person's own fitting values", () => {
    expect(
      digestScheduleOf([
        { key: "notifications.digest", value: "weekly" },
        { key: "notifications.digest_hour", value: 0 },
        { key: "locale.time_zone", value: "UTC" },
        { key: "locale.week_start", value: "sunday" },
      ]),
    ).toEqual({ frequency: "weekly", hour: 0, timeZone: "UTC", weekStart: "sunday" });
    expect(digestScheduleOf([{ key: "notifications.digest_hour", value: 23 }]).hour).toBe(23);
  });

  it("falls back to the default for a value that does not fit", () => {
    for (const value of ["hourly", "Daily", 1, null, true])
      expect(digestScheduleOf([{ key: "notifications.digest", value }]).frequency).toBe("off");
    for (const value of [24, -1, 7.5, "8", null, Number.NaN])
      expect(digestScheduleOf([{ key: "notifications.digest_hour", value }]).hour).toBe(8);
    expect(digestScheduleOf([{ key: "locale.week_start", value: "friday" }]).weekStart).toBe(
      "monday",
    );
    expect(digestScheduleOf([{ key: "locale.time_zone", value: "Mars/Olympus" }]).timeZone).toBe(
      "Europe/Zagreb",
    );
  });
});
