import { createFakeClock } from "@ductura/test-fakes/clock";
import {
  createFakeCrlServer,
  createFakeTsa,
  createTestPki,
  FAKE_CRL_INTERMEDIATE_URL,
  FAKE_CRL_ROOT_URL,
  fakeTsaNetwork,
  type FakeCrlMode,
  type FakeTsaMode,
  type TestPki,
} from "@ductura/test-fakes/tsa";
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
    const outcomes = await createDailyTimeStamper(CONFIG, trust, depsFor(recording))(DIGEST);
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

  it("a revoked TSA certificate is no stamp (TSA_REVOKED)", async () => {
    const { fetch } = await network("valid", "revoked");
    const outcomes = await createDailyTimeStamper(CONFIG, trust, depsFor(fetch))(DIGEST);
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
    const outcomes = await createDailyTimeStamper(CONFIG, trust, depsFor(fetch))(DIGEST);
    for (const outcome of outcomes) {
      const stamp = okOutcome(outcome);
      expect(stamp.revocationProblem).toBe(code);
      expect(stamp.tsr.byteLength).toBeGreaterThan(0);
    }
  });

  it("a failing TSA gives its code after every attempt and fetches no CRL", async () => {
    const { tsa, crl, fetch } = await network("wrong-nonce", "valid");
    const outcomes = await createDailyTimeStamper(CONFIG, trust, depsFor(fetch))(DIGEST);
    expect(outcomes).toEqual([
      { tsaId: "digicert", attempts: 2, ok: false, code: "TSA_NONCE_MISMATCH" },
      { tsaId: "sectigo", attempts: 2, ok: false, code: "TSA_NONCE_MISMATCH" },
    ]);
    expect(tsa.requests).toHaveLength(4);
    expect(crl.requests).toHaveLength(0);
  });

  it("a TSA without trust material is TSA_ANCHORS_INVALID and is never called", async () => {
    const { tsa, fetch } = await network("valid", "valid");
    const outcomes = await createDailyTimeStamper(
      CONFIG,
      { digicert: trust["digicert"]! },
      depsFor(fetch),
    )(DIGEST);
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
});
