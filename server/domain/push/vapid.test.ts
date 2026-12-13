import { createECDH, createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";

import { parseVapidKeys, vapidAuthorization } from "./index.ts";
import { makeKeyPair } from "./test-keys.ts";

const pair = makeKeyPair();
const PUBLIC = pair.publicKey.toString("base64url");
const PRIVATE = pair.privateKey.toString("base64url");
const SUBJECT = "mailto:push@ductura.invalid";
const NOW = new Date("2026-01-01T00:00:00Z");
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc";

function keysOf(subject = SUBJECT) {
  const r = parseVapidKeys({ publicKey: PUBLIC, privateKey: PRIVATE, subject });
  if (!r.ok) throw new Error("keys expected");
  return r.keys;
}

function parts(header: string) {
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/u.exec(header);
  if (m === null) throw new Error("bad header");
  const [, h = "", c = "", s = "", k = ""] = m;
  return { h, c, s, k };
}

describe("parseVapidKeys", () => {
  it("accepts a matching pair with mailto and https subjects", () => {
    expect(parseVapidKeys({ publicKey: PUBLIC, privateKey: PRIVATE, subject: SUBJECT }).ok).toBe(
      true,
    );
    expect(
      parseVapidKeys({
        publicKey: PUBLIC,
        privateKey: PRIVATE,
        subject: "https://ductura.invalid/contact",
      }).ok,
    ).toBe(true);
  });

  it("reports every missing variable by name", () => {
    const r = parseVapidKeys({});
    expect(r).toEqual({
      ok: false,
      problems: [
        "PUSH_VAPID_PUBLIC_KEY is missing",
        "PUSH_VAPID_PRIVATE_KEY is missing",
        "PUSH_VAPID_SUBJECT is missing",
      ],
    });
  });

  it("refuses wrong lengths, bad subjects and mismatched pairs", () => {
    const other = makeKeyPair();
    const bad = (input: Parameters<typeof parseVapidKeys>[0]) => {
      const r = parseVapidKeys(input);
      expect(r.ok).toBe(false);
      return r.ok ? [] : r.problems;
    };
    const ok = { publicKey: PUBLIC, privateKey: PRIVATE, subject: SUBJECT };
    expect(bad({ ...ok, publicKey: "AAAA" })[0]).toContain("PUSH_VAPID_PUBLIC_KEY");
    expect(bad({ ...ok, privateKey: "AAAA" })[0]).toContain("PUSH_VAPID_PRIVATE_KEY");
    expect(bad({ ...ok, subject: "ductura.invalid" })[0]).toContain("PUSH_VAPID_SUBJECT");
    expect(bad({ ...ok, subject: "http://ductura.invalid" })[0]).toContain("PUSH_VAPID_SUBJECT");
    expect(bad({ ...ok, subject: "mailto:" })[0]).toContain("PUSH_VAPID_SUBJECT");
    expect(bad({ ...ok, privateKey: other.privateKey.toString("base64url") })[0]).toContain(
      "not a pair",
    );
  });

  it("never puts a value into a problem", () => {
    const secret = Buffer.alloc(33, 5).toString("base64url");
    const r = parseVapidKeys({ publicKey: PUBLIC, privateKey: secret, subject: "nope-subject" });
    expect(r.ok).toBe(false);
    const text = r.ok ? "" : r.problems.join("\n");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(PUBLIC);
    expect(text).not.toContain("nope-subject");
  });

  it("does not expose the private key through the keys object", () => {
    const keys = keysOf();
    expect(JSON.stringify(keys)).not.toContain(PRIVATE);
    expect(String(keys)).not.toContain(PRIVATE);
    expect(Object.keys(keys).sort()).toEqual(["publicKey", "subject"]);
  });
});

describe("vapidAuthorization", () => {
  it("builds a verifiable ES256 JWT with aud, exp and sub", () => {
    const { h, c, s, k } = parts(
      vapidAuthorization({ keys: keysOf(), endpoint: ENDPOINT, now: NOW }),
    );
    expect(k).toBe(PUBLIC);
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({
      typ: "JWT",
      alg: "ES256",
    });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: Math.floor(NOW.getTime() / 1000) + 12 * 3600,
      sub: SUBJECT,
    });
    const publicKey = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: pair.publicKey.subarray(1, 33).toString("base64url"),
        y: pair.publicKey.subarray(33).toString("base64url"),
      },
      format: "jwk",
    });
    const signature = Buffer.from(s, "base64url");
    expect(signature.length).toBe(64);
    expect(
      verify(
        "sha256",
        Buffer.from(`${h}.${c}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        signature,
      ),
    ).toBe(true);
    expect(
      verify(
        "sha256",
        Buffer.from(`${h}.${c}x`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        signature,
      ),
    ).toBe(false);
  });

  it("honors a shorter ttl and never exceeds the cap", () => {
    const exp = (ttlSeconds?: number) => {
      const { c } = parts(
        vapidAuthorization({
          keys: keysOf(),
          endpoint: ENDPOINT,
          now: NOW,
          ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
        }),
      );
      return (JSON.parse(Buffer.from(c, "base64url").toString()) as { exp: number }).exp;
    };
    const base = Math.floor(NOW.getTime() / 1000);
    expect(exp(600)).toBe(base + 600);
    expect(exp(48 * 3600)).toBe(base + 12 * 3600);
    expect(exp(Number.POSITIVE_INFINITY)).toBe(base + 12 * 3600);
    expect(exp(-5)).toBe(base + 12 * 3600);
    expect(exp(Number.NaN)).toBe(base + 12 * 3600);
    expect(exp(0)).toBeLessThanOrEqual(base + 24 * 3600);
  });

  it("uses the origin of the endpoint as aud", () => {
    const { c } = parts(
      vapidAuthorization({
        keys: keysOf(),
        endpoint: "https://wns2.notify.windows.com/w/?token=x",
        now: NOW,
      }),
    );
    expect((JSON.parse(Buffer.from(c, "base64url").toString()) as { aud: string }).aud).toBe(
      "https://wns2.notify.windows.com",
    );
  });

  it("refuses a keys object it did not produce", () => {
    expect(() =>
      vapidAuthorization({
        keys: { publicKey: PUBLIC, subject: SUBJECT },
        endpoint: ENDPOINT,
        now: NOW,
      }),
    ).toThrow(TypeError);
  });
});

describe("parseVapidKeys with a scalar that starts with a zero byte", () => {
  it("takes the 32-byte form (the private key 1, whose public key is the generator)", () => {
    const privateKey = Buffer.alloc(32);
    privateKey[31] = 1;
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(privateKey);
    const result = parseVapidKeys({
      publicKey: ecdh.getPublicKey().toString("base64url"),
      privateKey: privateKey.toString("base64url"),
      subject: "mailto:push@ductura.invalid",
    });
    expect(result.ok).toBe(true);
    // The short form getPrivateKey() would give is refused, never guessed.
    const short = parseVapidKeys({
      publicKey: ecdh.getPublicKey().toString("base64url"),
      privateKey: ecdh.getPrivateKey().toString("base64url"),
      subject: "mailto:push@ductura.invalid",
    });
    expect(short.ok).toBe(false);
  });
});
