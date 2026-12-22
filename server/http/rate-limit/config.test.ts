import { expect, it } from "vitest";

import { DEFAULT_RATE_LIMITS } from "../../traffic/index.ts";
import { NO_EGRESS_POLICY, readRateLimitConfig } from "./index.ts";

const KEY = "DUCTURA_RATE_LIMIT_SAVE_PER_ACCOUNT";

it("uses the catalogue defaults for unset limits", () => {
  expect(readRateLimitConfig({})).toEqual({
    limits: DEFAULT_RATE_LIMITS,
    readsSettings: true,
    problems: [],
    egress: NO_EGRESS_POLICY,
  });
});

it.each(["1", "100000"])("accepts a configurable limit of %s", (value) => {
  const { limits, problems } = readRateLimitConfig({ [KEY]: value });
  expect(limits.save.perAccount).toBe(Number(value));
  expect(problems).toEqual([]);
});

it.each(["", "0", "100001", " 1", "1.0", "1e2", "-1"])(
  "reports an invalid limit without logging its value (%j)",
  (value) => {
    expect(readRateLimitConfig({ [KEY]: value }).problems).toEqual([
      `${KEY} must be an integer between 1 and 100000`,
    ]);
  },
);

// ARH-S5g: the operator's way to run on the variables and defaults alone.
const SETTINGS_SWITCH = "DUCTURA_RATE_LIMIT_SETTINGS";

it("DUCTURA_RATE_LIMIT_SETTINGS=off turns the stored limits off", () => {
  const { readsSettings, problems } = readRateLimitConfig({ [SETTINGS_SWITCH]: "off" });
  expect({ readsSettings, problems }).toEqual({ readsSettings: false, problems: [] });
});

it.each(["", "on", "OFF", "0", " off"])(
  "reports another value of DUCTURA_RATE_LIMIT_SETTINGS without it (%j)",
  (value) => {
    expect(readRateLimitConfig({ [SETTINGS_SWITCH]: value }).problems).toEqual([
      "DUCTURA_RATE_LIMIT_SETTINGS must be off or unset",
    ]);
  },
);
