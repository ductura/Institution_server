// PQ-POTPISI: the hybrid signer, Ed25519 (SigningKeyProvider) and ML-DSA-65
// (PqSigningKeyProvider) over one message. The Ed25519 part signs the message
// itself and is the legacy `signature` of the receipt unchanged; the ML-DSA
// part signs the hybrid input that names the algorithm list
// (hybridPqSigningInput of server/domain). Before anything leaves the signer
// both parts are verified locally against the public keys of both providers
// with the same verifier every reader uses (verifyHybridSignature); a hybrid
// that does not verify is SIGNING_INVALID_RESPONSE (the signer answered
// something that is no signature of this message), never a half signature.
import {
  HYBRID_SIGNATURE_SCHEMA,
  hybridPqSigningInput,
  verifyHybridSignature,
  type HybridSignatureV1,
  type Result,
  type SignatureEnvelope,
} from "../../domain/index.ts";
import type { PqSigningKeyProvider } from "./pq-signing-key-provider.ts";
import { kmsTransportError } from "./signing-errors.ts";
import type { SigningKeyProvider } from "./signing-key-provider.ts";

export type HybridSignatures = {
  /** The legacy Ed25519 envelope: what a verifier that knows only Ed25519 reads. */
  signature: SignatureEnvelope;
  /** `algorithm: ["Ed25519", "ML-DSA-65"]`; its first part is `signature` itself. */
  hybridSignature: HybridSignatureV1;
};

export type HybridSigningKeyProvider = {
  sign(message: Uint8Array): Promise<Result<HybridSignatures>>;
};

const INVALID = kmsTransportError("invalid_response");

export function createHybridSigner(providers: {
  classical: SigningKeyProvider;
  pq: PqSigningKeyProvider;
}): HybridSigningKeyProvider {
  const { classical, pq } = providers;
  return {
    async sign(message) {
      const [first, second, firstKey, secondKey] = await Promise.all([
        classical.sign(message),
        pq.sign(hybridPqSigningInput(message)),
        classical.publicVerificationKey(),
        pq.publicVerificationKey(),
      ]);
      // The first fault wins, in this order, so the code is stable.
      for (const answer of [first, second, firstKey, secondKey]) {
        if (!answer.ok) return answer;
      }
      if (!first.ok || !second.ok || !firstKey.ok || !secondKey.ok) {
        return { ok: false, error: INVALID };
      }
      if (first.value.algorithm !== "Ed25519") return { ok: false, error: INVALID };
      const hybridSignature: HybridSignatureV1 = {
        hybridSchema: HYBRID_SIGNATURE_SCHEMA,
        algorithm: ["Ed25519", "ML-DSA-65"],
        components: [{ ...first.value, algorithm: "Ed25519" }, second.value],
      };
      const verified = await verifyHybridSignature(message, hybridSignature, {
        ed25519: firstKey.value,
        mlDsa: secondKey.value,
      });
      if (!verified.ok) return { ok: false, error: INVALID };
      return { ok: true, value: { signature: first.value, hybridSignature } };
    },
  };
}
