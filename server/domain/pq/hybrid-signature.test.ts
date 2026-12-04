import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  HYBRID_SIGNATURE_SCHEMA,
  decodeExactBase64Url,
  hybridPqSigningInput,
  isHybridSignatureV1,
  isMlDsaVerificationKey,
  mlDsa65KeyFromSpki,
  verifyHybridSignature,
  verifyReceiptSignatures,
  type HybridSignatureV1,
  type MlDsaVerificationKey,
  type ReceiptSignatureKeyLookup,
} from "./hybrid-signature.ts";
import type { PublicVerificationKey } from "../forensics/index.ts";

// Invented key pairs, made fresh for every run.
const classicalPair = generateKeyPairSync("ed25519");
const pqPair = generateKeyPairSync("ml-dsa-65");
const otherPqPair = generateKeyPairSync("ml-dsa-65");

const spki = (key: KeyObject) =>
  Buffer.from(key.export({ type: "spki", format: "der" })).toString("base64url");

const ED_KEY: PublicVerificationKey = {
  algorithm: "Ed25519",
  keyId: "test-receipt-ed25519",
  keyVersion: "v1",
  encoding: "spki-der",
  keyBase64Url: spki(classicalPair.publicKey),
};
const PQ_KEY: MlDsaVerificationKey = {
  algorithm: "ML-DSA-65",
  keyId: "test-receipt-ml-dsa",
  keyVersion: "v1",
  encoding: "spki-der",
  keyBase64Url: spki(pqPair.publicKey),
};

const MESSAGE = new TextEncoder().encode("ductus-submission-receipt-v2\nizmisljeni-sazetak");

function hybridOf(
  message: Uint8Array,
  options: { pqPrivate?: KeyObject; pqMessage?: Uint8Array } = {},
): HybridSignatureV1 {
  const classical = sign(null, message, classicalPair.privateKey).toString("base64url");
  const pq = sign(
    null,
    options.pqMessage ?? hybridPqSigningInput(message),
    options.pqPrivate ?? pqPair.privateKey,
  ).toString("base64url");
  return {
    hybridSchema: HYBRID_SIGNATURE_SCHEMA,
    algorithm: ["Ed25519", "ML-DSA-65"],
    components: [
      {
        algorithm: "Ed25519",
        keyId: ED_KEY.keyId,
        keyVersion: ED_KEY.keyVersion,
        signatureEncoding: "raw",
        signatureBase64Url: classical,
      },
      {
        algorithm: "ML-DSA-65",
        keyId: PQ_KEY.keyId,
        keyVersion: PQ_KEY.keyVersion,
        signatureEncoding: "raw",
        signatureBase64Url: pq,
      },
    ],
  };
}

const lookup: ReceiptSignatureKeyLookup = {
  ed25519: (keyId, keyVersion) =>
    keyId === ED_KEY.keyId && keyVersion === ED_KEY.keyVersion ? ED_KEY : null,
  mlDsa: (keyId, keyVersion) =>
    keyId === PQ_KEY.keyId && keyVersion === PQ_KEY.keyVersion ? PQ_KEY : null,
};

describe("hybrid signature v1 (Ed25519 + ML-DSA-65)", () => {
  it("verifies only when both parts verify", async () => {
    const hybrid = hybridOf(MESSAGE);
    expect(isHybridSignatureV1(hybrid)).toBe(true);
    await expect(
      verifyHybridSignature(MESSAGE, hybrid, { ed25519: ED_KEY, mlDsa: PQ_KEY }),
    ).resolves.toEqual({ ok: true, algorithms: ["Ed25519", "ML-DSA-65"] });
  });

  it("refuses a valid Ed25519 part next to a broken ML-DSA part", async () => {
    const hybrid = hybridOf(MESSAGE, { pqPrivate: otherPqPair.privateKey });
    await expect(
      verifyHybridSignature(MESSAGE, hybrid, { ed25519: ED_KEY, mlDsa: PQ_KEY }),
    ).resolves.toEqual({ ok: false, problem: "pq_invalid" });
  });

  it("refuses a valid ML-DSA part next to a broken Ed25519 part", async () => {
    const hybrid = hybridOf(MESSAGE);
    const other = hybridOf(new TextEncoder().encode("drugi izmisljeni tekst"));
    hybrid.components[0].signatureBase64Url = other.components[0].signatureBase64Url;
    await expect(
      verifyHybridSignature(MESSAGE, hybrid, { ed25519: ED_KEY, mlDsa: PQ_KEY }),
    ).resolves.toEqual({ ok: false, problem: "classical_invalid" });
  });

  it("binds the ML-DSA part to the hybrid prefix, not the bare message", async () => {
    // An ML-DSA signature of the message alone (another protocol) is no hybrid part.
    const hybrid = hybridOf(MESSAGE, { pqMessage: MESSAGE });
    await expect(
      verifyHybridSignature(MESSAGE, hybrid, { ed25519: ED_KEY, mlDsa: PQ_KEY }),
    ).resolves.toEqual({ ok: false, problem: "pq_invalid" });
    const prefix = new TextDecoder().decode(hybridPqSigningInput(new Uint8Array()));
    expect(prefix).toBe('ductura-hybrid-signature-v1\n["Ed25519","ML-DSA-65"]\n');
  });

  it("refuses a message changed by one byte", async () => {
    const hybrid = hybridOf(MESSAGE);
    const changed = MESSAGE.slice();
    changed[0] = changed[0]! ^ 1;
    const answer = await verifyHybridSignature(changed, hybrid, { ed25519: ED_KEY, mlDsa: PQ_KEY });
    expect(answer.ok).toBe(false);
  });

  it("refuses keys other than the ones the parts name", async () => {
    const hybrid = hybridOf(MESSAGE);
    await expect(
      verifyHybridSignature(MESSAGE, hybrid, {
        ed25519: ED_KEY,
        mlDsa: { ...PQ_KEY, keyVersion: "v2" },
      }),
    ).resolves.toEqual({ ok: false, problem: "key_mismatch" });
  });

  it("refuses every other shape of the list and the parts", () => {
    const good = hybridOf(MESSAGE);
    const variants: unknown[] = [
      { ...good, algorithm: ["Ed25519"] },
      { ...good, algorithm: ["ML-DSA-65", "Ed25519"] },
      { ...good, algorithm: "Ed25519" },
      { ...good, components: [good.components[0]] },
      { ...good, components: [good.components[1], good.components[0]] },
      { ...good, hybridSchema: "ductura-hybrid-signature-v2" },
      { ...good, extra: true },
      { ...good, components: [good.components[0], { ...good.components[1], extra: 1 }] },
      {
        ...good,
        components: [
          good.components[0],
          { ...good.components[1], signatureBase64Url: "A".repeat(4411) },
        ],
      },
      null,
      [],
    ];
    for (const value of variants) expect(isHybridSignatureV1(value)).toBe(false);
  });

  it("refuses an ML-DSA key of another algorithm or size", () => {
    const ed = spki(generateKeyPairSync("ml-dsa-44").publicKey);
    expect(isMlDsaVerificationKey({ ...PQ_KEY, keyBase64Url: ed })).toBe(false);
    const der = decodeExactBase64Url(PQ_KEY.keyBase64Url, 1974);
    expect(der).not.toBeNull();
    expect(mlDsa65KeyFromSpki(der!)?.byteLength).toBe(1952);
    const wrongOid = der!.slice();
    wrongOid[16] = 0x11; // id-ml-dsa-44
    expect(mlDsa65KeyFromSpki(wrongOid)).toBeNull();
  });

  it("decodes base64url strictly", () => {
    expect(decodeExactBase64Url("AAE", 2)).toEqual(Uint8Array.from([0, 1]));
    expect(decodeExactBase64Url("AAF", 2)).toBeNull(); // stray bits
    expect(decodeExactBase64Url("AA+", 2)).toBeNull(); // other alphabet
    expect(decodeExactBase64Url("AAE=", 2)).toBeNull(); // padding
    expect(decodeExactBase64Url("AAE", 3)).toBeNull();
    expect(decodeExactBase64Url(7, 1)).toBeNull();
  });
});

describe("receipt signatures under the policy", () => {
  const legacyOf = (hybrid: HybridSignatureV1) => hybrid.components[0];
  const SIGNED_AT = "2026-12-04T10:00:00.000000Z";

  it("keeps a legacy Ed25519 receipt valid while the hybrid is not required", async () => {
    const legacy = legacyOf(hybridOf(MESSAGE));
    await expect(
      verifyReceiptSignatures(
        { message: MESSAGE, signature: legacy, signedAt: SIGNED_AT },
        lookup,
        { requireHybridFrom: null },
      ),
    ).resolves.toEqual({ ok: true, algorithms: ["Ed25519"] });
  });

  it("keeps a legacy receipt signed before the switch valid and refuses one after it", async () => {
    const legacy = legacyOf(hybridOf(MESSAGE));
    const before = await verifyReceiptSignatures(
      { message: MESSAGE, signature: legacy, signedAt: "2026-12-31T23:59:59.999999Z" },
      lookup,
      { requireHybridFrom: "2027-01-01T00:00:00Z" },
    );
    expect(before).toEqual({ ok: true, algorithms: ["Ed25519"] });
    const after = await verifyReceiptSignatures(
      { message: MESSAGE, signature: legacy, signedAt: "2027-01-01T00:00:00.000000Z" },
      lookup,
      { requireHybridFrom: "2027-01-01T00:00:00Z" },
    );
    expect(after).toEqual({ ok: false, problem: "hybrid_required" });
  });

  it("accepts a hybrid whose Ed25519 part is the legacy signature", async () => {
    const hybrid = hybridOf(MESSAGE);
    await expect(
      verifyReceiptSignatures(
        {
          message: MESSAGE,
          signature: legacyOf(hybrid),
          hybridSignature: hybrid,
          signedAt: SIGNED_AT,
        },
        lookup,
        { requireHybridFrom: "2026-01-01T00:00:00Z" },
      ),
    ).resolves.toEqual({ ok: true, algorithms: ["Ed25519", "ML-DSA-65"] });
  });

  it("refuses a hybrid that does not carry the legacy signature as its Ed25519 part", async () => {
    const hybrid = hybridOf(MESSAGE);
    const other = legacyOf(hybridOf(new TextEncoder().encode("drugi izmisljeni tekst")));
    await expect(
      verifyReceiptSignatures(
        { message: MESSAGE, signature: other, hybridSignature: hybrid, signedAt: SIGNED_AT },
        lookup,
        { requireHybridFrom: null },
      ),
    ).resolves.toEqual({ ok: false, problem: "legacy_mismatch" });
  });

  it("refuses an unknown key, a malformed hybrid, a bad instant and a bad policy", async () => {
    const hybrid = hybridOf(MESSAGE);
    const legacy = legacyOf(hybrid);
    const none: ReceiptSignatureKeyLookup = { ed25519: () => null, mlDsa: () => null };
    const base = { message: MESSAGE, signature: legacy, signedAt: SIGNED_AT };
    const policy = { requireHybridFrom: null };
    expect(await verifyReceiptSignatures(base, none, policy)).toEqual({
      ok: false,
      problem: "key_unknown",
    });
    expect(
      await verifyReceiptSignatures({ ...base, hybridSignature: hybrid }, none, policy),
    ).toEqual({ ok: false, problem: "key_unknown" });
    expect(
      await verifyReceiptSignatures(
        { ...base, hybridSignature: { ...hybrid, x: 1 } },
        lookup,
        policy,
      ),
    ).toEqual({ ok: false, problem: "malformed" });
    expect(
      await verifyReceiptSignatures({ ...base, signedAt: "4. 12. 2026." }, lookup, policy),
    ).toEqual({ ok: false, problem: "malformed" });
    expect(await verifyReceiptSignatures(base, lookup, { requireHybridFrom: "sutra" })).toEqual({
      ok: false,
      problem: "policy_invalid",
    });
  });

  it("never lets an impossible instant open the policy", async () => {
    // Month 13 and February 31 pass the form; Date.parse gives NaN or another day.
    const legacy = legacyOf(hybridOf(MESSAGE));
    const policy = { requireHybridFrom: "2027-01-01T00:00:00Z" };
    for (const signedAt of [
      "2027-13-01T00:00:00.000000Z",
      "2027-02-31T00:00:00.000000Z",
      "2027-01-01T25:00:00.000000Z",
      "2027-01-01T00:00:00.0000001Z",
    ]) {
      expect(
        await verifyReceiptSignatures(
          { message: MESSAGE, signature: legacy, signedAt },
          lookup,
          policy,
        ),
      ).toEqual({ ok: false, problem: "malformed" });
    }
    for (const requireHybridFrom of ["2027-13-01T00:00:00Z", "2027-02-31T00:00:00Z"]) {
      expect(
        await verifyReceiptSignatures(
          { message: MESSAGE, signature: legacy, signedAt: SIGNED_AT },
          lookup,
          { requireHybridFrom },
        ),
      ).toEqual({ ok: false, problem: "policy_invalid" });
    }
  });
});
