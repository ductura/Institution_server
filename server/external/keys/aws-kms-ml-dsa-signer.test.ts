import { generateKeyPairSync, sign, verify } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  AWS_KMS_ML_DSA_65_KEY_SPEC,
  AWS_KMS_ML_DSA_ALGORITHM,
  AwsKmsMlDsaSigningKeyProvider,
  AwsSdkKmsMlDsaTransport,
  type AwsKmsMlDsaTransport,
} from "./aws-kms-ml-dsa-signer.ts";
import type { KmsCommandSender } from "./aws-kms-sdk-transport.ts";
import { KmsTransportError } from "./kms-transport-error.ts";
import { SIGNING_KEY_INCOMPATIBLE, SIGNING_KEY_NOT_TRUSTED } from "./signing-errors.ts";

// Invented account and key ids; no real AWS resource.
const ARN = "arn:aws:kms:eu-central-1:000000000000:key/11111111-2222-4333-8444-555555555555";
const OTHER_ARN = "arn:aws:kms:eu-central-1:000000000000:key/99999999-2222-4333-8444-555555555555";
const ALIAS = "alias/ductura-test-ml-dsa";
const pair = generateKeyPairSync("ml-dsa-65");
const SPKI = new Uint8Array(pair.publicKey.export({ type: "spki", format: "der" }));
const MESSAGE = new TextEncoder().encode("izmisljena poruka");

function fakeTransport(options: { keyArn?: string; keySpec?: string } = {}) {
  const calls: string[] = [];
  const transport: AwsKmsMlDsaTransport = {
    async sign(input) {
      calls.push(`sign:${input.keyId}:${input.signingAlgorithm}:${input.messageType}`);
      return {
        keyId: options.keyArn ?? ARN,
        signingAlgorithm: AWS_KMS_ML_DSA_ALGORITHM,
        signature: new Uint8Array(sign(null, input.message, pair.privateKey)),
      };
    },
    async verify(input) {
      calls.push(`verify:${input.keyId}`);
      return verify(null, input.message, pair.publicKey, input.signature);
    },
    async getPublicKey() {
      return {
        keyId: options.keyArn ?? ARN,
        keySpec: options.keySpec ?? AWS_KMS_ML_DSA_65_KEY_SPEC,
        keyUsage: "SIGN_VERIFY",
        signingAlgorithms: [AWS_KMS_ML_DSA_ALGORITHM],
        publicKeySpkiDer: SPKI,
      };
    },
  };
  return { transport, calls };
}

describe("AwsKmsMlDsaSigningKeyProvider", () => {
  it("signs through KMS with ML_DSA_SHAKE_256 RAW and names the concrete key ARN", async () => {
    const { transport, calls } = fakeTransport();
    const provider = new AwsKmsMlDsaSigningKeyProvider(transport, ALIAS, [ARN]);
    const signed = await provider.sign(MESSAGE);
    expect(signed.ok).toBe(true);
    if (!signed.ok) return;
    expect(signed.value).toMatchObject({ algorithm: "ML-DSA-65", keyId: ALIAS, keyVersion: ARN });
    expect(calls).toEqual([`sign:${ALIAS}:ML_DSA_SHAKE_256:RAW`]);
    await expect(provider.verify(MESSAGE, signed.value)).resolves.toEqual({
      ok: true,
      value: true,
    });
    // Verified against the ARN that signed, never the alias.
    expect(calls.at(-1)).toBe(`verify:${ARN}`);
  });

  it("refuses a key version outside the trusted list without calling KMS to verify", async () => {
    const { transport, calls } = fakeTransport({ keyArn: OTHER_ARN });
    const provider = new AwsKmsMlDsaSigningKeyProvider(transport, ALIAS, [ARN]);
    await expect(provider.sign(MESSAGE)).resolves.toEqual({
      ok: false,
      error: SIGNING_KEY_NOT_TRUSTED,
    });
    await expect(provider.publicVerificationKey()).resolves.toEqual({
      ok: false,
      error: SIGNING_KEY_NOT_TRUSTED,
    });
    const before = calls.length;
    const forged = {
      algorithm: "ML-DSA-65" as const,
      keyId: ALIAS,
      keyVersion: OTHER_ARN,
      signatureEncoding: "raw" as const,
      signatureBase64Url: "A".repeat(4412),
    };
    await expect(provider.verify(MESSAGE, forged)).resolves.toEqual({ ok: true, value: false });
    expect(calls).toHaveLength(before);
  });

  it("refuses a KMS key of another spec", async () => {
    const { transport } = fakeTransport({ keySpec: "ML_DSA_44" });
    const provider = new AwsKmsMlDsaSigningKeyProvider(transport, ALIAS, [ARN]);
    await expect(provider.publicVerificationKey()).resolves.toEqual({
      ok: false,
      error: SIGNING_KEY_INCOMPATIBLE,
    });
  });

  it("turns a classified transport fault into its result", async () => {
    const { transport } = fakeTransport();
    transport.sign = async () => {
      throw new KmsTransportError("timeout", "sign");
    };
    const provider = new AwsKmsMlDsaSigningKeyProvider(transport, ALIAS, [ARN]);
    const signed = await provider.sign(MESSAGE);
    expect(signed.ok === false && signed.error.code).toBe("SIGNING_TIMEOUT");
  });

  it("throws on a broken precondition (empty key, empty trust list, oversized message)", async () => {
    const { transport } = fakeTransport();
    expect(() => new AwsKmsMlDsaSigningKeyProvider(transport, " ", [ARN])).toThrow();
    expect(() => new AwsKmsMlDsaSigningKeyProvider(transport, ALIAS, [])).toThrow();
    const provider = new AwsKmsMlDsaSigningKeyProvider(transport, ALIAS, [ARN]);
    await expect(provider.sign(new Uint8Array(4097))).rejects.toThrow(/size/);
  });
});

describe("AwsSdkKmsMlDsaTransport", () => {
  const sender = (answer: Record<string, unknown>): KmsCommandSender => ({
    send: async () => answer,
  });

  it("accepts a complete ML-DSA answer for the key asked", async () => {
    const signature = new Uint8Array(3309);
    const transport = new AwsSdkKmsMlDsaTransport(
      sender({ KeyId: ARN, SigningAlgorithm: AWS_KMS_ML_DSA_ALGORITHM, Signature: signature }),
      { timeoutMs: 1000 },
    );
    const out = await transport.sign({
      keyId: ALIAS,
      message: MESSAGE,
      messageType: "RAW",
      signingAlgorithm: AWS_KMS_ML_DSA_ALGORITHM,
    });
    expect(out.keyId).toBe(ARN);
  });

  it("refuses a signature of another size or another algorithm", async () => {
    for (const answer of [
      { KeyId: ARN, SigningAlgorithm: AWS_KMS_ML_DSA_ALGORITHM, Signature: new Uint8Array(64) },
      { KeyId: ARN, SigningAlgorithm: "ED25519_SHA_512", Signature: new Uint8Array(3309) },
      {
        KeyId: OTHER_ARN,
        SigningAlgorithm: AWS_KMS_ML_DSA_ALGORITHM,
        Signature: new Uint8Array(3309),
      },
    ]) {
      const transport = new AwsSdkKmsMlDsaTransport(sender(answer), { timeoutMs: 1000 });
      await expect(
        transport.sign({
          keyId: ARN,
          message: MESSAGE,
          messageType: "RAW",
          signingAlgorithm: AWS_KMS_ML_DSA_ALGORITHM,
        }),
      ).rejects.toMatchObject({ kind: "invalid_response" });
    }
  });

  it("reads KMSInvalidSignatureException as a signature that does not verify", async () => {
    const transport = new AwsSdkKmsMlDsaTransport(
      {
        send: async () => {
          throw Object.assign(new Error("x"), {
            name: "KMSInvalidSignatureException",
            $fault: "client",
          });
        },
      },
      { timeoutMs: 1000 },
    );
    await expect(
      transport.verify({
        keyId: ARN,
        message: MESSAGE,
        signature: new Uint8Array(3309),
        messageType: "RAW",
        signingAlgorithm: AWS_KMS_ML_DSA_ALGORITHM,
      }),
    ).resolves.toBe(false);
  });

  it("refuses a public key of another spec", async () => {
    const transport = new AwsSdkKmsMlDsaTransport(
      sender({
        KeyId: ARN,
        KeySpec: "ECC_NIST_EDWARDS25519",
        KeyUsage: "SIGN_VERIFY",
        SigningAlgorithms: [AWS_KMS_ML_DSA_ALGORITHM],
        PublicKey: SPKI,
      }),
      { timeoutMs: 1000 },
    );
    await expect(transport.getPublicKey({ keyId: ARN })).rejects.toMatchObject({
      kind: "invalid_response",
    });
  });
});
