import { describe, expect, it } from "vitest";

import {
  verifyReceiptSignatures,
  type MlDsaSignatureEnvelope,
  type Result,
} from "../../domain/index.ts";
import { DevelopmentEd25519SigningKeyProvider } from "./development-ed25519-signer.ts";
import { DevelopmentMlDsaSigningKeyProvider } from "./development-ml-dsa-signer.ts";
import { createHybridSigner } from "./hybrid-signer.ts";
import type { PqSigningKeyProvider } from "./pq-signing-key-provider.ts";
import { kmsTransportError } from "./signing-errors.ts";

const MESSAGE = new TextEncoder().encode("ductus-submission-receipt-v2\nizmisljeno");

describe("createHybridSigner", () => {
  it("gives a legacy Ed25519 signature and a hybrid that carries it", async () => {
    const classical = new DevelopmentEd25519SigningKeyProvider();
    const pq = new DevelopmentMlDsaSigningKeyProvider();
    const signed = await createHybridSigner({ classical, pq }).sign(MESSAGE);
    expect(signed.ok).toBe(true);
    if (!signed.ok) return;
    const { signature, hybridSignature } = signed.value;
    expect(hybridSignature.algorithm).toEqual(["Ed25519", "ML-DSA-65"]);
    expect(hybridSignature.components[0]).toEqual(signature);
    // The legacy part alone still verifies with the Ed25519 signer, as before.
    await expect(classical.verify(MESSAGE, signature)).resolves.toEqual({ ok: true, value: true });

    const edKey = await classical.publicVerificationKey();
    const pqKey = await pq.publicVerificationKey();
    if (!edKey.ok || !pqKey.ok) throw new Error("setup");
    const answer = await verifyReceiptSignatures(
      { message: MESSAGE, signature, hybridSignature, signedAt: "2026-12-04T10:00:00Z" },
      { ed25519: () => edKey.value, mlDsa: () => pqKey.value },
      { requireHybridFrom: "2026-12-01T00:00:00Z" },
    );
    expect(answer).toEqual({ ok: true, algorithms: ["Ed25519", "ML-DSA-65"] });
  });

  it("never hands out a hybrid whose ML-DSA part signed the bare message", async () => {
    // A PQ signer that ignores the hybrid prefix (signs other bytes) is caught by self-verification.
    const real = new DevelopmentMlDsaSigningKeyProvider();
    const wrong: PqSigningKeyProvider = {
      sign: () => real.sign(MESSAGE),
      verify: (m, s) => real.verify(m, s),
      publicVerificationKey: () => real.publicVerificationKey(),
    };
    const signed = await createHybridSigner({
      classical: new DevelopmentEd25519SigningKeyProvider(),
      pq: wrong,
    }).sign(MESSAGE);
    expect(signed).toEqual({ ok: false, error: kmsTransportError("invalid_response") });
  });

  it("passes on the fault of a part, never a half signature", async () => {
    const fault: Result<MlDsaSignatureEnvelope> = {
      ok: false,
      error: { code: "SIGNING_TIMEOUT", messageKey: "signing.timeout" },
    };
    const real = new DevelopmentMlDsaSigningKeyProvider();
    const failing: PqSigningKeyProvider = {
      sign: async () => fault,
      verify: (m, s) => real.verify(m, s),
      publicVerificationKey: () => real.publicVerificationKey(),
    };
    const signed = await createHybridSigner({
      classical: new DevelopmentEd25519SigningKeyProvider(),
      pq: failing,
    }).sign(MESSAGE);
    expect(signed).toEqual(fault);
  });
});
