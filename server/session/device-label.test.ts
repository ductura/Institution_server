import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { DEVICE_LABEL_LABEL, deviceLabel } from "./device-label.ts";
import { ACCOUNT_SESSION_TAG_LABEL, accountSessionTag, sessionTag } from "./principal.ts";
import { hashSessionToken, newSessionToken } from "./session-token.ts";

// An invented token of the cookie's shape (43 base64url characters).
const TOKEN = "A".repeat(42) + "B";
const VERSION_8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

describe("deviceLabel", () => {
  it("is one lowercase UUID of version 8 for one session, every time", () => {
    const label = deviceLabel(TOKEN);
    expect(label).toMatch(VERSION_8);
    expect(deviceLabel(TOKEN)).toBe(label);
  });

  it("is the SHA-256 of the label and the database's token digest, so a session row gives the same", () => {
    const digest = createHash("sha256")
      .update(`${DEVICE_LABEL_LABEL}\n`, "utf8")
      .update(hashSessionToken(TOKEN))
      .digest("hex");
    const label = deviceLabel(TOKEN)!.replaceAll("-", "");
    // Every nibble but the version (12) and the two variant bits (16) is the digest's.
    expect(label.slice(0, 12)).toBe(digest.slice(0, 12));
    expect(label.slice(13, 16)).toBe(digest.slice(13, 16));
    expect(label.slice(17, 32)).toBe(digest.slice(17, 32));
  });

  it("differs for every new login, so a new session is a new device", () => {
    const labels = new Set(Array.from({ length: 50 }, () => deviceLabel(newSessionToken().token)));
    expect(labels.size).toBe(50);
  });

  it("reveals neither the token, its digest, the tab mark nor the tag of /me", () => {
    const label = deviceLabel(TOKEN)!;
    const plain = label.replaceAll("-", "");
    for (const other of [
      TOKEN,
      hashSessionToken(TOKEN).toString("hex"),
      sessionTag(TOKEN)!,
      accountSessionTag(TOKEN),
    ]) {
      expect(other.slice(0, 12)).not.toBe(plain.slice(0, 12));
      expect(label).not.toContain(other.slice(0, 8));
    }
    expect(DEVICE_LABEL_LABEL).not.toBe(ACCOUNT_SESSION_TAG_LABEL);
  });

  it.each([
    ["no cookie", undefined],
    ["an empty token", ""],
    ["a short token", "A".repeat(42)],
    ["a long token", "A".repeat(44)],
    ["a token with padding", "A".repeat(42) + "="],
    ["a device name the client chose", "Anin laptop"],
  ])("gives no label for %s", (_why, token) => {
    expect(deviceLabel(token)).toBeNull();
  });
});
