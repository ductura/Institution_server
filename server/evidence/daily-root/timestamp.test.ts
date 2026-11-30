import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { decodeDailyCheckpoint } from "./checkpoint.ts";
import {
  createFakeSigner,
  createFakeStore,
  entries,
  INSTITUTION,
  ORIGIN,
} from "./daily-root.fixture.ts";
import {
  DAILY_ROOT_OBJECT_GROUP,
  dailyCheckpointObjectHash,
  dailyRootJob,
  type DailyCheckpointDeps,
} from "./job.ts";
import {
  checkpointNoteDigest,
  DAILY_TIMESTAMP_FORMAT,
  DAILY_TIMESTAMP_GAP_FORMAT,
  dailyTimeStampGapObjectHash,
  dailyTimeStampObjectHash,
  decodeDailyTimeStamp,
  encodeDailyTimeStamp,
  type DailyTimeStampAlarm,
  type DailyTimeStampOutcome,
  type DailyTimeStampRecord,
} from "./timestamp.ts";

// ISTR-2 step 3: the job stamps the stored note, stores each stamp exactly as
// the port gave it, records a gap with reason codes and raises the alarm
// without failing the day. The stamper here is a fake of the port; the real
// one (external/tsa createDailyTimeStamper) is tested with the fake TSA there.

const signal = new AbortController().signal;
const SLOT = new Date("2026-11-21T00:00:00.000Z");
const DAY = "2026-11-20";
const NEXT_SLOT = new Date("2026-11-22T00:00:00.000Z");

const bytes = (...values: number[]) => new Uint8Array(values);

function stamp(tsaId: string, seed: number, problem: string | null = null): DailyTimeStampOutcome {
  return {
    tsaId,
    attempts: 1,
    ok: true,
    tsr: bytes(0x30, seed, 0x00, 0xff),
    certificates: [bytes(0x30, seed + 1), bytes(0x30, seed + 2), bytes(0x30, seed + 3)],
    crls: [bytes(0x30, seed + 4), bytes(0x30, seed + 5)],
    revocationProblem: problem,
  };
}

const failed = (tsaId: string, code: string, attempts = 4): DailyTimeStampOutcome => ({
  tsaId,
  attempts,
  ok: false,
  code,
});

function setup(answer: (digest: Uint8Array, call: number) => unknown) {
  const store = createFakeStore();
  const digests: Uint8Array[] = [];
  const signals: AbortSignal[] = [];
  const alarms: DailyTimeStampAlarm[] = [];
  const deps: DailyCheckpointDeps = {
    institutionId: INSTITUTION,
    origin: ORIGIN,
    readEntries: async () => entries(3),
    signer: createFakeSigner(),
    store,
    timeStamps: {
      stamper: async (digest, given) => {
        signals.push(given);
        digests.push(new Uint8Array(digest));
        return answer(digest, digests.length) as readonly DailyTimeStampOutcome[];
      },
      alarm: (event) => void alarms.push(event),
    },
  };
  const object = (segmentHash: string) =>
    store.objects.get(`v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${segmentHash}.json`);
  const note = (day = DAY) =>
    decodeDailyCheckpoint(new TextEncoder().encode(object(dailyCheckpointObjectHash(day))!))!.note;
  const stored = (day: string, tsaId: string) => {
    const text = object(dailyTimeStampObjectHash(day, tsaId));
    return text === undefined ? undefined : decodeDailyTimeStamp(new TextEncoder().encode(text));
  };
  const gap = (day = DAY) => {
    const text = object(dailyTimeStampGapObjectHash(day));
    return text === undefined ? undefined : JSON.parse(text);
  };
  return { deps, store, digests, signals, alarms, note, stored, gap };
}

describe("daily time stamps (ISTR-2 step 3)", () => {
  it("stamps SHA-256 of the whole stored signed note and stores each stamp exactly as given", async () => {
    const t = setup(() => [stamp("digicert", 10), stamp("sectigo", 20)]);
    expect(await dailyRootJob(t.deps).execute(SLOT, signal)).toBe(3);

    const note = t.note();
    // The whole note: text, blank line and the signature line (O-6 (a)).
    expect(note.split("\n")).toHaveLength(6);
    expect(note).toContain("\n\n— ");
    const expected = createHash("sha256").update(Buffer.from(note, "utf8")).digest();
    expect(t.digests).toHaveLength(1);
    expect(Buffer.from(t.digests[0]!).equals(expected)).toBe(true);

    for (const [tsaId, seed] of [
      ["digicert", 10],
      ["sectigo", 20],
    ] as const) {
      const record = t.stored(DAY, tsaId)!;
      const given = stamp(tsaId, seed) as Extract<DailyTimeStampOutcome, { ok: true }>;
      expect(record.noteSha256).toBe(expected.toString("hex"));
      expect(Buffer.from(record.tsr, "base64").equals(Buffer.from(given.tsr))).toBe(true);
      expect(record.certificates.map((c) => Buffer.from(c, "base64").toString("hex"))).toEqual(
        given.certificates.map((c) => Buffer.from(c).toString("hex")),
      );
      expect(record.crls).toHaveLength(2);
      expect(record.revocationProblem).toBeNull();
    }
    expect(t.gap()).toBeUndefined();
    expect(t.alarms).toEqual([]);
  });

  it("both TSAs fail: an alarm and a recorded gap with the reason codes, and the job does not throw", async () => {
    const t = setup(() => [
      failed("digicert", "TSA_TIMEOUT"),
      failed("sectigo", "TSA_REJECTED", 2),
    ]);
    await expect(dailyRootJob(t.deps).execute(SLOT, signal)).resolves.toBe(3);
    expect(t.stored(DAY, "digicert")).toBeUndefined();
    expect(t.stored(DAY, "sectigo")).toBeUndefined();
    expect(t.gap()).toEqual({
      day: DAY,
      format: DAILY_TIMESTAMP_GAP_FORMAT,
      noteSha256: Buffer.from(checkpointNoteDigest(t.note())).toString("hex"),
      missing: [
        { tsaId: "digicert", attempts: 4, code: "TSA_TIMEOUT" },
        { tsaId: "sectigo", attempts: 2, code: "TSA_REJECTED" },
      ],
    });
    expect(t.alarms).toEqual([
      {
        day: DAY,
        kind: "no_time_stamp",
        tsaIds: ["digicert", "sectigo"],
        codes: ["TSA_TIMEOUT", "TSA_REJECTED"],
      },
    ]);
  });

  it("one TSA fails: its stamp is a recorded gap, the other is stored, the day is stamped", async () => {
    const t = setup(() => [stamp("digicert", 10), failed("sectigo", "TSA_CHAIN")]);
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.stored(DAY, "digicert")).toBeDefined();
    expect(t.gap().missing).toEqual([{ tsaId: "sectigo", attempts: 4, code: "TSA_CHAIN" }]);
    expect(t.alarms.map((a) => a.kind)).toEqual(["time_stamp_missing"]);
  });

  it("a stamp without all its CRLs is stored with the reason and raises its own alarm", async () => {
    const t = setup(() => [
      stamp("digicert", 10, "TSA_REVOCATION_UNAVAILABLE"),
      stamp("sectigo", 20),
    ]);
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.stored(DAY, "digicert")!.revocationProblem).toBe("TSA_REVOCATION_UNAVAILABLE");
    expect(t.gap()).toBeUndefined();
    expect(t.alarms).toEqual([
      {
        day: DAY,
        kind: "revocation_missing",
        tsaIds: ["digicert"],
        codes: ["TSA_REVOCATION_UNAVAILABLE"],
      },
    ]);
  });

  it("a day without new entries keeps the same signature and gets a new stamp (ADR §7 t. 9)", async () => {
    const t = setup((_, call) => [stamp("digicert", 10 * call), stamp("sectigo", 10 * call + 5)]);
    const job = dailyRootJob(t.deps);
    await job.execute(SLOT, signal);
    await job.execute(NEXT_SLOT, signal);
    const next = "2026-11-21";
    expect(t.note(next)).toBe(t.note(DAY));
    expect(Buffer.from(t.digests[0]!).equals(Buffer.from(t.digests[1]!))).toBe(true);
    expect(t.stored(next, "digicert")!.tsr).not.toBe(t.stored(DAY, "digicert")!.tsr);
    expect(t.stored(next, "digicert")!.day).toBe(next);
  });

  it("a second run of the slot keeps the first stamp of the day and does not fail", async () => {
    const t = setup((_, call) => [stamp("digicert", 10 * call), stamp("sectigo", 10 * call + 5)]);
    const job = dailyRootJob(t.deps);
    await job.execute(SLOT, signal);
    const first = t.stored(DAY, "digicert")!.tsr;
    await expect(job.execute(SLOT, signal)).resolves.toBe(3);
    expect(t.digests).toHaveLength(2);
    expect(t.stored(DAY, "digicert")!.tsr).toBe(first);
  });

  it.each([
    ["throws", (): unknown => Promise.reject(new Error("down")), "STAMPER_FAILED"],
    ["returns no list", (): unknown => null, "STAMPER_FAILED"],
    ["returns an empty list", (): unknown => [], "STAMPER_FAILED"],
  ] as const)(
    "a stamper that %s is a gap and an alarm, never a failed job",
    async (_, answer, code) => {
      const t = setup(answer);
      await expect(dailyRootJob(t.deps).execute(SLOT, signal)).resolves.toBe(3);
      expect(t.gap().missing).toEqual([{ tsaId: "unknown", attempts: 0, code }]);
      expect(t.alarms.map((a) => a.kind)).toEqual(["no_time_stamp"]);
    },
  );

  it("a malformed outcome is never stored as a stamp", async () => {
    const t = setup(() => [
      { ...stamp("digicert", 10), tsr: new Uint8Array() },
      { ...stamp("sectigo", 20), certificates: [bytes(1)] },
      { ...stamp("Bad Id", 30) },
      { ...failed("fina", "not a code!") },
    ]);
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.stored(DAY, "digicert")).toBeUndefined();
    expect(t.stored(DAY, "sectigo")).toBeUndefined();
    expect(t.gap().missing.map((m: { tsaId: string; code: string }) => [m.tsaId, m.code])).toEqual([
      ["digicert", "STAMPER_OUTCOME_INVALID"],
      ["sectigo", "STAMPER_OUTCOME_INVALID"],
      ["unknown", "STAMPER_OUTCOME_INVALID"],
      ["fina", "STAMPER_OUTCOME_INVALID"],
    ]);
  });

  it("an alarm sink that throws does not fail the day", async () => {
    const t = setup(() => [failed("digicert", "TSA_TIMEOUT")]);
    const timeStamps = {
      ...t.deps.timeStamps!,
      alarm: () => {
        throw new Error("sink down");
      },
    };
    await expect(dailyRootJob({ ...t.deps, timeStamps }).execute(SLOT, signal)).resolves.toBe(3);
    expect(t.gap()).toBeDefined();
  });

  it.each([
    ["unavailable", { status: "unavailable", reason: "down" }, "storage_unavailable"],
    ["invalid", { status: "invalid" }, "storage_invalid"],
  ] as const)(
    "a store that is %s for a stamp fails the job, so the slot runs again",
    async (_, answer, code) => {
      const t = setup(() => [stamp("digicert", 10)]);
      const put = t.store.putImmutable.bind(t.store);
      t.store.putImmutable = async (input) =>
        input.segmentHash === dailyTimeStampObjectHash(DAY, "digicert")
          ? (answer as never)
          : put(input);
      await expect(dailyRootJob(t.deps).execute(SLOT, signal)).rejects.toMatchObject({ code });
    },
  );

  it("without the port the job stores the checkpoint and calls no TSA", async () => {
    const t = setup(() => [stamp("digicert", 10)]);
    await dailyRootJob({ ...t.deps, timeStamps: null }).execute(SLOT, signal);
    expect(t.digests).toHaveLength(0);
    expect(t.store.objects.size).toBe(1);
  });

  it("passes the job's signal to the stamper", async () => {
    const t = setup(() => [stamp("digicert", 10)]);
    const controller = new AbortController();
    await dailyRootJob(t.deps).execute(SLOT, controller.signal);
    expect(t.signals).toEqual([controller.signal]);
  });

  it("an aborted slot keeps its valid stamps but records no gap and raises no alarm", async () => {
    const controller = new AbortController();
    const t = setup(() => {
      controller.abort(new Error("slot ended"));
      return [stamp("digicert", 10), failed("sectigo", "TSA_TIMEOUT")];
    });
    await expect(dailyRootJob(t.deps).execute(SLOT, controller.signal)).rejects.toThrow(
      "slot ended",
    );
    expect(t.stored(DAY, "digicert")).toBeDefined();
    expect(t.gap()).toBeUndefined();
    expect(t.alarms).toEqual([]);
  });

  it("the dry run stamps nothing", async () => {
    const t = setup(() => [stamp("digicert", 10)]);
    await dailyRootJob(t.deps).candidates(SLOT, signal);
    expect(t.digests).toHaveLength(0);
  });
});

describe("checkpointNoteDigest", () => {
  it("changes when any one byte of the note changes", () => {
    const note = "ductus.example/log\n3\nAAAA\n\n— ductus.example/log abc=\n";
    const bytesOfNote = Buffer.from(note, "utf8");
    const base = Buffer.from(checkpointNoteDigest(note)).toString("hex");
    for (let i = 0; i < bytesOfNote.byteLength; i++) {
      const changed = Buffer.from(bytesOfNote);
      changed[i] = (changed[i] ?? 0) ^ 0x01;
      const digest = createHash("sha256").update(changed).digest("hex");
      expect(digest).not.toBe(base);
    }
    expect(checkpointNoteDigest(note).byteLength).toBe(32);
  });
});

describe("decodeDailyTimeStamp", () => {
  const record: DailyTimeStampRecord = {
    day: DAY,
    format: DAILY_TIMESTAMP_FORMAT,
    noteSha256: "ab".repeat(32),
    tsaId: "digicert",
    tsr: "MAEC",
    certificates: ["MAE=", "MAI="],
    crls: [],
    revocationProblem: null,
  };

  it("reads back exactly the bytes it encodes", () => {
    expect(decodeDailyTimeStamp(encodeDailyTimeStamp(record))).toEqual(record);
  });

  it.each([
    ["not canonical", (s: string) => s.replace(":", ": ")],
    ["an extra key", (s: string) => s.replace("{", '{"x":1,')],
    ["bad base64", (s: string) => s.replace('"MAEC"', '"MA E"')],
    ["a bad day", (s: string) => s.replace(DAY, "2026-13-01")],
    ["a bad tsa id", (s: string) => s.replace('"digicert"', '"Digi Cert"')],
    ["one certificate", (s: string) => s.replace('"MAE=",', "")],
    ["another format", (s: string) => s.replace(DAILY_TIMESTAMP_FORMAT, "x")],
    ["a bad note digest", (s: string) => s.replace("ab".repeat(32), "AB".repeat(32))],
    [
      "a bad reason code",
      (s: string) => s.replace('"revocationProblem":null', '"revocationProblem":"a b"'),
    ],
  ])("refuses %s", (_, change) => {
    const text = change(new TextDecoder().decode(encodeDailyTimeStamp(record)));
    expect(decodeDailyTimeStamp(new TextEncoder().encode(text))).toBeNull();
  });

  it("refuses empty, oversized and non-UTF-8 bytes", () => {
    expect(decodeDailyTimeStamp(new Uint8Array())).toBeNull();
    expect(decodeDailyTimeStamp(new Uint8Array([0xff, 0xfe]))).toBeNull();
    expect(decodeDailyTimeStamp(new Uint8Array(4 * 1024 * 1024 + 1))).toBeNull();
  });
});
