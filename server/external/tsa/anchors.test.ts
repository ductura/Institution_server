import { createHash, X509Certificate } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  parseCertificates,
  PILOT_TSA_CONFIG,
  PINNED_TSA_ANCHORS,
  pinnedTrustMaterial,
} from "./index.ts";

// O-3 (a): the roots are pinned in the repository. A changed byte of a root,
// a changed fingerprint or a TSA without its root fails here; changing a root
// therefore needs a pull request that also changes the fingerprint.
describe("pinned TSA anchors (ISTR-2 step 3, O-3 (a))", () => {
  it("one root per TSA of the pilot configuration, and no other", () => {
    expect(PINNED_TSA_ANCHORS.map((a) => a.tsaId).sort()).toEqual(
      PILOT_TSA_CONFIG.tsas.map((t) => t.id).sort(),
    );
  });

  for (const anchor of PINNED_TSA_ANCHORS)
    describe(anchor.tsaId, () => {
      const der = Buffer.from(anchor.derHex, "hex");
      const x509 = new X509Certificate(der);

      it("the DER hashes to the pinned fingerprint", () => {
        expect(createHash("sha256").update(x509.raw).digest("hex")).toBe(anchor.sha256);
        expect(anchor.sha256).toMatch(/^[0-9a-f]{64}$/u);
      });

      it("is a self-signed CA certificate, valid until at least 2037", () => {
        expect(x509.ca).toBe(true);
        expect(x509.subject).toBe(x509.issuer);
        expect(x509.verify(x509.publicKey)).toBe(true);
        expect(x509.subject.split("\n").join(", ")).toBe(anchor.subject);
        expect(new Date(x509.validTo).getUTCFullYear()).toBeGreaterThanOrEqual(2037);
      });

      it("is plain lower-case hex DER that the port parses", () => {
        expect(anchor.derHex).toMatch(/^(?:[0-9a-f]{2})+$/u);
        expect(Buffer.from(der).toString("hex")).toBe(anchor.derHex);
        expect(parseCertificates([new Uint8Array(der)])).toHaveLength(1);
      });
    });

  it("pinnedTrustMaterial gives each pilot TSA its root", () => {
    const trust = pinnedTrustMaterial();
    expect(trust.ok).toBe(true);
    if (!trust.ok) return;
    for (const tsa of PILOT_TSA_CONFIG.tsas) expect(trust.value[tsa.id]?.anchors).toHaveLength(1);
  });

  it("pinnedTrustMaterial refuses a root that is not hex DER, and a TSA pinned twice", () => {
    const [first] = PINNED_TSA_ANCHORS;
    const bad = [{ ...first!, derHex: "zz" }];
    const twice = [first!, first!];
    for (const anchors of [bad, twice]) {
      const trust = pinnedTrustMaterial(anchors);
      expect(trust.ok ? "ok" : trust.error.code).toBe("TSA_ANCHORS_INVALID");
    }
  });
});
