import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
} from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import * as domain from "../../domain/index.ts";
import type {
  EvidenceDomainKey,
  EvidenceReceiptPayloadV2,
  SignedEvidenceReceiptV2,
} from "../../domain/index.ts";
import { createReceiptRunVerifier } from "./index.ts";

vi.mock("../../domain/index.ts", async (original) => {
  const actual = await original<typeof domain>();
  return { ...actual, isSoundEd25519Point: vi.fn(actual.isSoundEd25519Point) };
});
const { canonicalizeJcs, verifySignedEvidenceReceiptV2 } = domain;

/**
 * IP-17 C, plan #2107 8.4 and 8.5: the run verifier answers what the full one
 * answers, also for what no honest signer makes. All data is invented.
 */
const { receiptV2, ed25519Points } = JSON.parse(
  readFileSync(
    new URL("../../domain/forensics/golden-vectors/evidence-v2.json", import.meta.url),
    "utf8",
  ),
) as {
  receiptV2: {
    accepted: { payload: EvidenceReceiptPayloadV2 }[];
    keyEntry: Omit<
      EvidenceDomainKey,
      "algorithm" | "keyId" | "keyVersion" | "encoding" | "keyBase64Url"
    >;
    otherEvidenceDomainId: string;
  };
  ed25519Points: { rejected: { name: string; class: string; pointHex: string }[] };
};
const PAYLOAD = receiptV2.accepted[0]!.payload;
const EXPECTED = {
  documentId: PAYLOAD.documentId,
  clientTransactionId: PAYLOAD.clientTransactionId,
  revision: PAYLOAD.revision,
  evidenceDomainId: PAYLOAD.evidenceDomainId,
};
const GROUP_ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;
const FIELD = 2n ** 255n - 19n;
const IDENTITY = "01" + "00".repeat(31);
const SPKI_PREFIX = "302a300506032b6570032100";

const reversed = (bytes: Uint8Array) => Buffer.from(bytes).reverse();
const numberOf = (bytes: Uint8Array) => BigInt(`0x${reversed(bytes).toString("hex")}`);
const bytesOf = (value: bigint) =>
  reversed(Buffer.from(value.toString(16).padStart(64, "0"), "hex"));
const sha512 = (...parts: Uint8Array[]) =>
  createHash("sha512").update(Buffer.concat(parts)).digest();

/** The key pair of a seed, with its secret scalar, so a test can make any `R` and `S`. */
function seeded(name: string) {
  const seed = createHash("sha256").update(name).digest();
  const privateKey = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
    format: "der",
    type: "pkcs8",
  });
  const spki = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const clamped = Buffer.from(sha512(seed).subarray(0, 32));
  clamped[0]! &= 248;
  clamped[31]! = (clamped[31]! & 127) | 64;
  return { privateKey, spki, point: spki.subarray(12), scalar: numberOf(clamped) };
}

const signer = seeded("ip17-c-potpisnik");
const nonce = seeded("ip17-c-nonce");
const trusted: EvidenceDomainKey = {
  algorithm: "Ed25519",
  keyId: "kljuc-izmisljeni-1",
  keyVersion: "1",
  encoding: "spki-der",
  ...receiptV2.keyEntry,
  keyBase64Url: signer.spki.toString("base64url"),
};

const inputOf = (payload: EvidenceReceiptPayloadV2) => {
  const digest = createHash("sha256").update(canonicalizeJcs(payload), "utf8").digest();
  return { digest, input: Buffer.concat([Buffer.from("ductus-evidence-receipt-v2\n"), digest]) };
};
function receipt(
  signature: Uint8Array,
  payload: EvidenceReceiptPayloadV2 = PAYLOAD,
  key: EvidenceDomainKey = trusted,
): SignedEvidenceReceiptV2 {
  return {
    payload,
    payloadDigestSha256: inputOf(payload).digest.toString("hex"),
    signature: {
      algorithm: "Ed25519",
      keyId: key.keyId,
      keyVersion: key.keyVersion,
      signatureEncoding: "raw",
      signatureBase64Url: Buffer.from(signature).toString("base64url"),
    },
  };
}
const honest = (payload = PAYLOAD) =>
  receipt(nodeSign(null, inputOf(payload).input, signer.privateKey), payload);
/** `S` for a given `R` and nonce scalar: `S = r + h * a`, whatever `R` says of `r`. */
function signedWith(r: Uint8Array, nonceScalar: bigint) {
  const { input } = inputOf(PAYLOAD);
  const h = BigInt(`0x${reversed(sha512(r, signer.point, input)).toString("hex")}`);
  return Buffer.concat([r, bytesOf((nonceScalar + h * signer.scalar) % GROUP_ORDER)]);
}
const runtimeAccepts = (signature: Uint8Array) =>
  nodeVerify(null, inputOf(PAYLOAD).input, createPublicKey(signer.privateKey), signature);

/** Both answers, which must be one; a run is asked twice, the second time knowing the key. */
async function answer(
  signed: SignedEvidenceReceiptV2,
  keys: readonly EvidenceDomainKey[] = [trusted],
  expected = EXPECTED,
) {
  const run = createReceiptRunVerifier();
  await run(honest(), EXPECTED, [trusted]);
  const full = await verifySignedEvidenceReceiptV2(signed, expected, keys);
  expect(await run(signed, expected, keys)).toEqual(full);
  expect(await run(signed, expected, keys)).toEqual(full);
  expect(await createReceiptRunVerifier()(signed, expected, keys)).toEqual(full);
  return full;
}
const refused = (reason: string) => ({ ok: false, reason });

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(domain.isSoundEd25519Point).mockClear();
});

describe("run verifier of receipts: unsound points and signatures (IP-17 8.4)", () => {
  it("makes signatures the runtime accepts, so what is refused below is refused for its point", () => {
    expect(runtimeAccepts(signedWith(nonce.point, nonce.scalar))).toBe(true);
  });

  it("accepts an honest receipt and one made with a chosen nonce", async () => {
    expect(await answer(honest())).toEqual({ ok: true, payload: PAYLOAD });
    expect(await answer(receipt(signedWith(nonce.point, nonce.scalar)))).toMatchObject({
      ok: true,
    });
  });

  it("refuses the identity as R before the runtime is asked", async () => {
    // OpenSSL 3.0 and 4.0 confirm this signature and the Node of this repository
    // does not, so the refusal must not be left to the runtime.
    const signature = receipt(signedWith(Buffer.from(IDENTITY, "hex"), 0n));
    expect(await answer(signature)).toEqual(refused("receipt_malformed"));
    const verify = vi.spyOn(globalThis.crypto.subtle, "verify").mockResolvedValue(true);
    expect(await createReceiptRunVerifier()(signature, EXPECTED, [trusted])).toEqual(
      refused("receipt_malformed"),
    );
    expect(verify).not.toHaveBeenCalled();
  });

  it("refuses R of mixed order, which this runtime does not confirm either", async () => {
    // R plus the point of order 2 is (-x, -y): y becomes p - y and the sign of x turns.
    const y = numberOf(nonce.point) & (2n ** 255n - 1n);
    const mixed = bytesOf(FIELD - y);
    mixed[31]! |= (nonce.point[31]! & 128) ^ 128;
    const signature = signedWith(mixed, nonce.scalar);
    // Multiplied by the cofactor the equation holds. A runtime that began to
    // check it that way would turn this false into true.
    expect(runtimeAccepts(signature)).toBe(false);
    expect(await answer(receipt(signature))).toEqual(refused("receipt_malformed"));
  });

  it.each(ed25519Points.rejected)("refuses $name ($class) as R and as the key", async (point) => {
    const bytes = Buffer.from(point.pointHex, "hex");
    for (const scalar of [0n, nonce.scalar]) {
      expect(await answer(receipt(signedWith(bytes, scalar)))).toEqual(
        refused("receipt_malformed"),
      );
    }
    const weak = {
      ...trusted,
      keyBase64Url: Buffer.from(SPKI_PREFIX + point.pointHex, "hex").toString("base64url"),
    };
    expect(await answer(honest(), [weak])).toEqual(refused("key_unknown"));
  });

  it("refuses the second spellings of the identity as R", async () => {
    for (const hex of ["01" + "00".repeat(30) + "80", "ee" + "ff".repeat(30) + "7f"]) {
      expect(await answer(receipt(signedWith(Buffer.from(hex, "hex"), 0n)))).toEqual(
        refused("receipt_malformed"),
      );
    }
  });

  it("refuses S out of range before the runtime is asked", async () => {
    const signature = signedWith(nonce.point, nonce.scalar);
    const s = numberOf(signature.subarray(32));
    const verify = vi.spyOn(globalThis.crypto.subtle, "verify").mockResolvedValue(true);
    for (const other of [s + GROUP_ORDER, GROUP_ORDER, 2n ** 256n - 1n]) {
      const malleated = receipt(Buffer.concat([nonce.point, bytesOf(other)]));
      expect(await createReceiptRunVerifier()(malleated, EXPECTED, [trusted])).toEqual(
        refused("receipt_malformed"),
      );
    }
    expect(verify).not.toHaveBeenCalled();
  });

  it("gives a wrong signature, a wrong commit and a wrong shape the reason of the full check", async () => {
    const wrong = signedWith(nonce.point, nonce.scalar + 1n);
    expect(await answer(receipt(wrong))).toEqual(refused("signature_invalid"));
    expect(await answer(honest(), [trusted], { ...EXPECTED, revision: 8 })).toEqual(
      refused("commit_mismatch"),
    );
    expect(await answer(receipt(wrong.subarray(1)))).toEqual(refused("receipt_malformed"));
    expect(await answer(honest(), [])).toEqual(refused("key_unknown"));
  });
});

describe("run verifier of receipts: what a run remembers (IP-17 8.5)", () => {
  const revokedAt = "2026-01-01T00:00:00.000Z";
  it.each<[string, Partial<EvidenceDomainKey>, string]>([
    ["revoked since", { revokedAt }, "key_revoked"],
    ["of another domain", { evidenceDomainId: receiptV2.otherEvidenceDomainId }, "key_scope"],
    ["of another purpose", { purpose: "checkpoint" as never }, "key_scope"],
    ["whose validity has ended", { validTo: PAYLOAD.acceptedAt }, "key_not_valid"],
    ["of another version", { keyVersion: "2" }, "key_unknown"],
  ])("judges a remembered key anew: one %s", async (_name, change, reason) => {
    expect(await answer(honest(), [{ ...trusted, ...change }])).toEqual(refused(reason));
  });

  it("checks the domain of the caller for every receipt", async () => {
    const other = { ...EXPECTED, evidenceDomainId: receiptV2.otherEvidenceDomainId };
    expect(await answer(honest(), [trusted], other)).toEqual(refused("domain_mismatch"));
  });

  it("judges every other point under a remembered id, whatever the runtime confirms", async () => {
    vi.spyOn(globalThis.crypto.subtle, "verify").mockResolvedValue(true);
    const run = createReceiptRunVerifier();
    expect(await run(honest(), EXPECTED, [trusted])).toMatchObject({ ok: true });
    for (const { pointHex } of ed25519Points.rejected) {
      const keyBase64Url = Buffer.from(SPKI_PREFIX + pointHex, "hex").toString("base64url");
      expect(await run(honest(), EXPECTED, [{ ...trusted, keyBase64Url }])).toEqual(
        refused("key_unknown"),
      );
    }
  });

  it("remembers the bytes of a key, not its id", async () => {
    const pair = generateKeyPairSync("ed25519");
    const same = {
      ...trusted,
      keyBase64Url: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    };
    expect(await answer(honest(), [same])).toEqual(refused("signature_invalid"));
    const weak = {
      ...trusted,
      keyBase64Url: Buffer.from(SPKI_PREFIX + IDENTITY, "hex").toString("base64url"),
    };
    expect(await answer(honest(), [weak])).toEqual(refused("key_unknown"));
    // Under the identity as the key [S]B = R holds for whoever picks S: the runtime confirms it.
    const forged = receipt(Buffer.concat([nonce.point, bytesOf(nonce.scalar % GROUP_ORDER)]));
    expect(await answer(forged, [weak])).toEqual(refused("key_unknown"));
  });

  it("judges one point for the whole run, where the full check judges two for each receipt", async () => {
    const run = createReceiptRunVerifier();
    const many = Array.from({ length: 5 }, (_, index) =>
      honest({ ...PAYLOAD, receiptId: `receipt-${index}` }),
    );
    for (const signed of many) {
      expect(await run(signed, EXPECTED, [trusted])).toMatchObject({ ok: true });
    }
    expect(domain.isSoundEd25519Point).toHaveBeenCalledTimes(1);
  });

  it("is the full check in a runtime that is not on OpenSSL", () => {
    expect(createReceiptRunVerifier(0)).toBe(verifySignedEvidenceReceiptV2);
  });
});

describe("run verifier of receipts: who uses it", () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  it("is never reached from the offline check", () => {
    const folder = "../../../scripts/evidence-verify/";
    const offline = readdirSync(new URL(folder, import.meta.url)).filter((name) =>
      name.endsWith(".ts"),
    );
    expect(offline).toContain("chain.ts");
    for (const path of [
      ...offline.map((name) => folder + name),
      "../chain-verify/verify-chain.ts",
      "../evidence-export/verify.ts",
    ]) {
      expect(source(path)).not.toMatch(/createReceiptRunVerifier|from ".*receipt-run/u);
    }
  });
});
