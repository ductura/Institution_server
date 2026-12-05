// EVID-ZIG-PREDAJE: the receipt stamping as composed, over the real TSA
// client (createDailyTimeStamper) against the fake TSA and the fake CRL
// server, and the process composition from the environment. Nothing reaches a
// network: every fetch is a fake. Ids and digests are invented.
import { createFakeClock } from "@ductura/test-fakes/clock";
import {
  createFakeCrlServer,
  createFakeTsa,
  createTestPki,
  fakeTsaNetwork,
  type TestPki,
} from "@ductura/test-fakes/tsa";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  createSubmissionTimeStamping,
  decodeSubmissionTimeStamp,
  decodeSubmissionTimeStampGap,
  SUBMISSION_TIMESTAMP_BUDGET_MS,
  SUBMISSION_TIMESTAMP_GROUP,
  submissionTimeStampGapObjectHash,
  submissionTimeStampObjectHash,
} from "../evidence/index.ts";
import { InMemoryEvidencePayloadStore } from "../external/storage/index.ts";
import {
  createDailyTimeStamper,
  parseCertificates,
  PILOT_TSA_CONFIG,
  stampWorstCaseMs,
  SUBMISSION_TSA_CONFIG,
  type TsaConfig,
  type TsaFetch,
  type TrustMaterial,
} from "../external/tsa/index.ts";

import { STORAGE_NOT_CONFIGURED } from "./evidence-deps.ts";
import {
  SUBMISSION_TSA_FLAG,
  submissionTimeStampingFor,
  submissionTimeStampingShutdownHooks,
} from "./submission.ts";

const START = "2026-12-04T10:00:00.000Z";
const INSTITUTION = "00000000-0000-4000-8000-0000000000a1";
const SUBMISSION = "00000000-0000-4000-8000-0000000000b2";
const RECEIPT_SHA256 = "5a".repeat(32);
const REQUEST = {
  institutionId: INSTITUTION,
  submissionId: SUBMISSION,
  receiptSha256: RECEIPT_SHA256,
};
const CONFIG: TsaConfig = {
  format: "ductura-tsa-v1",
  tsas: [
    { id: "digicert", url: "https://prvi.ductura.invalid/", timeoutMs: 1000 },
    { id: "sectigo", url: "https://drugi.ductura.invalid/", timeoutMs: 1000 },
  ],
  maxAttempts: 2,
  initialBackoffMs: 1,
  clockSkewMs: 60_000,
};

let pki: TestPki;
let trust: Record<string, TrustMaterial>;

beforeAll(async () => {
  pki = await createTestPki(new Date(START));
  const anchors = parseCertificates([pki.root.der]) ?? [];
  trust = { digicert: { anchors }, sectigo: { anchors } };
});

async function read(store: InMemoryEvidencePayloadStore, dayKey: string) {
  const r = await store.readDayAddressed({
    institutionId: INSTITUTION,
    group: SUBMISSION_TIMESTAMP_GROUP,
    dayKey,
  });
  return r.status === "found" ? r.bytes : null;
}

async function composed(mode: "valid" | "wrong-imprint") {
  const clock = createFakeClock(START);
  const tsa = await createFakeTsa({ mode, pki, clock });
  const crl = await createFakeCrlServer({ mode: "valid", pki, clock });
  const store = new InMemoryEvidencePayloadStore();
  const alarms: string[] = [];
  const stamping = createSubmissionTimeStamping({
    store,
    timeStamps: {
      stamper: createDailyTimeStamper(CONFIG, trust, {
        fetch: fakeTsaNetwork(tsa, crl) as TsaFetch,
        now: () => clock.now(),
        sleep: async () => {},
      }),
      tsaIds: ["digicert", "sectigo"],
      alarm: (event) => alarms.push(event.kind, ...event.codes),
    },
  });
  return { tsa, store, alarms, stamping };
}

describe("a submission receipt stamped by the TSA client", () => {
  it("sends the receipt digest and stores each verified stamp exactly as received", async () => {
    const { tsa, store, alarms, stamping } = await composed("valid");
    stamping.schedule(REQUEST);
    await stamping.settled();
    expect(tsa.requests.length).toBeGreaterThanOrEqual(2);
    for (const request of tsa.requests) {
      expect(request.valid).toBe(true);
      // The 32-byte imprint inside the DER request is the receipt digest.
      expect(Buffer.from(request.der).toString("hex")).toContain(`0420${RECEIPT_SHA256}`);
    }
    for (const tsaId of ["digicert", "sectigo"]) {
      const bytes = await read(store, submissionTimeStampObjectHash(SUBMISSION, tsaId));
      const record = bytes === null ? null : decodeSubmissionTimeStamp(bytes);
      expect(record?.receiptSha256).toBe(RECEIPT_SHA256);
      expect(record?.certificates).toHaveLength(3);
      expect(record?.revocationProblem).toBeNull();
    }
    expect(await read(store, submissionTimeStampGapObjectHash(SUBMISSION, 0))).toBeNull();
    expect(alarms).toEqual([]);
  });

  it("a stamp over another digest is never stored: the gap records it", async () => {
    const { store, alarms, stamping } = await composed("wrong-imprint");
    stamping.schedule(REQUEST);
    await stamping.settled();
    expect(await read(store, submissionTimeStampObjectHash(SUBMISSION, "digicert"))).toBeNull();
    const gap = await read(store, submissionTimeStampGapObjectHash(SUBMISSION, 0));
    const decoded = gap === null ? null : decodeSubmissionTimeStampGap(gap);
    expect(decoded?.missing.map((m) => m.tsaId)).toEqual(["digicert", "sectigo"]);
    expect(alarms[0]).toBe("no_time_stamp");
  });
});

describe("submissionTimeStampingFor", () => {
  it("is undefined without institution storage", () => {
    expect(submissionTimeStampingFor({}, STORAGE_NOT_CONFIGURED, vi.fn())).toBeUndefined();
  });

  it("is off by default: no TSA is called and the gap says TSA_DISABLED", async () => {
    const fetch = vi.fn<TsaFetch>();
    const store = new InMemoryEvidencePayloadStore();
    const stamping = submissionTimeStampingFor({ NODE_ENV: "test" }, store, fetch);
    stamping?.schedule(REQUEST);
    await stamping?.settled();
    expect(fetch).not.toHaveBeenCalled();
    const gap = await read(store, submissionTimeStampGapObjectHash(SUBMISSION, 0));
    expect(gap === null ? null : decodeSubmissionTimeStampGap(gap)?.missing).toEqual([
      { tsaId: "digicert", attempts: 0, code: "TSA_DISABLED" },
      { tsaId: "sectigo", attempts: 0, code: "TSA_DISABLED" },
    ]);
  });

  it("an inherited or other value of the flag keeps it off", async () => {
    const fetch = vi.fn<TsaFetch>();
    for (const env of [
      Object.create({ [SUBMISSION_TSA_FLAG]: "1" }),
      { [SUBMISSION_TSA_FLAG]: "true" },
    ]) {
      const stamping = submissionTimeStampingFor(env, new InMemoryEvidencePayloadStore(), fetch);
      stamping?.schedule(REQUEST);
      await stamping?.settled();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("with the flag calls each configured TSA with the digest only, and a refusal is a gap", async () => {
    const fetch = vi.fn<TsaFetch>(async () => new Response(null, { status: 503 }));
    const store = new InMemoryEvidencePayloadStore();
    const stamping = submissionTimeStampingFor({ [SUBMISSION_TSA_FLAG]: "1" }, store, fetch);
    vi.useFakeTimers();
    try {
      stamping?.schedule(REQUEST);
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
    await stamping?.settled();
    const urls = new Set(fetch.mock.calls.map(([url]) => url));
    expect(urls).toEqual(
      new Set(["http://timestamp.digicert.com", "http://timestamp.sectigo.com/rfc3161"]),
    );
    for (const [, init] of fetch.mock.calls) {
      expect(new Headers(init.headers).get("content-type")).toBe("application/timestamp-query");
      // A DER TimeStampReq with a 32-byte imprint and a nonce: no id, text or name.
      expect(Buffer.from(init.body as Uint8Array).toString("hex")).toContain(RECEIPT_SHA256);
    }
    const gap = await read(store, submissionTimeStampGapObjectHash(SUBMISSION, 0));
    expect(
      gap === null ? null : decodeSubmissionTimeStampGap(gap)?.missing.map((m) => m.tsaId),
    ).toEqual(["digicert", "sectigo"]);
    // Every attempt of SUBMISSION_TSA_CONFIG ran within the budget, none cut by it.
    expect(fetch).toHaveBeenCalledTimes(2 * SUBMISSION_TSA_CONFIG.maxAttempts);
    expect(
      gap === null ? null : decodeSubmissionTimeStampGap(gap)?.missing.map((m) => m.attempts),
    ).toEqual([SUBMISSION_TSA_CONFIG.maxAttempts, SUBMISSION_TSA_CONFIG.maxAttempts]);
  });
});

describe("the retry policy of a submission's stamp", () => {
  it("keeps every attempt and wait within half of the run's budget, the rest for CRLs", () => {
    expect(SUBMISSION_TSA_CONFIG.tsas.map((t) => t.id)).toEqual(
      PILOT_TSA_CONFIG.tsas.map((t) => t.id),
    );
    expect(SUBMISSION_TSA_CONFIG.maxAttempts).toBeGreaterThan(1);
    expect(stampWorstCaseMs(SUBMISSION_TSA_CONFIG)).toBeLessThanOrEqual(
      SUBMISSION_TIMESTAMP_BUDGET_MS / 2,
    );
    // The daily job's policy would end every retry at the budget: not used here.
    expect(stampWorstCaseMs(PILOT_TSA_CONFIG)).toBeGreaterThan(SUBMISSION_TIMESTAMP_BUDGET_MS);
  });
});

describe("submissionTimeStampingShutdownHooks", () => {
  it("is empty without a time stamping", () => {
    expect(submissionTimeStampingShutdownHooks(undefined)).toEqual([]);
  });

  it("on shutdown ends a stamp waiting for a TSA and writes its gap record", async () => {
    // A TSA that never answers on its own: only the drain's abort ends the request.
    const fetch = vi.fn<TsaFetch>(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          if (init.signal?.aborted === true) reject(new Error("aborted"));
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        }),
    );
    const store = new InMemoryEvidencePayloadStore();
    const stamping = submissionTimeStampingFor({ [SUBMISSION_TSA_FLAG]: "1" }, store, fetch);
    const hooks = submissionTimeStampingShutdownHooks(stamping);
    expect(hooks.map((h) => h.name)).toEqual(["submission_timestamps"]);
    stamping?.schedule(REQUEST);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await hooks[0]?.run();
    const gap = await read(store, submissionTimeStampGapObjectHash(SUBMISSION, 0));
    expect(
      gap === null ? null : decodeSubmissionTimeStampGap(gap)?.missing.map((m) => m.tsaId),
    ).toEqual(["digicert", "sectigo"]);
  });
});
