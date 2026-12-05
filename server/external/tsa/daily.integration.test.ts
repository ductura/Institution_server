import { createFakeClock } from "@ductura/test-fakes/clock";
import {
  createFakeCrlServer,
  createFakeTsa,
  createTestPki,
  FAKE_CRL_INTERMEDIATE_URL,
  FAKE_CRL_ROOT_URL,
  fakeTsaNetwork,
  generateTestKeys,
  issueTestCertificate,
  issueTestCrl,
  type FakeCrlMode,
  type FakeTsaMode,
  type TestPki,
} from "@ductura/test-fakes/tsa";
import * as pkijs from "pkijs";
import { beforeAll, describe, expect, it } from "vitest";

import {
  collectRevocation,
  createDailyTimeStamper,
  crlUrlsOf,
  MAX_CRL_BYTES,
  parseCertificates,
  type DailyTimeStampOutcome,
  type TsaClientDeps,
  type TsaConfig,
  type TsaFetch,
  type TrustMaterial,
} from "./index.ts";

// ISTR-2 step 3: the daily stamper calls both TSAs, keeps each verified
// response exactly as received with its chain, and collects the CRLs of the
// chain at the time of the stamp (O-5 (b)). Only the fake TSA and the fake CRL
// server answer; nothing reaches a network.

const START = "2026-11-29T00:05:00.000Z";
const DIGEST = new Uint8Array(32).fill(9);
const SIGNAL = new AbortController().signal;
const CONFIG: TsaConfig = {
  format: "ductura-tsa-v1",
  tsas: [
    { id: "digicert", url: "https://prvi.ductura.invalid/", timeoutMs: 20 },
    { id: "sectigo", url: "https://drugi.ductura.invalid/", timeoutMs: 20 },
  ],
  maxAttempts: 2,
  initialBackoffMs: 1000,
  clockSkewMs: 60_000,
};
const OPTIONS = { timeoutMs: 20, clockSkewMs: 60_000 };

let pki: TestPki;
let trust: Record<string, TrustMaterial>;

beforeAll(async () => {
  pki = await createTestPki(new Date(START));
  const anchors = parseCertificates([pki.root.der]) ?? [];
  trust = { digicert: { anchors }, sectigo: { anchors } };
});

function depsFor(fetch: TsaFetch): TsaClientDeps {
  const clock = createFakeClock(START);
  // No request times out unless a test asks for it: a 20 ms deadline would
  // otherwise depend on how busy the machine is.
  return {
    fetch,
    now: () => clock.now(),
    sleep: async () => {},
    timeout: () => new AbortController().signal,
  };
}

async function network(tsaMode: FakeTsaMode, crlMode: FakeCrlMode) {
  const clock = createFakeClock(START);
  const tsa = await createFakeTsa({ mode: tsaMode, pki, clock });
  const crl = await createFakeCrlServer({ mode: crlMode, pki, clock });
  return { tsa, crl, fetch: fakeTsaNetwork(tsa, crl) as TsaFetch };
}

const path = () => [pki.tsa.der, pki.intermediate.der, pki.root.der];

function okOutcome(outcome: DailyTimeStampOutcome | undefined) {
  if (!outcome?.ok) throw new Error(`expected a stamp, got ${JSON.stringify(outcome)}`);
  return outcome;
}

describe("createDailyTimeStamper", () => {
  it("stamps with both TSAs and keeps the response, the chain and both CRLs exactly as received", async () => {
    const { tsa, crl, fetch } = await network("valid", "valid");
    // By URL: the two TSAs are called concurrently, so the order of answers is not fixed.
    const responses = new Map<string, Uint8Array>();
    const recording: TsaFetch = async (url, init) => {
      const response = await fetch(url, init);
      if (!url.startsWith("http://crl."))
        responses.set(url, new Uint8Array(await response.clone().arrayBuffer()));
      return response;
    };
    const outcomes = await createDailyTimeStamper(
      CONFIG,
      trust,
      depsFor(recording),
    )(DIGEST, SIGNAL);
    expect(outcomes.map((o) => [o.tsaId, o.ok, o.attempts])).toEqual([
      ["digicert", true, 1],
      ["sectigo", true, 1],
    ]);
    expect(tsa.requests.every((r) => r.valid)).toBe(true);
    // A new nonce per request: the two request bodies differ.
    expect(Buffer.from(tsa.requests[0]!.der).equals(Buffer.from(tsa.requests[1]!.der))).toBe(false);
    for (const [i, outcome] of outcomes.entries()) {
      const stamp = okOutcome(outcome);
      const received = responses.get(CONFIG.tsas[i]!.url)!;
      expect(Buffer.from(stamp.tsr).equals(Buffer.from(received))).toBe(true);
      expect(stamp.certificates.map((c) => Buffer.from(c).toString("hex"))).toEqual(
        path().map((c) => Buffer.from(c).toString("hex")),
      );
      expect(stamp.crls).toHaveLength(2);
      expect(stamp.revocationProblem).toBeNull();
    }
    expect(crl.requests.filter((u) => u === FAKE_CRL_INTERMEDIATE_URL)).toHaveLength(2);
    expect(crl.requests.filter((u) => u === FAKE_CRL_ROOT_URL)).toHaveLength(2);
  });

  it("asked for some TSAs, calls only those (a retry of the missing stamps)", async () => {
    const { tsa, fetch } = await network("valid", "valid");
    const urls: string[] = [];
    const recording: TsaFetch = async (url, init) => {
      if (!url.startsWith("http://crl.")) urls.push(url);
      return fetch(url, init);
    };
    const stamper = createDailyTimeStamper(CONFIG, trust, depsFor(recording));
    const outcomes = await stamper(DIGEST, SIGNAL, ["sectigo"]);
    expect(outcomes.map((o) => [o.tsaId, o.ok])).toEqual([["sectigo", true]]);
    expect(urls).toEqual([CONFIG.tsas[1]!.url]);
    expect(tsa.requests).toHaveLength(1);
    expect(await stamper(DIGEST, SIGNAL, [])).toEqual([]);
  });
  it("a revoked TSA certificate is no stamp (TSA_REVOKED)", async () => {
    const { fetch } = await network("valid", "revoked");
    const outcomes = await createDailyTimeStamper(CONFIG, trust, depsFor(fetch))(DIGEST, SIGNAL);
    expect(outcomes.map((o) => (o.ok ? "ok" : o.code))).toEqual(["TSA_REVOKED", "TSA_REVOKED"]);
  });

  it.each([
    ["unavailable", "TSA_REVOCATION_UNAVAILABLE"],
    ["malformed", "TSA_REVOCATION_INVALID"],
    ["wrong-signer", "TSA_REVOCATION_INVALID"],
    ["stale", "TSA_REVOCATION_INVALID"],
    // A delta CRL alone cannot say "not revoked" (RFC 5280 §5.2.4).
    ["delta", "TSA_REVOCATION_INVALID"],
  ] as const)("CRL %s: the stamp is kept and the missing CRL is named (%s)", async (mode, code) => {
    const { fetch } = await network("valid", mode);
    const outcomes = await createDailyTimeStamper(CONFIG, trust, depsFor(fetch))(DIGEST, SIGNAL);
    for (const outcome of outcomes) {
      const stamp = okOutcome(outcome);
      expect(stamp.revocationProblem).toBe(code);
      expect(stamp.tsr.byteLength).toBeGreaterThan(0);
    }
  });

  it("a failing TSA gives its code after every attempt and fetches no CRL", async () => {
    const { tsa, crl, fetch } = await network("wrong-nonce", "valid");
    const outcomes = await createDailyTimeStamper(CONFIG, trust, depsFor(fetch))(DIGEST, SIGNAL);
    expect(outcomes).toEqual([
      { tsaId: "digicert", attempts: 2, ok: false, code: "TSA_NONCE_MISMATCH" },
      { tsaId: "sectigo", attempts: 2, ok: false, code: "TSA_NONCE_MISMATCH" },
    ]);
    expect(tsa.requests).toHaveLength(4);
    expect(crl.requests).toHaveLength(0);
  });

  it("the job's aborted signal ends every request and skips the waits between attempts", async () => {
    const { tsa, crl } = await network("timeout", "valid");
    const sleeps: number[] = [];
    const controller = new AbortController();
    const deps: TsaClientDeps = {
      fetch: fakeTsaNetwork(tsa, crl) as TsaFetch,
      now: () => new Date(START),
      // A wait that would never end on its own: only the abort can end it.
      sleep: (ms) => new Promise(() => void sleeps.push(ms)),
      timeout: () => new AbortController().signal,
    };
    const pending = createDailyTimeStamper(CONFIG, trust, deps)(DIGEST, controller.signal);
    setTimeout(() => controller.abort(), 5);
    const outcomes = await pending;
    expect(outcomes.map((o) => (o.ok ? "ok" : o.code))).toEqual(["TSA_TIMEOUT", "TSA_TIMEOUT"]);
    expect(tsa.requests.length).toBeLessThanOrEqual(4);
  });

  it("fetches one TSA's CRLs as soon as its stamp is in, while another TSA still waits", async () => {
    const { crl, fetch } = await network("valid", "valid");
    const controller = new AbortController();
    const fallback = setTimeout(() => controller.abort(), 1000);
    let crlAnswers = 0;
    const deps = depsFor(async (url, init) => {
      // The second TSA never answers on its own: only the job's abort ends it.
      if (url.startsWith("https://drugi.ductura.invalid/"))
        return new Promise<Response>((_, reject) => {
          if (init.signal?.aborted === true) reject(new Error("aborted"));
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        });
      // As a real network: a request whose signal has aborted gets no answer.
      if (init.signal?.aborted === true) throw new Error("aborted");
      const response = await fetch(url, init);
      if (url.startsWith("https://prvi.ductura.invalid/")) return response;
      if (++crlAnswers === 2) setTimeout(() => controller.abort(), 0);
      return response;
    });
    const outcomes = await createDailyTimeStamper(CONFIG, trust, deps)(DIGEST, controller.signal);
    clearTimeout(fallback);
    const first = okOutcome(outcomes[0]);
    expect(first.revocationProblem).toBeNull();
    expect(first.crls).toHaveLength(2);
    expect(crl.requests).toHaveLength(2);
    expect(outcomes[1]).toMatchObject({ tsaId: "sectigo", ok: false });
  });

  it("a TSA without trust material is TSA_ANCHORS_INVALID and is never called", async () => {
    const { tsa, fetch } = await network("valid", "valid");
    const outcomes = await createDailyTimeStamper(
      CONFIG,
      { digicert: trust["digicert"]! },
      depsFor(fetch),
    )(DIGEST, SIGNAL);
    expect(outcomes.map((o) => (o.ok ? "ok" : o.code))).toEqual(["ok", "TSA_ANCHORS_INVALID"]);
    expect(tsa.requests).toHaveLength(1);
  });
});

describe("collectRevocation", () => {
  it("reads the distribution points of the fake chain", () => {
    const [signer, intermediate, root] = parseCertificates(path())!;
    expect(crlUrlsOf(signer!)).toEqual([FAKE_CRL_INTERMEDIATE_URL]);
    expect(crlUrlsOf(intermediate!)).toEqual([FAKE_CRL_ROOT_URL]);
    expect(crlUrlsOf(root!)).toEqual([]);
  });

  it("GETs each CRL without following redirects", async () => {
    const seen: RequestInit[] = [];
    const { fetch } = await network("valid", "valid");
    const result = await collectRevocation(path(), new Date(START), OPTIONS, {
      ...depsFor(async (url, init) => {
        seen.push(init);
        return fetch(url, init);
      }),
    });
    expect(result.ok && result.value.problem).toBeNull();
    expect(seen.map((i) => [i.method, i.redirect])).toEqual([
      ["GET", "error"],
      ["GET", "error"],
    ]);
  });

  it("a CRL whose nextUpdate is before genTime is not used", async () => {
    const { fetch } = await network("valid", "valid");
    const later = new Date(Date.parse(START) + 30 * 24 * 60 * 60 * 1000);
    const result = await collectRevocation(path(), later, OPTIONS, depsFor(fetch));
    expect(result.ok && result.value).toEqual({ crls: [], problem: "TSA_REVOCATION_INVALID" });
  });

  it("a CRL issued in the future beyond the skew is not used", async () => {
    const { fetch } = await network("valid", "valid");
    const clock = createFakeClock("2026-11-28T00:00:00.000Z");
    const result = await collectRevocation(path(), new Date(START), OPTIONS, {
      ...depsFor(fetch),
      now: () => clock.now(),
    });
    expect(result.ok && result.value.problem).toBe("TSA_REVOCATION_INVALID");
  });

  it("a CRL over MAX_CRL_BYTES, a 404, a thrown fetch and a timeout are unavailable", async () => {
    const answers: TsaFetch[] = [
      async () =>
        new Response(new Uint8Array(16), {
          headers: { "content-length": String(MAX_CRL_BYTES + 1) },
        }),
      async () => new Response(null, { status: 404 }),
      async () => {
        throw new TypeError("fetch failed");
      },
      async (_url, init) =>
        new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    ];
    for (const answer of answers) {
      const result = await collectRevocation(path(), new Date(START), OPTIONS, {
        ...depsFor(answer),
        timeout: () => AbortSignal.timeout(5),
      });
      expect(result.ok && result.value).toEqual({
        crls: [],
        problem: "TSA_REVOCATION_UNAVAILABLE",
      });
    }
  });

  it("a CRL of the wrong issuer (the root's CRL for the TSA certificate) is invalid", async () => {
    const { fetch } = await network("valid", "valid");
    const swapped: TsaFetch = (url, init) =>
      fetch(url === FAKE_CRL_INTERMEDIATE_URL ? FAKE_CRL_ROOT_URL : url, init);
    const result = await collectRevocation(path(), new Date(START), OPTIONS, depsFor(swapped));
    expect(result.ok && result.value.problem).toBe("TSA_REVOCATION_INVALID");
    expect(result.ok && result.value.crls).toHaveLength(1);
  });

  it("a path that does not parse or has no issuer is invalid, without a request", async () => {
    let calls = 0;
    const counting: TsaFetch = async () => {
      calls++;
      return new Response(null, { status: 503 });
    };
    for (const bad of [[], [pki.root.der], [new Uint8Array([1, 2, 3]), pki.root.der]]) {
      const result = await collectRevocation(bad, new Date(START), OPTIONS, depsFor(counting));
      expect(result.ok ? "ok" : result.error.code).toBe("TSA_REVOCATION_INVALID");
    }
    expect(calls).toBe(0);
  });

  describe("refuses a CRL that cannot prove a certificate is not revoked (RFC 5280 §5.2, §6.3.3)", () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const times = () => ({
      thisUpdate: new Date(Date.parse(START) - 60_000),
      nextUpdate: new Date(Date.parse(START) + 7 * DAY_MS),
    });
    const idp = (fields: Record<string, unknown>) =>
      new pkijs.Extension({
        extnID: "2.5.29.28",
        critical: true,
        extnValue: new pkijs.IssuingDistributionPoint(fields).toSchema().toBER(false),
      });
    /** The TSA certificate's CRL replaced by `intermediateCrl`; the root's CRL as served. */
    async function withIntermediateCrl(intermediateCrl: Uint8Array) {
      const { fetch } = await network("valid", "valid");
      const swapped: TsaFetch = async (url, init) =>
        url === FAKE_CRL_INTERMEDIATE_URL
          ? new Response(new Uint8Array(intermediateCrl).buffer, { status: 200 })
          : fetch(url, init);
      const result = await collectRevocation(path(), new Date(START), OPTIONS, depsFor(swapped));
      if (!result.ok) throw new Error(result.error.code);
      return result.value;
    }

    it.each([
      ["only some reasons", { onlySomeReasons: 1 }],
      ["indirect", { indirectCRL: true }],
      ["only CA certificates, for an end-entity certificate", { onlyContainsCACerts: true }],
    ])("issuingDistributionPoint %s", async (_, fields) => {
      const crl = await issueTestCrl({
        issuer: pki.intermediate,
        ...times(),
        extensions: [idp(fields)],
      });
      expect((await withIntermediateCrl(crl)).problem).toBe("TSA_REVOCATION_INVALID");
    });

    it("accepts the scope only end-entity certificates for the TSA certificate", async () => {
      const crl = await issueTestCrl({
        issuer: pki.intermediate,
        ...times(),
        extensions: [idp({ onlyContainsUserCerts: true })],
      });
      expect(await withIntermediateCrl(crl)).toEqual({
        crls: [crl, expect.any(Uint8Array)],
        problem: null,
      });
    });

    it("an unknown critical CRL extension", async () => {
      const unknown = new pkijs.Extension({
        extnID: "2.999.7",
        critical: true,
        extnValue: new Uint8Array([0x05, 0x00]).buffer,
      });
      const crl = await issueTestCrl({
        issuer: pki.intermediate,
        ...times(),
        extensions: [unknown],
      });
      expect((await withIntermediateCrl(crl)).problem).toBe("TSA_REVOCATION_INVALID");
    });

    it("a CRL signed by a CA whose keyUsage lacks cRLSign", async () => {
      const at = (days: number) => new Date(Date.parse(START) + days * DAY_MS);
      const noCrlSign = await issueTestCertificate({
        commonName: "Posrednik bez cRLSign (izmišljen)",
        keys: await generateTestKeys(),
        issuer: pki.root,
        notBefore: at(-30),
        notAfter: at(30),
        ca: true,
        crlSign: false,
        crlUrl: FAKE_CRL_ROOT_URL,
      });
      const tsaCert = await issueTestCertificate({
        commonName: "TSA pod posrednikom bez cRLSign (izmišljen)",
        keys: await generateTestKeys(),
        issuer: noCrlSign,
        notBefore: at(-30),
        notAfter: at(30),
        ca: false,
        crlUrl: FAKE_CRL_INTERMEDIATE_URL,
      });
      const crl = await issueTestCrl({ issuer: noCrlSign, ...times() });
      const { fetch } = await network("valid", "valid");
      const serve: TsaFetch = async (url, init) =>
        url === FAKE_CRL_INTERMEDIATE_URL
          ? new Response(new Uint8Array(crl).buffer, { status: 200 })
          : fetch(url, init);
      const result = await collectRevocation(
        [tsaCert.der, noCrlSign.der, pki.root.der],
        new Date(START),
        OPTIONS,
        depsFor(serve),
      );
      expect(result.ok && result.value.problem).toBe("TSA_REVOCATION_INVALID");
    });
  });
});
