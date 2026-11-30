import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import { beforeAll, describe, expect, it } from "vitest";

import { createFakeClock } from "../clock/index.ts";
import {
  createFakeCrlServer,
  createFakeTsa,
  createTestPki,
  FAKE_CRL_INTERMEDIATE_URL,
  FAKE_CRL_MODES,
  FAKE_CRL_ROOT_URL,
  fakeTsaNetwork,
  type TestPki,
} from "./index.ts";

const DISTRIBUTION_POINTS = "2.5.29.31";

function parseCrl(bytes: Uint8Array): pkijs.CertificateRevocationList {
  const asn = asn1js.fromBER(bytes);
  if (asn.offset !== bytes.byteLength) throw new Error("trailing bytes");
  return new pkijs.CertificateRevocationList({ schema: asn.result });
}

async function body(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer());
}

describe("fake CRL server (ISTR-2 step 3, O-5 (b))", () => {
  const clock = createFakeClock("2026-11-29T00:05:00.000Z");
  let pki: TestPki;
  beforeAll(async () => {
    pki = await createTestPki(clock.now());
  });

  it("puts one distribution point on the intermediate and on every TSA certificate", () => {
    for (const c of [pki.intermediate, pki.tsa, pki.expiredTsa, pki.wrongEkuTsa])
      expect(c.certificate.extensions?.some((e) => e.extnID === DISTRIBUTION_POINTS)).toBe(true);
    expect(pki.root.certificate.extensions?.some((e) => e.extnID === DISTRIBUTION_POINTS)).toBe(
      false,
    );
  });

  it("valid: each CRL is signed by its issuer, covers now and revokes nothing", async () => {
    const server = await createFakeCrlServer({ mode: "valid", pki, clock });
    for (const [url, issuer] of [
      [FAKE_CRL_ROOT_URL, pki.root],
      [FAKE_CRL_INTERMEDIATE_URL, pki.intermediate],
    ] as const) {
      const crl = parseCrl(await body(await server.fetch(url)));
      expect(crl.issuer.isEqual(issuer.certificate.subject)).toBe(true);
      expect(await crl.verify({ issuerCertificate: issuer.certificate })).toBe(true);
      expect(crl.thisUpdate.value.getTime()).toBeLessThan(clock.now().getTime());
      expect(crl.nextUpdate!.value.getTime()).toBeGreaterThan(clock.now().getTime());
      expect(crl.revokedCertificates ?? []).toHaveLength(0);
    }
    expect(server.requests).toEqual([FAKE_CRL_ROOT_URL, FAKE_CRL_INTERMEDIATE_URL]);
  });

  it("revoked: the intermediate's CRL lists the valid TSA certificate", async () => {
    const server = await createFakeCrlServer({ mode: "revoked", pki, clock });
    const crl = parseCrl(await body(await server.fetch(FAKE_CRL_INTERMEDIATE_URL)));
    expect(crl.isCertificateRevoked(pki.tsa.certificate)).toBe(true);
    expect(await crl.verify({ issuerCertificate: pki.intermediate.certificate })).toBe(true);
  });

  it("wrong-signer: the intermediate's key does not verify its CRL", async () => {
    const server = await createFakeCrlServer({ mode: "wrong-signer", pki, clock });
    const crl = parseCrl(await body(await server.fetch(FAKE_CRL_INTERMEDIATE_URL)));
    expect(await crl.verify({ issuerCertificate: pki.intermediate.certificate })).toBe(false);
  });

  it("delta: the intermediate's CRL carries a critical deltaCRLIndicator and is validly signed", async () => {
    const server = await createFakeCrlServer({ mode: "delta", pki, clock });
    const crl = parseCrl(await body(await server.fetch(FAKE_CRL_INTERMEDIATE_URL)));
    const delta = crl.crlExtensions?.extensions.find((e) => e.extnID === "2.5.29.27");
    expect(delta?.critical).toBe(true);
    expect(await crl.verify({ issuerCertificate: pki.intermediate.certificate })).toBe(true);
  });

  it("stale: nextUpdate is before now", async () => {
    const server = await createFakeCrlServer({ mode: "stale", pki, clock });
    const crl = parseCrl(await body(await server.fetch(FAKE_CRL_ROOT_URL)));
    expect(crl.nextUpdate!.value.getTime()).toBeLessThan(clock.now().getTime());
  });

  it("unavailable gives 503, malformed gives bytes that are not a CRL, an unknown URL gives 503", async () => {
    const down = await createFakeCrlServer({ mode: "unavailable", pki, clock });
    expect((await down.fetch(FAKE_CRL_ROOT_URL)).status).toBe(503);
    const bad = await createFakeCrlServer({ mode: "malformed", pki, clock });
    expect(() => parseCrl(new Uint8Array([0x30, 0x82, 0xff, 0xff]))).toThrow();
    expect((await body(await bad.fetch(FAKE_CRL_ROOT_URL))).byteLength).toBe(4);
    const valid = await createFakeCrlServer({ mode: "valid", pki, clock });
    expect((await valid.fetch("http://crl.ductura.invalid/other.crl")).status).toBe(503);
  });

  it("refuses an unknown mode", async () => {
    expect(FAKE_CRL_MODES).toContain("valid");
    await expect(createFakeCrlServer({ mode: "x" as never, pki, clock })).rejects.toThrow(/mode/u);
  });

  it("fakeTsaNetwork sends CRL URLs to the CRL server and the rest to the TSA", async () => {
    const tsa = await createFakeTsa({ mode: "valid", pki, clock });
    const crl = await createFakeCrlServer({ mode: "valid", pki, clock });
    const fetch = fakeTsaNetwork(tsa, crl);
    await fetch(FAKE_CRL_ROOT_URL);
    await fetch("https://tsa.ductura.invalid/", { method: "POST", body: new Uint8Array([1]) });
    expect(crl.requests).toEqual([FAKE_CRL_ROOT_URL]);
    expect(tsa.requests).toHaveLength(1);
  });
});
