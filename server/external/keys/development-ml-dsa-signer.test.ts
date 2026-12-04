import { afterEach, describe, expect, it, vi } from "vitest";

import { verifyMlDsaPart } from "../../domain/index.ts";
import { DevelopmentMlDsaSigningKeyProvider } from "./development-ml-dsa-signer.ts";

const MESSAGE = new TextEncoder().encode("izmisljena poruka");

describe("DevelopmentMlDsaSigningKeyProvider", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("signs and verifies its own ML-DSA-65 signatures", async () => {
    const signer = new DevelopmentMlDsaSigningKeyProvider();
    const signed = await signer.sign(MESSAGE);
    expect(signed.ok).toBe(true);
    if (!signed.ok) return;
    expect(signed.value.algorithm).toBe("ML-DSA-65");
    expect(signed.value.signatureBase64Url).toHaveLength(4412);
    await expect(signer.verify(MESSAGE, signed.value)).resolves.toEqual({ ok: true, value: true });
    await expect(signer.verify(new TextEncoder().encode("druga"), signed.value)).resolves.toEqual({
      ok: true,
      value: false,
    });
    await expect(signer.verify(MESSAGE, { ...signed.value, keyVersion: "drugi" })).resolves.toEqual(
      { ok: true, value: false },
    );
    await expect(
      signer.verify(MESSAGE, { ...signed.value, signatureBase64Url: "AAAA" }),
    ).resolves.toEqual({ ok: true, value: false });
  });

  it("publishes a key that the domain verifier accepts", async () => {
    const signer = new DevelopmentMlDsaSigningKeyProvider("k", "v");
    const key = await signer.publicVerificationKey();
    expect(key.ok && key.value.keyBase64Url.length).toBe(2632);
  });

  it("refuses to exist outside development and test", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => new DevelopmentMlDsaSigningKeyProvider()).toThrow(/prohibited in production/);
    vi.stubEnv("NODE_ENV", "");
    expect(() => new DevelopmentMlDsaSigningKeyProvider()).toThrow(/prohibited in production/);
  });

  it("is what the hybrid verifier reads when it signs the hybrid input", async () => {
    // verifyMlDsaPart prefixes the message itself; a plain signature of the message fails.
    const signer = new DevelopmentMlDsaSigningKeyProvider();
    const key = await signer.publicVerificationKey();
    const signed = await signer.sign(MESSAGE);
    if (!key.ok || !signed.ok) throw new Error("setup");
    await expect(verifyMlDsaPart(MESSAGE, signed.value, key.value)).resolves.toBe("invalid");
  });
});
