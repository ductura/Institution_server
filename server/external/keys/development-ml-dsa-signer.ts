import {
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
  type KeyObject,
} from "node:crypto";

import {
  decodeExactBase64Url,
  ML_DSA_65_SIGNATURE_BYTES,
  type Result,
} from "../../domain/index.ts";
import { assertDevelopmentSigner } from "./development-ed25519-signer.ts";
import type {
  MlDsaSignatureEnvelope,
  MlDsaVerificationKey,
  PqSigningKeyProvider,
} from "./pq-signing-key-provider.ts";

/**
 * Local/test-only ML-DSA-65 signer (PQ-POTPISI), the twin of
 * DevelopmentEd25519SigningKeyProvider: an ephemeral key in process memory,
 * refused unless NODE_ENV is development or test. Production uses the KMS
 * adapter (aws-kms-ml-dsa-signer.ts). Signs with the empty FIPS 204 context,
 * as AWS KMS does, so both give the same kind of signature.
 */
export class DevelopmentMlDsaSigningKeyProvider implements PqSigningKeyProvider {
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;
  private readonly keyId: string;
  private readonly keyVersion: string;

  constructor(keyId = "pisac-dev-ml-dsa-65", keyVersion = "ephemeral-v1") {
    this.keyId = keyId;
    this.keyVersion = keyVersion;
    assertDevelopmentSigner();
    const pair = generateKeyPairSync("ml-dsa-65");
    this.privateKey = pair.privateKey;
    this.publicKey = pair.publicKey;
  }

  async sign(message: Uint8Array): Promise<Result<MlDsaSignatureEnvelope>> {
    const signature = nodeSign(null, Buffer.from(message), this.privateKey);
    return {
      ok: true,
      value: {
        algorithm: "ML-DSA-65",
        keyId: this.keyId,
        keyVersion: this.keyVersion,
        signatureEncoding: "raw",
        signatureBase64Url: signature.toString("base64url"),
      },
    };
  }

  async publicVerificationKey(): Promise<Result<MlDsaVerificationKey>> {
    const der = this.publicKey.export({ type: "spki", format: "der" });
    return {
      ok: true,
      value: {
        algorithm: "ML-DSA-65",
        keyId: this.keyId,
        keyVersion: this.keyVersion,
        encoding: "spki-der",
        keyBase64Url: Buffer.from(der).toString("base64url"),
      },
    };
  }

  async verify(message: Uint8Array, signature: MlDsaSignatureEnvelope): Promise<Result<boolean>> {
    if (
      signature.algorithm !== "ML-DSA-65" ||
      signature.signatureEncoding !== "raw" ||
      signature.keyId !== this.keyId ||
      signature.keyVersion !== this.keyVersion
    ) {
      return { ok: true, value: false };
    }
    const bytes = decodeExactBase64Url(signature.signatureBase64Url, ML_DSA_65_SIGNATURE_BYTES);
    if (!bytes) return { ok: true, value: false };
    return { ok: true, value: nodeVerify(null, Buffer.from(message), this.publicKey, bytes) };
  }
}
