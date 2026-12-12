import { describe, expect, it } from "vitest";

import {
  ALARM_NOTICE_INTERVAL_VARIABLE as INTERVAL,
  ALARM_NOTICE_RECIPIENTS_VARIABLE as RECIPIENTS,
  alarmNoticeProblems,
  alarmNoticeSettings,
} from "./alarm-notice.ts";

describe("alarm notice settings", () => {
  it("is quiet and has a 15 minute window when nothing is set", () => {
    expect(alarmNoticeProblems({})).toEqual([]);
    expect(alarmNoticeSettings({})).toEqual({ recipients: [], intervalMs: 15 * 60_000 });
  });

  it("reads addresses and the window, trimmed, lower-cased and without duplicates", () => {
    const env = {
      [RECIPIENTS]: " Op1@Example.invalid, op2@example.invalid,op1@example.invalid",
      [INTERVAL]: "30",
    };
    expect(alarmNoticeProblems(env)).toEqual([]);
    expect(alarmNoticeSettings(env)).toEqual({
      recipients: ["op1@example.invalid", "op2@example.invalid"],
      intervalMs: 30 * 60_000,
    });
  });

  it("treats an empty list as no notice", () => {
    expect(alarmNoticeProblems({ [RECIPIENTS]: "  " })).toEqual([]);
    expect(alarmNoticeSettings({ [RECIPIENTS]: "" }).recipients).toEqual([]);
  });

  it.each([
    "not-an-address",
    "a@example.invalid,,b@example.invalid",
    "Name <a@example.invalid>",
    "a@example.invalid\nb@example.invalid",
    Array.from({ length: 11 }, (_, i) => `u${i}@example.invalid`).join(","),
  ])("refuses a bad list by variable name, never by value: %j", (value) => {
    const problems = alarmNoticeProblems({ [RECIPIENTS]: value });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("ALARM_NOTICE_RECIPIENTS");
    expect(problems[0]).not.toContain("example.invalid");
  });

  it.each(["0", "1441", "-5", "1.5", "abc", "", " 5", "05"])("refuses a window of %j", (value) => {
    expect(alarmNoticeProblems({ [INTERVAL]: value })).toEqual([
      "ALARM_NOTICE_INTERVAL_MINUTES is not a whole number from 1 to 1440",
    ]);
  });

  it("ignores an inherited key and refuses a getter without calling it", () => {
    const inherited = Object.create({ [RECIPIENTS]: "bad" }) as Record<string, string>;
    expect(alarmNoticeProblems(inherited)).toEqual([]);
    let called = false;
    const env = Object.defineProperty({}, "ALARM_NOTICE_RECIPIENTS", {
      enumerable: true,
      get() {
        called = true;
        return "a@example.invalid";
      },
    }) as Record<string, string>;
    expect(alarmNoticeProblems(env)).toHaveLength(1);
    expect(called).toBe(false);
  });
});
