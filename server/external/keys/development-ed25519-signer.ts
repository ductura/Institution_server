import {
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
  type KeyObject,
} from "node:crypto";

import type { Result } from "../../domain/index.ts";
import { decodeEd25519SignatureBase64Url } from "./ed25519-signature-encoding.ts";
import type {
  PublicVerificationKey,
  SignatureEnvelope,
  SigningKeyProvider,
} from "./signing-key-provider.ts";

/**
 * The guard of every in-memory development signer (Ed25519 here, ML-DSA-65 in
 * development-ml-dsa-signer.ts). An allowlist, as for the fake login
 * provider: an unset, empty or misspelt NODE_ENV counts as production (F-020).
 */
export function assertDevelopmentSigner(): void {
  if (process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test") {
    throw new Error("development signer is prohibited in production");
  }
}

/**
 * Local/test-only Ed25519 signer.
 *
 * It intentionally generates an ephemeral private key in process memory and
 * refuses construction unless NODE_ENV is development or test. Production evidence signing
 * must use the future KMS/HSM adapter instead.
 */
export class DevelopmentEd25519SigningKeyProvider implements SigningKeyProvider {
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;
  private readonly keyId: string;
  private readonly keyVersion: string;

  constructor(keyId = "pisac-dev-ed25519", keyVersion = "ephemeral-v1") {
    this.keyId = keyId;
    this.keyVersion = keyVersion;
    assertDevelopmentSigner();
    const pair = generateKeyPairSync("ed25519");
    this.privateKey = pair.privateKey;
    this.publicKey = pair.publicKey;
  }

  // The key is in process memory, so these have no expected fault.
  async sign(message: Uint8Array): Promise<Result<SignatureEnvelope>> {
    const signature = nodeSign(null, Buffer.from(message), this.privateKey);
    return {
      ok: true,
      value: {
        algorithm: "Ed25519",
        keyId: this.keyId,
        keyVersion: this.keyVersion,
        signatureEncoding: "raw",
        signatureBase64Url: signature.toString("base64url"),
      },
    };
  }

  async publicVerificationKey(): Promise<Result<PublicVerificationKey>> {
    const der = this.publicKey.export({
      type: "spki",
      format: "der",
    });
    return {
      ok: true,
      value: {
        algorithm: "Ed25519",
        keyId: this.keyId,
        keyVersion: this.keyVersion,
        encoding: "spki-der",
        keyBase64Url: Buffer.from(der).toString("base64url"),
      },
    };
  }

  async verify(message: Uint8Array, signature: SignatureEnvelope): Promise<Result<boolean>> {
    if (
      signature.algorithm !== "Ed25519" ||
      signature.signatureEncoding !== "raw" ||
      signature.keyId !== this.keyId ||
      signature.keyVersion !== this.keyVersion
    ) {
      return { ok: true, value: false };
    }
    const bytes = decodeEd25519SignatureBase64Url(signature.signatureBase64Url);
    if (!bytes) return { ok: true, value: false };
    return { ok: true, value: nodeVerify(null, Buffer.from(message), this.publicKey, bytes) };
  }
}
