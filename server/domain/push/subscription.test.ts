import { describe, expect, it } from "vitest";

import { PUSH_SERVICE_HOST_SUFFIXES, PUSH_SERVICE_HOSTS, parsePushSubscription } from "./index.ts";
import { makeKeyPair } from "./test-keys.ts";

const P256DH = makeKeyPair().publicKey.toString("base64url");
const AUTH = Buffer.alloc(16, 7).toString("base64url");
const sub = (endpoint: unknown, extra: Record<string, unknown> = {}) => ({
  endpoint,
  keys: { p256dh: P256DH, auth: AUTH },
  ...extra,
});
const reason = (value: unknown) => {
  const r = parsePushSubscription(value);
  return r.ok ? "ok" : r.reason;
};

describe("parsePushSubscription good input", () => {
  it("accepts the listed hosts and normalizes the endpoint", () => {
    const endpoint = "https://FCM.googleapis.com/fcm/send/abc";
    const r = parsePushSubscription(sub(endpoint, { expirationTime: null }));
    expect(r).toEqual({
      ok: true,
      subscription: {
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: P256DH,
        auth: AUTH,
      },
    });
  });

  it.each([
    "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://web.push.apple.com/x",
    "https://wns2-par02p.notify.windows.com/w/?token=x",
    "https://api-sandbox.push.apple.com/3/device/x",
    "https://fcm.googleapis.com:443/x",
  ])("accepts %s", (endpoint) => {
    expect(reason(sub(endpoint))).toBe("ok");
  });

  it("accepts a numeric expirationTime", () => {
    expect(reason(sub("https://fcm.googleapis.com/x", { expirationTime: 1234 }))).toBe("ok");
  });

  it("exports frozen allowlists", () => {
    expect(Object.isFrozen(PUSH_SERVICE_HOSTS)).toBe(true);
    expect(Object.isFrozen(PUSH_SERVICE_HOST_SUFFIXES)).toBe(true);
  });
});

describe("parsePushSubscription endpoint", () => {
  it.each(["http://fcm.googleapis.com/x", "ftp://fcm.googleapis.com/x", "not a url", ""])(
    "rejects %j as invalid input",
    (endpoint) => {
      expect(reason(sub(endpoint))).toBe("invalid_input");
    },
  );

  it.each([
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://169.254.169.254/x",
    "https://example.invalid/x",
    "https://evil.invalid/fcm.googleapis.com",
    "https://fcm.googleapis.com.evil.invalid/x",
    "https://evilfcm.googleapis.com/x",
    "https://fcm.googleapis.com./x",
    "https://notify.windows.com/x",
    "https://.notify.windows.com/x",
    "https://a.b.notify.windows.com/x",
    "https://push.apple.com/x",
    "https://evil_x.push.apple.com/x",
    "https://user:pw@fcm.googleapis.com/x",
    "https://user@fcm.googleapis.com/x",
    "https://fcm.googleapis.com:8443/x",
    "https://fcm.googleapis.com@evil.invalid/x",
  ])("rejects %s as not allowed", (endpoint) => {
    expect(reason(sub(endpoint))).toBe("endpoint_not_allowed");
  });

  it("rejects an endpoint over 2048 characters", () => {
    expect(reason(sub(`https://fcm.googleapis.com/${"a".repeat(2048)}`))).toBe("invalid_input");
  });
});

describe("parsePushSubscription shape", () => {
  it.each([null, undefined, 1, "x", [], [sub("https://fcm.googleapis.com/x")]])(
    "rejects non-object %j",
    (value) => {
      expect(reason(value)).toBe("invalid_input");
    },
  );

  it("rejects a non-string endpoint and missing keys", () => {
    expect(reason(sub(5))).toBe("invalid_input");
    expect(reason({ endpoint: "https://fcm.googleapis.com/x" })).toBe("invalid_input");
    expect(reason({ endpoint: "https://fcm.googleapis.com/x", keys: [] })).toBe("invalid_input");
    expect(reason({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: P256DH } })).toBe(
      "invalid_input",
    );
  });

  it("rejects unknown keys and bad expirationTime", () => {
    expect(reason(sub("https://fcm.googleapis.com/x", { extra: 1 }))).toBe("invalid_input");
    expect(reason(sub("https://fcm.googleapis.com/x", { expirationTime: "soon" }))).toBe(
      "invalid_input",
    );
    expect(reason(sub("https://fcm.googleapis.com/x", { expirationTime: Number.NaN }))).toBe(
      "invalid_input",
    );
    expect(
      reason({
        endpoint: "https://fcm.googleapis.com/x",
        keys: { p256dh: P256DH, auth: AUTH, more: "x" },
      }),
    ).toBe("invalid_input");
  });
});

describe("parsePushSubscription keys", () => {
  const withKeys = (p256dh: unknown, auth: unknown) => ({
    endpoint: "https://fcm.googleapis.com/x",
    keys: { p256dh, auth },
  });

  it("rejects wrong key lengths and alphabets", () => {
    const short = Buffer.alloc(64, 4).toString("base64url");
    const long = Buffer.alloc(66, 4).toString("base64url");
    expect(reason(withKeys(short, AUTH))).toBe("invalid_input");
    expect(reason(withKeys(long, AUTH))).toBe("invalid_input");
    expect(reason(withKeys(`${P256DH}===`, AUTH))).toBe("invalid_input");
    expect(reason(withKeys(P256DH.replace("-", "+").replace("_", "/") + "+", AUTH))).toBe(
      "invalid_input",
    );
    expect(reason(withKeys(P256DH, Buffer.alloc(15).toString("base64url")))).toBe("invalid_input");
    expect(reason(withKeys(P256DH, Buffer.alloc(17).toString("base64url")))).toBe("invalid_input");
    expect(reason(withKeys(P256DH, `${AUTH}===`))).toBe("invalid_input");
    expect(reason(withKeys(5, AUTH))).toBe("invalid_input");
    expect(reason(withKeys(P256DH, null))).toBe("invalid_input");
  });

  it("rejects a point that is not on the curve and a wrong prefix", () => {
    const off = Buffer.alloc(65, 1);
    off[0] = 4;
    expect(reason(withKeys(off.toString("base64url"), AUTH))).toBe("invalid_input");
    const wrongPrefix = Buffer.from(P256DH, "base64url");
    wrongPrefix[0] = 3;
    expect(reason(withKeys(wrongPrefix.toString("base64url"), AUTH))).toBe("invalid_input");
  });
});

describe("parsePushSubscription key padding", () => {
  it("accepts padded keys and returns them canonical, unpadded", () => {
    const padded = { p256dh: `${P256DH}=`, auth: `${AUTH}==` };
    const r = parsePushSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/x",
      keys: padded,
    });
    expect(r).toEqual({
      ok: true,
      subscription: {
        endpoint: "https://fcm.googleapis.com/fcm/send/x",
        p256dh: P256DH,
        auth: AUTH,
      },
    });
  });

  it("refuses three padding characters", () => {
    const r = parsePushSubscription({
      endpoint: "https://fcm.googleapis.com/fcm/send/x",
      keys: { p256dh: P256DH, auth: `${AUTH}===` },
    });
    expect(r).toEqual({ ok: false, reason: "invalid_input" });
  });
});
