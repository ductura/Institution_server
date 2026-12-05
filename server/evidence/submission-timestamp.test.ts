// EVID-ZIG-PREDAJE: the stamp of each submission receipt, or its gap record.
// Invented ids and bytes only; the port is a scripted stamper, the store the
// in-memory one (day-addressed objects, never overwritten).
import { describe, expect, it, vi } from "vitest";

import { InMemoryEvidencePayloadStore } from "../external/storage/index.ts";

import type { DailyTimeStampOutcome, DailyTimeStamper } from "./daily-root/index.ts";
import {
  createSubmissionTimeStamping,
  decodeSubmissionTimeStamp,
  decodeSubmissionTimeStampGap,
  REVOCATION_TOO_LARGE,
  STAMP_TOO_LARGE,
  stampSubmissionReceipt,
  SUBMISSION_TIMESTAMP_GROUP,
  submissionTimeStampGapObjectHash,
  submissionTimeStampObjectHash,
  type SubmissionTimeStampAlarm,
  type SubmissionTimeStamps,
} from "./submission-timestamp.ts";

const INSTITUTION = "00000000-0000-4000-8000-0000000000a1";
const SUBMISSION = "00000000-0000-4000-8000-0000000000b2";
const DIGEST = "ab".repeat(32);
const TSAS = ["digicert", "sectigo"] as const;
const SIGNAL = new AbortController().signal;

const bytes = (n: number) => new Uint8Array([n, n + 1, n + 2]);
const ok = (tsaId: string, n = 1): DailyTimeStampOutcome => ({
  tsaId,
  attempts: 1,
  ok: true,
  tsr: bytes(n),
  certificates: [bytes(n + 10), bytes(n + 20)],
  crls: [bytes(n + 30)],
  revocationProblem: null,
});
const failed = (tsaId: string, code = "TSA_TIMEOUT"): DailyTimeStampOutcome => ({
  tsaId,
  attempts: 3,
  ok: false,
  code,
});

function setup(stamper: SubmissionTimeStamps["stamper"]) {
  const store = new InMemoryEvidencePayloadStore();
  const alarms: SubmissionTimeStampAlarm[] = [];
  const timeStamps: SubmissionTimeStamps = {
    stamper,
    tsaIds: TSAS,
    alarm: (event) => alarms.push(event),
  };
  const stamp = (over: Partial<Parameters<typeof stampSubmissionReceipt>[0]> = {}) =>
    stampSubmissionReceipt({
      institutionId: INSTITUTION,
      submissionId: SUBMISSION,
      receiptSha256: DIGEST,
      store,
      timeStamps,
      signal: SIGNAL,
      ...over,
    });
  const read = async (key: string) => {
    const r = await store.readDayAddressed({
      institutionId: INSTITUTION,
      group: SUBMISSION_TIMESTAMP_GROUP,
      dayKey: key,
    });
    return r.status === "found" ? r.bytes : null;
  };
  const stampOf = async (tsaId: string) => {
    const b = await read(submissionTimeStampObjectHash(SUBMISSION, tsaId));
    return b === null ? null : decodeSubmissionTimeStamp(b);
  };
  const gapOf = async (run: number) => {
    const b = await read(submissionTimeStampGapObjectHash(SUBMISSION, run));
    return b === null ? null : decodeSubmissionTimeStampGap(b);
  };
  return { store, alarms, stamp, stampOf, gapOf };
}

describe("stampSubmissionReceipt", () => {
  it("sends only the receipt digest and stores each stamp exactly, with no gap", async () => {
    const stamper = vi.fn<DailyTimeStamper>(async () => [ok("digicert", 1), ok("sectigo", 5)]);
    const { stamp, stampOf, gapOf, alarms } = setup(stamper);
    expect(await stamp()).toEqual({
      status: "recorded",
      stamped: ["digicert", "sectigo"],
      missing: [],
    });
    expect(stamper).toHaveBeenCalledTimes(1);
    expect(Buffer.from(stamper.mock.calls[0]![0]).toString("hex")).toBe(DIGEST);
    expect(await stampOf("digicert")).toEqual({
      format: "ductura.evidence-submission-timestamp.v1",
      submissionId: SUBMISSION,
      receiptSha256: DIGEST,
      tsaId: "digicert",
      tsr: Buffer.from(bytes(1)).toString("base64"),
      certificates: [bytes(11), bytes(21)].map((b) => Buffer.from(b).toString("base64")),
      crls: [Buffer.from(bytes(31)).toString("base64")],
      revocationProblem: null,
    });
    expect((await stampOf("sectigo"))?.tsr).toBe(Buffer.from(bytes(5)).toString("base64"));
    expect(await gapOf(0)).toBeNull();
    expect(alarms).toEqual([]);
  });

  it("a TSA without a stamp is a gap record and an alarm, never a throw", async () => {
    const { stamp, stampOf, gapOf, alarms } = setup(async () => [
      ok("digicert"),
      failed("sectigo"),
    ]);
    expect(await stamp()).toEqual({
      status: "recorded",
      stamped: ["digicert"],
      missing: ["sectigo"],
    });
    expect(await stampOf("sectigo")).toBeNull();
    expect(await gapOf(0)).toEqual({
      format: "ductura.evidence-submission-timestamp-gap.v1",
      submissionId: SUBMISSION,
      receiptSha256: DIGEST,
      run: 0,
      missing: [{ tsaId: "sectigo", attempts: 3, code: "TSA_TIMEOUT" }],
    });
    expect(alarms).toEqual([
      { kind: "time_stamp_missing", tsaIds: ["sectigo"], codes: ["TSA_TIMEOUT"] },
    ]);
  });

  it("a later run stamps only what is missing and closes the gap", async () => {
    const outcomes: DailyTimeStampOutcome[][] = [
      [ok("digicert", 1), failed("sectigo")],
      // The port answers for both; the stored digicert stamp stays the first one.
      [ok("digicert", 99), ok("sectigo", 7)],
    ];
    const { stamp, stampOf, gapOf } = setup(async () => outcomes.shift() ?? []);
    await stamp();
    expect(await stamp()).toEqual({
      status: "recorded",
      stamped: ["digicert", "sectigo"],
      missing: [],
    });
    expect((await stampOf("digicert"))?.tsr).toBe(Buffer.from(bytes(1)).toString("base64"));
    expect((await stampOf("sectigo"))?.tsr).toBe(Buffer.from(bytes(7)).toString("base64"));
    expect((await gapOf(1))?.missing).toEqual([]);
  });

  it("a retry asks the stamper for the missing TSAs only", async () => {
    const stamper = vi.fn<DailyTimeStamper>(async (_digest, _signal, ids) =>
      (ids ?? TSAS).map((id) => (id === "digicert" ? ok(id) : failed(id))),
    );
    const { stamp } = setup(stamper);
    await stamp();
    stamper.mockImplementation(async (_digest, _signal, ids) => (ids ?? TSAS).map((id) => ok(id)));
    expect(await stamp()).toEqual({
      status: "recorded",
      stamped: ["digicert", "sectigo"],
      missing: [],
    });
    expect(stamper.mock.calls.map((call) => call[2])).toEqual([
      ["digicert", "sectigo"],
      ["sectigo"],
    ]);
  });

  it("a stamp whose CRLs the store would refuse is kept without them, and named", async () => {
    // Two CRLs of 1 MiB each: under base64 the record is over the store's 2 MiB.
    const big = new Uint8Array(1024 * 1024).fill(7);
    const { stamp, stampOf, alarms } = setup(async () => [
      { ...(ok("digicert") as Extract<DailyTimeStampOutcome, { ok: true }>), crls: [big, big] },
      ok("sectigo"),
    ]);
    expect(await stamp()).toEqual({
      status: "recorded",
      stamped: ["digicert", "sectigo"],
      missing: [],
    });
    const kept = await stampOf("digicert");
    expect(kept?.crls).toEqual([]);
    expect(kept?.revocationProblem).toBe(REVOCATION_TOO_LARGE);
    expect(kept?.tsr).toBe(Buffer.from(bytes(1)).toString("base64"));
    expect(alarms).toEqual([
      { kind: "revocation_missing", tsaIds: ["digicert"], codes: [REVOCATION_TOO_LARGE] },
    ]);
  });

  it("a stamp that does not fit the store even without CRLs is a gap, not a record", async () => {
    const huge = new Uint8Array(2 * 1024 * 1024).fill(7);
    const { stamp, stampOf, gapOf } = setup(async () => [
      { ...(ok("digicert") as Extract<DailyTimeStampOutcome, { ok: true }>), tsr: huge },
      ok("sectigo"),
    ]);
    expect(await stamp()).toEqual({
      status: "recorded",
      stamped: ["sectigo"],
      missing: ["digicert"],
    });
    expect(await stampOf("digicert")).toBeNull();
    expect((await gapOf(0))?.missing).toEqual([
      { tsaId: "digicert", attempts: 1, code: STAMP_TOO_LARGE },
    ]);
  });

  it("calls no TSA once every one has a stored stamp, and writes nothing more", async () => {
    const stamper = vi.fn<DailyTimeStamper>(async () => [ok("digicert"), ok("sectigo")]);
    const { stamp, gapOf } = setup(stamper);
    await stamp();
    await stamp();
    expect(stamper).toHaveBeenCalledTimes(1);
    expect(await gapOf(0)).toBeNull();
  });

  it("stamping off: every TSA is missing with the reason, and no TSA is called", async () => {
    const { stamp, gapOf, alarms } = setup({ off: "TSA_DISABLED" });
    expect(await stamp()).toEqual({
      status: "recorded",
      stamped: [],
      missing: ["digicert", "sectigo"],
    });
    expect((await gapOf(0))?.missing).toEqual([
      { tsaId: "digicert", attempts: 0, code: "TSA_DISABLED" },
      { tsaId: "sectigo", attempts: 0, code: "TSA_DISABLED" },
    ]);
    expect(alarms.map((a) => a.kind)).toEqual(["no_time_stamp"]);
  });

  it("a stamper that throws or answers nonsense is a gap, not a stored stamp", async () => {
    const thrown = setup(async () => {
      throw new Error("boom");
    });
    expect((await thrown.stamp()).status).toBe("recorded");
    expect((await thrown.gapOf(0))?.missing.map((m) => m.code)).toEqual([
      "STAMPER_FAILED",
      "STAMPER_FAILED",
    ]);

    const odd = setup(
      async () =>
        [
          { ...ok("digicert"), tsr: new Uint8Array() },
          ok("other-tsa"),
          ok("sectigo"),
        ] as DailyTimeStampOutcome[],
    );
    expect(await odd.stamp()).toEqual({
      status: "recorded",
      stamped: ["sectigo"],
      missing: ["digicert", "other-tsa"],
    });
    expect(await odd.stampOf("digicert")).toBeNull();
    expect((await odd.gapOf(0))?.missing.map((m) => m.code)).toEqual([
      "STAMPER_OUTCOME_INVALID",
      "STAMPER_OUTCOME_INVALID",
    ]);
  });

  it("keeps one gap record while the same TSAs stay missing", async () => {
    const { stamp, gapOf } = setup(async () => [ok("digicert"), failed("sectigo")]);
    await stamp();
    await stamp();
    expect(await gapOf(0)).not.toBeNull();
    expect(await gapOf(1)).toBeNull();
  });

  it("a store that is unavailable is not_recorded with an alarm, and never throws", async () => {
    const { store, stamp, alarms } = setup(async () => [ok("digicert"), ok("sectigo")]);
    vi.spyOn(store, "readDayAddressed").mockResolvedValue({
      status: "unavailable",
      reason: "storage_request_failed",
    });
    expect(await stamp()).toEqual({ status: "not_recorded", code: "storage_unavailable" });
    expect(alarms).toEqual([{ kind: "not_recorded", tsaIds: [], codes: ["storage_unavailable"] }]);
  });

  it("foreign bytes under a stamp key are storage_invalid, not a stamp", async () => {
    const { store, stamp } = setup(async () => [ok("digicert"), ok("sectigo")]);
    await store.putDayAddressed({
      institutionId: INSTITUTION,
      group: SUBMISSION_TIMESTAMP_GROUP,
      dayKey: submissionTimeStampObjectHash(SUBMISSION, "digicert"),
      canonicalPayload: '{"format":"other"}',
    });
    expect(await stamp()).toEqual({ status: "not_recorded", code: "storage_invalid" });
  });

  it("a stamp stored for another receipt digest is storage_invalid", async () => {
    const { stamp } = setup(async () => [ok("digicert"), ok("sectigo")]);
    await stamp();
    expect(await stamp({ receiptSha256: "cd".repeat(32) })).toEqual({
      status: "not_recorded",
      code: "storage_invalid",
    });
  });

  it.each([
    ["an upper-case digest", { receiptSha256: "AB".repeat(32) }],
    ["a short digest", { receiptSha256: "ab" }],
    ["a submission that is not a UUID", { submissionId: "../x" }],
  ])("refuses %s before any TSA or store", async (_name, over) => {
    const stamper = vi.fn<DailyTimeStamper>(async () => []);
    const { store, stamp } = setup(stamper);
    const read = vi.spyOn(store, "readDayAddressed");
    expect(await stamp(over)).toEqual({ status: "not_recorded", code: "input_invalid" });
    expect(stamper).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("decoding stored records", () => {
  it("reads back only the exact JCS bytes", async () => {
    const { stamp, store } = setup(async () => [ok("digicert"), failed("sectigo")]);
    await stamp();
    const key = submissionTimeStampObjectHash(SUBMISSION, "digicert");
    const found = await store.readDayAddressed({
      institutionId: INSTITUTION,
      group: SUBMISSION_TIMESTAMP_GROUP,
      dayKey: key,
    });
    if (found.status !== "found") throw new Error("expected the stored stamp");
    const text = Buffer.from(found.bytes).toString("utf8");
    expect(decodeSubmissionTimeStamp(found.bytes)).not.toBeNull();
    // The same record with whitespace, or keys out of JCS order, is not a stored record.
    expect(decodeSubmissionTimeStamp(Buffer.from(` ${text}`))).toBeNull();
    const reordered = JSON.stringify(
      Object.fromEntries(Object.entries(JSON.parse(text)).reverse()),
    );
    expect(decodeSubmissionTimeStamp(Buffer.from(reordered))).toBeNull();
    expect(decodeSubmissionTimeStampGap(found.bytes)).toBeNull();
  });
});

describe("createSubmissionTimeStamping", () => {
  it("runs in the background, once per submission at a time, and never throws", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const stamper = vi.fn<DailyTimeStamper>(async () => {
      await gate;
      return [ok("digicert"), ok("sectigo")];
    });
    const { store } = setup(stamper);
    const stamping = createSubmissionTimeStamping({
      store,
      timeStamps: { stamper, tsaIds: TSAS, alarm: () => {} },
    });
    const request = { institutionId: INSTITUTION, submissionId: SUBMISSION, receiptSha256: DIGEST };
    expect(stamping.schedule(request)).toBeUndefined();
    stamping.schedule(request);
    release();
    await stamping.settled();
    expect(stamper).toHaveBeenCalledTimes(1);
    // A malformed request ends as not_recorded inside the run, never as a throw here.
    expect(() => stamping.schedule({ ...request, submissionId: "x" })).not.toThrow();
    await stamping.settled();
  });
});

describe("concurrent runs of one submission (two processes)", () => {
  it("a stamp another run stored meanwhile is not missing: the gap closes", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = setup(async () => {
      await gate;
      return [ok("digicert"), failed("sectigo")];
    });
    // The second process shares the store and stamps only sectigo, while the first waits.
    const second = stampSubmissionReceipt({
      institutionId: INSTITUTION,
      submissionId: SUBMISSION,
      receiptSha256: DIGEST,
      store: first.store,
      timeStamps: {
        stamper: async () => [failed("digicert"), ok("sectigo", 5)],
        tsaIds: TSAS,
        alarm: () => {},
      },
      signal: SIGNAL,
    });
    const running = first.stamp();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await second).toMatchObject({ stamped: ["sectigo"], missing: ["digicert"] });
    release();
    expect(await running).toEqual({
      status: "recorded",
      stamped: ["digicert", "sectigo"],
      missing: [],
    });
    expect((await first.gapOf(0))?.missing.map((m) => m.tsaId)).toEqual(["digicert"]);
    expect((await first.gapOf(1))?.missing).toEqual([]);
    expect(await first.gapOf(2)).toBeNull();
    expect(first.alarms).toEqual([]);
  });

  it("a gap written from a stale read is followed by one that matches the stored stamps", async () => {
    const { store, stamp, gapOf } = setup(async () => [ok("digicert"), failed("sectigo")]);
    const put = store.putDayAddressed.bind(store);
    let other: Promise<unknown> | null = null;
    // Right before the first gap record lands, the other process stores sectigo's
    // stamp and finishes, seeing no gap yet and nothing missing.
    vi.spyOn(store, "putDayAddressed").mockImplementation(async (input) => {
      if (other === null && input.dayKey === submissionTimeStampGapObjectHash(SUBMISSION, 0)) {
        other = stampSubmissionReceipt({
          institutionId: INSTITUTION,
          submissionId: SUBMISSION,
          receiptSha256: DIGEST,
          store: { putDayAddressed: put, readDayAddressed: store.readDayAddressed.bind(store) },
          timeStamps: {
            stamper: async () => [ok("digicert"), ok("sectigo", 5)],
            tsaIds: TSAS,
            alarm: () => {},
          },
          signal: SIGNAL,
        });
        await other;
      }
      return put(input);
    });
    expect(await stamp()).toMatchObject({ stamped: ["digicert", "sectigo"], missing: [] });
    expect((await gapOf(0))?.missing.map((m) => m.tsaId)).toEqual(["sectigo"]);
    expect((await gapOf(1))?.missing).toEqual([]);
  });
});

describe("the run's budget and the shutdown drain", () => {
  it("the budget starts at the call to the TSAs, not before the storage reads", async () => {
    const seen: boolean[] = [];
    const stamper = vi.fn<DailyTimeStamper>(async (_digest, signal) => {
      seen.push(signal.aborted);
      return [ok("digicert"), ok("sectigo")];
    });
    const { store } = setup(stamper);
    const readDayAddressed = store.readDayAddressed.bind(store);
    vi.spyOn(store, "readDayAddressed").mockImplementation(async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return readDayAddressed(input);
    });
    const stamping = createSubmissionTimeStamping({
      store,
      timeStamps: { stamper, tsaIds: TSAS, alarm: () => {} },
      budgetMs: 20,
    });
    stamping.schedule({
      institutionId: INSTITUTION,
      submissionId: SUBMISSION,
      receiptSha256: DIGEST,
    });
    await stamping.settled();
    expect(seen).toEqual([false]);
  });

  it("drain ends the TSA requests of a running stamp and waits for its gap record", async () => {
    const stamper = vi.fn<DailyTimeStamper>(
      (_digest, signal) =>
        new Promise((resolve) =>
          signal.addEventListener(
            "abort",
            () => resolve([failed("digicert", "TSA_TIMEOUT"), failed("sectigo", "TSA_TIMEOUT")]),
            { once: true },
          ),
        ),
    );
    const { store, gapOf } = setup(stamper);
    const stamping = createSubmissionTimeStamping({
      store,
      timeStamps: { stamper, tsaIds: TSAS, alarm: () => {} },
    });
    stamping.schedule({
      institutionId: INSTITUTION,
      submissionId: SUBMISSION,
      receiptSha256: DIGEST,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stamper).toHaveBeenCalledTimes(1);
    await stamping.drain();
    expect((await gapOf(0))?.missing.map((m) => m.code)).toEqual(["TSA_TIMEOUT", "TSA_TIMEOUT"]);
  });
});
