import { createFakeClock } from "@ductura/test-fakes/clock";
import { describe, expect, it } from "vitest";

import {
  base32Encode,
  matchTotp,
  newRecoveryCodes,
  openTotpSecret,
  otpauthUri,
  parseTotpKey,
  recoveryCodeHash,
  sealTotpSecret,
  totpCode,
  totpKeyProblems,
  totpStep,
} from "./totp.ts";

// RFC 6238 Appendix B, SHA-1 rows: the ASCII secret "12345678901234567890".
const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");
const RFC_VECTORS: readonly (readonly [number, string])[] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("totp (RFC 6238)", () => {
  it.each(RFC_VECTORS)("at %i s the 8-digit code is %s", (seconds, code) => {
    expect(totpCode(RFC_SECRET, totpStep(seconds * 1000), 8)).toBe(code);
  });

  it("6 digits are the last six of the RFC value", () => {
    expect(totpCode(RFC_SECRET, totpStep(59_000))).toBe("287082");
  });

  it("accepts one step before and after, never two, and returns the matched step", () => {
    const clock = createFakeClock("2026-12-18T10:00:15.000Z");
    const now = totpStep(clock.nowMs());
    for (const offset of [-1, 0, 1]) {
      expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now + offset), clock.nowMs(), null)).toBe(
        now + offset,
      );
    }
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now - 2), clock.nowMs(), null)).toBeNull();
    clock.advance(60_000);
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now), clock.nowMs(), null)).toBeNull();
  });

  it("refuses a step at or below the last accepted one (replay)", () => {
    const nowMs = Date.parse("2026-12-18T10:00:15.000Z");
    const now = totpStep(nowMs);
    const code = totpCode(RFC_SECRET, now);
    expect(matchTotp(RFC_SECRET, code, nowMs, now)).toBeNull();
    expect(matchTotp(RFC_SECRET, code, nowMs, now - 1)).toBe(now);
  });

  it("refuses anything but six digits", () => {
    const nowMs = 59_000;
    for (const code of ["", "28708", "2870822", "28708a", " 287082", "２８７０８２"]) {
      expect(matchTotp(RFC_SECRET, code, nowMs, null)).toBeNull();
    }
  });
});

describe("base32 and the otpauth URI", () => {
  it("encodes RFC 4648 test vectors without padding", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Encode(Buffer.from("f"))).toBe("MY");
    expect(base32Encode(Buffer.alloc(0))).toBe("");
  });

  it("names only the service, never an account", () => {
    expect(otpauthUri("MZXW6YTBOI")).toBe(
      "otpauth://totp/Ductura?secret=MZXW6YTBOI&issuer=Ductura&algorithm=SHA1&digits=6&period=30",
    );
  });
});

describe("recovery codes", () => {
  it("gives ten distinct codes of 80 bits in groups of four", () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/u);
  });

  it("hashes the canonical form, so dashes, spaces and case do not matter", () => {
    const [code] = newRecoveryCodes(() => Buffer.alloc(10, 7));
    expect(code).toBeDefined();
    const hash = recoveryCodeHash(code ?? "");
    expect(hash).toHaveLength(32);
    expect(recoveryCodeHash((code ?? "").toLowerCase().replaceAll("-", " "))).toEqual(hash);
    expect(recoveryCodeHash("not-a-code")).toBeNull();
    expect(recoveryCodeHash("A".repeat(40))).toBeNull();
  });
});

describe("DUCTURA_TOTP_KEY and the sealed secret", () => {
  const key = Buffer.alloc(32, 1);
  const keyText = key.toString("base64");
  const id = "0b9b6d7e-6a4f-4c3e-9d1a-2f3e4d5c6b7a";

  it("is null when unset, the key when 32 bytes, invalid otherwise", () => {
    expect(parseTotpKey(undefined)).toBeNull();
    expect(parseTotpKey("  ")).toBeNull();
    expect(parseTotpKey(keyText)).toEqual(key);
    expect(parseTotpKey(Buffer.alloc(31).toString("base64"))).toBe("invalid");
    expect(parseTotpKey("not base64!")).toBe("invalid");
    // Pairs, so the environment name stays a value (naming-convention).
    expect(totpKeyProblems(Object.fromEntries([["DUCTURA_TOTP_KEY", "short"]]))).toEqual([
      "DUCTURA_TOTP_KEY is not 32 bytes in base64",
    ]);
    expect(totpKeyProblems({})).toEqual([]);
  });

  it("opens only with the same key and credential", () => {
    const sealed = sealTotpSecret(key, id, RFC_SECRET);
    expect(sealed.ciphertext.includes(RFC_SECRET)).toBe(false);
    expect(openTotpSecret(key, id, sealed)).toEqual(RFC_SECRET);
    expect(openTotpSecret(Buffer.alloc(32, 2), id, sealed)).toBeNull();
    expect(openTotpSecret(key, id.replace("0b", "0c"), sealed)).toBeNull();
    const flipped = Buffer.from(sealed.ciphertext);
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    expect(openTotpSecret(key, id, { ...sealed, ciphertext: flipped })).toBeNull();
  });
});
