import { describe, expect, it } from "vitest";

import { deviceOf, USER_AGENT_MAX } from "./device.ts";

// Invented User-Agents in the shapes browsers send.
const CASES: readonly [string, string, string][] = [
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    "chrome",
    "windows",
  ],
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
    "edge",
    "windows",
  ],
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15",
    "safari",
    "macos",
  ],
  ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "firefox", "linux"],
  [
    "Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
    "chrome",
    "android",
  ],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1",
    "chrome",
    "ios",
  ],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1",
    "safari",
    "ios",
  ],
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1",
    "safari",
    "ios",
  ],
  [
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    "chrome",
    "chromeos",
  ],
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 OPR/120.0.0.0",
    "opera",
    "windows",
  ],
  ["curl/8.9.1", "other", "other"],
  ["Izmisljeni-klijent/1.0 (FreeBSD amd64)", "other", "other"],
];

describe("deviceOf", () => {
  it.each(CASES)("%s is %s on %s", (agent, browser, platform) => {
    expect(deviceOf(agent)).toEqual({ browser, platform });
  });

  it("keeps only the two codes, never a version or the agent", () => {
    const device = deviceOf(CASES[0]![0]);
    expect(Object.keys(device!).sort()).toEqual(["browser", "platform"]);
    expect(JSON.stringify(device)).not.toMatch(/\d/u);
  });

  it("notes nothing without a usable User-Agent", () => {
    expect(deviceOf(undefined)).toBeNull();
    expect(deviceOf("")).toBeNull();
    expect(deviceOf("   ")).toBeNull();
    expect(deviceOf(["Firefox/140.0"])).toBeNull();
    expect(deviceOf(`Firefox/1 ${"x".repeat(USER_AGENT_MAX)}`)).toBeNull();
    expect(deviceOf(`Firefox/1 ${"x".repeat(USER_AGENT_MAX - 10)}`)).toEqual({
      browser: "firefox",
      platform: "other",
    });
  });
});
