// STU-KALENDAR-VEZA: the secret of a calendar link and its hash.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { calendarFeedTokenHash, isCalendarFeedToken, newCalendarFeedToken } from "./index.ts";

describe("calendar feed token", () => {
  it("is 43 characters of base64url and new each time", () => {
    const one = newCalendarFeedToken();
    const two = newCalendarFeedToken();
    expect(isCalendarFeedToken(one)).toBe(true);
    expect(one).not.toBe(two);
    expect(Buffer.from(one, "base64url")).toHaveLength(32);
  });

  it("refuses anything that is not that form", () => {
    for (const value of [
      "",
      "a".repeat(42),
      "a".repeat(44),
      `${"a".repeat(42)}=`,
      `${"a".repeat(42)}/`,
    ]) {
      expect(isCalendarFeedToken(value)).toBe(false);
    }
  });

  it("hashes to the 32 bytes of SHA-256", () => {
    const token = "izmisljeni_token_kalendara_00000000000000000";
    const hash = calendarFeedTokenHash(token);
    expect(hash).toHaveLength(32);
    expect(Buffer.from(hash).toString("hex")).toBe(
      createHash("sha256").update(token).digest("hex"),
    );
  });
});
