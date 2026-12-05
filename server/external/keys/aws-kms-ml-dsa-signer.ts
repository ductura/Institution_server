// PQ-POTPISI: the production ML-DSA-65 signer over AWS KMS (key spec
// ML_DSA_65, signing algorithm ML_DSA_SHAKE_256, message type RAW), the PQ
// part of the hybrid signature. Built like aws-kms-ed25519-signer.ts: the
// private key never leaves KMS (D-71), the transport is injected, keyVersion
// is the concrete key ARN that signed, and every key version used to sign or
// verify must be on the trusted list from the key registry. KMS signs
// ML-DSA with the empty FIPS 204 context; the hybrid domain prefix is in the
// message (hybridPqSigningInput of server/domain).
import { GetPublicKeyCommand, SignCommand, VerifyCommand } from "@aws-sdk/client-kms";

import {
  decodeExactBase64Url,
  mlDsa65KeyFromSpki,
  ML_DSA_65_SIGNATURE_BYTES,
  type AppError,
  type Result,
} from "../../domain/index.ts";
import { answersRequest, AwsSdkKmsSender, isBytes } from "./aws-kms-sdk-transport.ts";
import { KmsTransportError } from "./kms-transport-error.ts";
import type {
  MlDsaSignatureEnvelope,
  MlDsaVerificationKey,
  PqSigningKeyProvider,
} from "./pq-signing-key-provider.ts";
import {
  kmsTransportError,
  SIGNING_KEY_INCOMPATIBLE,
  SIGNING_KEY_NOT_TRUSTED,
} from "./signing-errors.ts";

export const AWS_KMS_ML_DSA_65_KEY_SPEC = "ML_DSA_65" as const; // gitleaks:allow (public AWS KMS key spec name, not a secret)
export const AWS_KMS_ML_DSA_ALGORITHM = "ML_DSA_SHAKE_256" as const;
const AWS_KMS_RAW = "RAW" as const;
const SIGN_VERIFY = "SIGN_VERIFY" as const;
/** KMS takes at most 4096 bytes as a RAW message; a hybrid receipt input is far below. */
const MAX_KMS_RAW_MESSAGE_BYTES = 4096;

export type AwsKmsMlDsaSignResult = {
  keyId: string;
  signingAlgorithm: string;
  signature: Uint8Array;
};

export type AwsKmsMlDsaPublicKeyResult = {
  keyId: string;
  keySpec: string;
  keyUsage: string;
  signingAlgorithms: readonly string[];
  publicKeySpkiDer: Uint8Array;
};

export type AwsKmsMlDsaTransport = {
  sign(input: {
    keyId: string;
    message: Uint8Array;
    messageType: typeof AWS_KMS_RAW;
    signingAlgorithm: typeof AWS_KMS_ML_DSA_ALGORITHM;
  }): Promise<AwsKmsMlDsaSignResult>;
  verify(input: {
    keyId: string;
    message: Uint8Array;
    signature: Uint8Array;
    messageType: typeof AWS_KMS_RAW;
    signingAlgorithm: typeof AWS_KMS_ML_DSA_ALGORITHM;
  }): Promise<boolean>;
  getPublicKey(input: { keyId: string }): Promise<AwsKmsMlDsaPublicKeyResult>;
};

/** AwsKmsMlDsaTransport over the official AWS SDK, with the deadline of AwsSdkKmsSender. */
export class AwsSdkKmsMlDsaTransport extends AwsSdkKmsSender implements AwsKmsMlDsaTransport {
  async sign(input: Parameters<AwsKmsMlDsaTransport["sign"]>[0]): Promise<AwsKmsMlDsaSignResult> {
    const out = await this.send(
      new SignCommand({
        KeyId: input.keyId,
        Message: input.message,
        MessageType: input.messageType,
        SigningAlgorithm: input.signingAlgorithm,
      }),
      "sign",
    );
    if (
      !answersRequest(input.keyId, out.KeyId) ||
      out.SigningAlgorithm !== AWS_KMS_ML_DSA_ALGORITHM ||
      !isBytes(out.Signature) ||
      out.Signature.byteLength !== ML_DSA_65_SIGNATURE_BYTES
    ) {
      throw new KmsTransportError("invalid_response", "sign");
    }
    return { keyId: out.KeyId, signingAlgorithm: out.SigningAlgorithm, signature: out.Signature };
  }

  async verify(input: Parameters<AwsKmsMlDsaTransport["verify"]>[0]): Promise<boolean> {
    let out: Record<string, unknown>;
    try {
      out = await this.send(
        new VerifyCommand({
          KeyId: input.keyId,
          Message: input.message,
          Signature: input.signature,
          MessageType: input.messageType,
          SigningAlgorithm: input.signingAlgorithm,
        }),
        "verify",
      );
    } catch (error) {
      // KMS answers a signature that does not verify with this exception.
      if (
        error instanceof KmsTransportError &&
        error.kind === "service_error" &&
        error.awsErrorName === "KMSInvalidSignatureException"
      ) {
        return false;
      }
      throw error;
    }
    if (
      !answersRequest(input.keyId, out.KeyId) ||
      out.SigningAlgorithm !== AWS_KMS_ML_DSA_ALGORITHM ||
      typeof out.SignatureValid !== "boolean"
    ) {
      throw new KmsTransportError("invalid_response", "verify");
    }
    return out.SignatureValid;
  }

  async getPublicKey(
    input: Parameters<AwsKmsMlDsaTransport["getPublicKey"]>[0],
  ): Promise<AwsKmsMlDsaPublicKeyResult> {
    const out = await this.send(new GetPublicKeyCommand({ KeyId: input.keyId }), "getPublicKey");
    const algorithms = out.SigningAlgorithms;
    if (
      !answersRequest(input.keyId, out.KeyId) ||
      out.KeySpec !== AWS_KMS_ML_DSA_65_KEY_SPEC ||
      out.KeyUsage !== SIGN_VERIFY ||
      !Array.isArray(algorithms) ||
      !algorithms.every((a) => typeof a === "string") ||
      !algorithms.includes(AWS_KMS_ML_DSA_ALGORITHM) ||
      !isBytes(out.PublicKey)
    ) {
      throw new KmsTransportError("invalid_response", "getPublicKey");
    }
    return {
      keyId: out.KeyId,
      keySpec: out.KeySpec,
      keyUsage: out.KeyUsage,
      signingAlgorithms: algorithms as string[],
      publicKeySpkiDer: out.PublicKey,
    };
  }
}

const failure = (error: AppError): { ok: false; error: AppError } => ({ ok: false, error });

/** A classified KmsTransportError becomes its result; anything else rethrows (§8). */
async function call<T>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof KmsTransportError) return failure(kmsTransportError(error.kind));
    throw error;
  }
}

const toBase64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

export class AwsKmsMlDsaSigningKeyProvider implements PqSigningKeyProvider {
  private readonly transport: AwsKmsMlDsaTransport;
  private readonly configuredKeyId: string;
  private readonly trustedKeyVersions: ReadonlySet<string>;

  constructor(
    transport: AwsKmsMlDsaTransport,
    configuredKeyId: string,
    trustedKeyVersions: readonly string[],
  ) {
    this.transport = transport;
    this.configuredKeyId = configuredKeyId;
    if (!configuredKeyId.trim()) throw new Error("aws-kms: key id required");
    this.trustedKeyVersions = new Set(trustedKeyVersions.filter((version) => version.trim()));
    if (this.trustedKeyVersions.size === 0) {
      throw new Error("aws-kms: trusted key versions required");
    }
  }

  async sign(message: Uint8Array): Promise<Result<MlDsaSignatureEnvelope>> {
    // A precondition of the caller, so a programming error that throws (§8).
    if (message.byteLength < 1 || message.byteLength > MAX_KMS_RAW_MESSAGE_BYTES) {
      throw new Error("aws-kms: raw message size unsupported");
    }
    const signed = await call(() =>
      this.transport.sign({
        keyId: this.configuredKeyId,
        message,
        messageType: AWS_KMS_RAW,
        signingAlgorithm: AWS_KMS_ML_DSA_ALGORITHM,
      }),
    );
    if (!signed.ok) return signed;
    const result = signed.value;
    if (
      !result.keyId.trim() ||
      result.signingAlgorithm !== AWS_KMS_ML_DSA_ALGORITHM ||
      result.signature.byteLength !== ML_DSA_65_SIGNATURE_BYTES
    ) {
      return failure(kmsTransportError("invalid_response"));
    }
    if (!this.trustedKeyVersions.has(result.keyId)) return failure(SIGNING_KEY_NOT_TRUSTED);
    return {
      ok: true,
      value: {
        algorithm: "ML-DSA-65",
        keyId: this.configuredKeyId,
        keyVersion: result.keyId,
        signatureEncoding: "raw",
        signatureBase64Url: toBase64Url(result.signature),
      },
    };
  }

  async verify(message: Uint8Array, signature: MlDsaSignatureEnvelope): Promise<Result<boolean>> {
    const invalid = { ok: true, value: false } as const;
    if (
      signature.algorithm !== "ML-DSA-65" ||
      signature.signatureEncoding !== "raw" ||
      signature.keyId !== this.configuredKeyId ||
      !this.trustedKeyVersions.has(signature.keyVersion)
    ) {
      return invalid;
    }
    // Strictly decoded first: a malformed encoding never reaches KMS.
    const bytes = decodeExactBase64Url(signature.signatureBase64Url, ML_DSA_65_SIGNATURE_BYTES);
    if (!bytes) return invalid;
    return call(() =>
      this.transport.verify({
        // The exact key version that signed, never a possibly rotated alias.
        keyId: signature.keyVersion,
        message,
        signature: bytes,
        messageType: AWS_KMS_RAW,
        signingAlgorithm: AWS_KMS_ML_DSA_ALGORITHM,
      }),
    );
  }

  async publicVerificationKey(): Promise<Result<MlDsaVerificationKey>> {
    const fetched = await call(() => this.transport.getPublicKey({ keyId: this.configuredKeyId }));
    if (!fetched.ok) return fetched;
    const result = fetched.value;
    if (
      !result.keyId.trim() ||
      result.keySpec !== AWS_KMS_ML_DSA_65_KEY_SPEC ||
      result.keyUsage !== SIGN_VERIFY ||
      !result.signingAlgorithms.includes(AWS_KMS_ML_DSA_ALGORITHM) ||
      mlDsa65KeyFromSpki(result.publicKeySpkiDer) === null
    ) {
      return failure(SIGNING_KEY_INCOMPATIBLE);
    }
    if (!this.trustedKeyVersions.has(result.keyId)) return failure(SIGNING_KEY_NOT_TRUSTED);
    return {
      ok: true,
      value: {
        algorithm: "ML-DSA-65",
        keyId: this.configuredKeyId,
        keyVersion: result.keyId,
        encoding: "spki-der",
        keyBase64Url: toBase64Url(result.publicKeySpkiDer),
      },
    };
  }
}
