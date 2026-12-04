// PQ-POTPISI: the port of the post-quantum (ML-DSA-65, FIPS 204) signer, the
// second part of a hybrid signature next to the Ed25519 SigningKeyProvider.
// The same Result rules as signing-key-provider.ts (docs/CODE_STYLE.md §8):
// `verify` answers `{ ok: true, value: false }` for a signature that does not
// verify, and a failure only when the key or the KMS could not be reached.
// `message` is exactly the bytes ML-DSA signs; the hybrid signer passes the
// prefixed hybrid input (hybridPqSigningInput of server/domain).
import type { MlDsaSignatureEnvelope, MlDsaVerificationKey, Result } from "../../domain/index.ts";

export type PqSigningKeyProvider = {
  sign(message: Uint8Array): Promise<Result<MlDsaSignatureEnvelope>>;
  verify(message: Uint8Array, signature: MlDsaSignatureEnvelope): Promise<Result<boolean>>;
  publicVerificationKey(): Promise<Result<MlDsaVerificationKey>>;
};

export type { MlDsaSignatureEnvelope, MlDsaVerificationKey } from "../../domain/index.ts";
