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
  decodeDailyTimeStampGap,
  encodeDailyTimeStamp,
  encodeDailyTimeStampGap,
  MAX_DAILY_TIMESTAMP_GAP_RUNS,
  type DailyTimeStampAlarm,
  type DailyTimeStampDeps,
  type DailyTimeStampGap,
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

type StampingDeps = Extract<DailyCheckpointDeps, { timeStamps: DailyTimeStampDeps }>;

function setup(
  answer: (digest: Uint8Array, call: number) => unknown,
  tsaIds: readonly string[] = ["digicert", "sectigo"],
) {
  const store = createFakeStore();
  const digests: Uint8Array[] = [];
  const signals: AbortSignal[] = [];
  const alarms: DailyTimeStampAlarm[] = [];
  const deps: StampingDeps = {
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
      tsaIds,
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
  const gap = (day = DAY, run = 0) => {
    const text = object(dailyTimeStampGapObjectHash(day, run));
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
      run: 0,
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

  it("a second run of a fully stamped slot keeps the stamps and calls no TSA", async () => {
    const t = setup((_, call) => [stamp("digicert", 10 * call), stamp("sectigo", 10 * call + 5)]);
    const job = dailyRootJob(t.deps);
    await job.execute(SLOT, signal);
    const first = t.stored(DAY, "digicert")!.tsr;
    await expect(job.execute(SLOT, signal)).resolves.toBe(3);
    expect(t.digests).toHaveLength(1);
    expect(t.stored(DAY, "digicert")!.tsr).toBe(first);
    expect(t.gap()).toBeUndefined();
    expect(t.alarms).toEqual([]);
  });

  it("a later run that stamps the missing TSA closes the gap with a new record", async () => {
    const t = setup((_, call) =>
      call === 1
        ? [stamp("digicert", 10), failed("sectigo", "TSA_TIMEOUT")]
        : [stamp("digicert", 30), stamp("sectigo", 40)],
    );
    const job = dailyRootJob(t.deps);
    await job.execute(SLOT, signal);
    const first = t.stored(DAY, "digicert")!.tsr;
    expect(t.gap(DAY, 0).missing).toEqual([{ tsaId: "sectigo", attempts: 4, code: "TSA_TIMEOUT" }]);
    expect(t.alarms.map((a) => a.kind)).toEqual(["time_stamp_missing"]);

    await job.execute(SLOT, signal);
    expect(t.digests).toHaveLength(2);
    // The earlier stamp stands; the new one of digicert is not stored over it.
    expect(t.stored(DAY, "digicert")!.tsr).toBe(first);
    expect(t.stored(DAY, "sectigo")).toBeDefined();
    expect(t.gap(DAY, 1)).toMatchObject({ run: 1, missing: [] });
    expect(t.gap(DAY, 2)).toBeUndefined();
    expect(t.alarms.map((a) => a.kind)).toEqual(["time_stamp_missing"]);
  });

  it("a stamp an earlier run stored counts when its TSA fails later; the same gap is not written again", async () => {
    const t = setup((_, call) =>
      call === 1
        ? [stamp("digicert", 10), failed("sectigo", "TSA_TIMEOUT")]
        : [failed("digicert", "TSA_TIMEOUT"), failed("sectigo", "TSA_REJECTED")],
    );
    const job = dailyRootJob(t.deps);
    await job.execute(SLOT, signal);
    await job.execute(SLOT, signal);
    expect(t.stored(DAY, "digicert")).toBeDefined();
    expect(t.gap(DAY, 1)).toBeUndefined();
    expect(t.alarms).toEqual([
      { day: DAY, kind: "time_stamp_missing", tsaIds: ["sectigo"], codes: ["TSA_TIMEOUT"] },
      { day: DAY, kind: "time_stamp_missing", tsaIds: ["sectigo"], codes: ["TSA_REJECTED"] },
    ]);
  });

  it("a stamp another run stored first under the key is the day's stamp", async () => {
    const t = setup(() => {
      // Another run of the slot stores its digicert stamp while this one waits.
      const other: DailyTimeStampRecord = {
        day: DAY,
        format: DAILY_TIMESTAMP_FORMAT,
        noteSha256: Buffer.from(checkpointNoteDigest(t.note())).toString("hex"),
        tsaId: "digicert",
        tsr: "MAEC",
        certificates: ["MAE=", "MAI="],
        crls: [],
        revocationProblem: null,
      };
      t.store.objects.set(
        `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyTimeStampObjectHash(DAY, "digicert")}.json`,
        new TextDecoder().decode(encodeDailyTimeStamp(other)),
      );
      return [stamp("digicert", 10), stamp("sectigo", 20)];
    });
    await expect(dailyRootJob(t.deps).execute(SLOT, signal)).resolves.toBe(3);
    expect(t.stored(DAY, "digicert")!.tsr).toBe("MAEC");
    expect(t.gap()).toBeUndefined();
    expect(t.alarms).toEqual([]);
  });

  it.each([
    ["not a stamp", () => "{}"],
    [
      "a stamp of another note",
      () =>
        new TextDecoder().decode(
          encodeDailyTimeStamp({
            day: DAY,
            format: DAILY_TIMESTAMP_FORMAT,
            noteSha256: "ab".repeat(32),
            tsaId: "digicert",
            tsr: "MAEC",
            certificates: ["MAE=", "MAI="],
            crls: [],
            revocationProblem: null,
          }),
        ),
    ],
  ])("%s under a stamp key fails the job as storage_invalid", async (_, text) => {
    const t = setup(() => [stamp("digicert", 10), stamp("sectigo", 20)]);
    t.store.objects.set(
      `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyTimeStampObjectHash(DAY, "digicert")}.json`,
      text(),
    );
    await expect(dailyRootJob(t.deps).execute(SLOT, signal)).rejects.toMatchObject({
      code: "storage_invalid",
    });
    expect(t.alarms).toEqual([]);
  });

  it("a gap record of another day under a gap key fails the job as storage_invalid", async () => {
    const t = setup(() => [failed("digicert", "TSA_TIMEOUT"), stamp("sectigo", 20)]);
    t.store.objects.set(
      `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyTimeStampGapObjectHash(DAY, 0)}.json`,
      new TextDecoder().decode(
        encodeDailyTimeStampGap({
          day: "2026-11-19",
          format: DAILY_TIMESTAMP_GAP_FORMAT,
          noteSha256: "ab".repeat(32),
          run: 0,
          missing: [],
        }),
      ),
    );
    await expect(dailyRootJob(t.deps).execute(SLOT, signal)).rejects.toMatchObject({
      code: "storage_invalid",
    });
  });

  it("a store that cannot read back fails the job as storage_unavailable", async () => {
    const t = setup(() => [stamp("digicert", 10)]);
    t.store.readDayAddressed = async () => ({ status: "unavailable", reason: "down" });
    await expect(dailyRootJob(t.deps).execute(SLOT, signal)).rejects.toMatchObject({
      code: "storage_unavailable",
    });
    expect(t.digests).toHaveLength(0);
  });

  it.each([
    ["empty", []],
    ["repeating an id", ["digicert", "digicert"]],
    ["with a malformed id", ["Digi Cert"]],
    ["too long", ["a", "b", "c", "d", "e", "f"]],
  ])("a TSA list that is %s calls no TSA and is a gap and an alarm", async (_, ids) => {
    const t = setup(() => [stamp("digicert", 10)], ids);
    await expect(dailyRootJob(t.deps).execute(SLOT, signal)).resolves.toBe(3);
    expect(t.digests).toHaveLength(0);
    expect(t.gap().missing).toEqual([
      { tsaId: "unknown", attempts: 0, code: "TSA_CONFIG_INVALID" },
    ]);
    expect(t.alarms.map((a) => a.kind)).toEqual(["no_time_stamp"]);
  });

  it("a configured TSA without an outcome is missing; an unconfigured or repeated one is not stored", async () => {
    const t = setup(() => [stamp("digicert", 10), stamp("fina", 20), stamp("digicert", 30)]);
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.stored(DAY, "fina")).toBeUndefined();
    expect(Buffer.from(t.stored(DAY, "digicert")!.tsr, "base64")[1]).toBe(10);
    expect(t.gap().missing).toEqual([
      { tsaId: "sectigo", attempts: 0, code: "STAMPER_OUTCOME_MISSING" },
      { tsaId: "fina", attempts: 0, code: "STAMPER_OUTCOME_INVALID" },
      { tsaId: "digicert", attempts: 0, code: "STAMPER_OUTCOME_INVALID" },
    ]);
    expect(t.alarms.map((a) => a.kind)).toEqual(["time_stamp_missing"]);
  });

  it("a full gap sequence writes no further record but still raises the alarm", async () => {
    let fail = true;
    const t = setup(() =>
      fail ? [failed("digicert", "TSA_TIMEOUT"), failed("sectigo", "TSA_TIMEOUT")] : [],
    );
    const job = dailyRootJob(t.deps);
    await job.execute(SLOT, signal);
    const note = Buffer.from(checkpointNoteDigest(t.note())).toString("hex");
    for (let run = 1; run < MAX_DAILY_TIMESTAMP_GAP_RUNS; run++) {
      const gap: DailyTimeStampGap = {
        day: DAY,
        format: DAILY_TIMESTAMP_GAP_FORMAT,
        noteSha256: note,
        run,
        missing: run % 2 === 0 ? [{ tsaId: "digicert", attempts: 1, code: "X" }] : [],
      };
      t.store.objects.set(
        `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyTimeStampGapObjectHash(DAY, run)}.json`,
        new TextDecoder().decode(encodeDailyTimeStampGap(gap)),
      );
    }
    fail = false;
    const before = t.store.objects.size;
    await job.execute(SLOT, signal);
    expect(t.store.objects.size).toBe(before);
    expect(t.alarms.map((a) => a.kind)).toEqual(["no_time_stamp", "no_time_stamp"]);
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
      expect(t.gap().missing).toEqual([
        { tsaId: "digicert", attempts: 0, code },
        { tsaId: "sectigo", attempts: 0, code },
      ]);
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
      const put = t.store.putDayAddressed.bind(t.store);
      t.store.putDayAddressed = async (input) =>
        input.dayKey === dailyTimeStampObjectHash(DAY, "digicert") ? (answer as never) : put(input);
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

describe("decodeDailyTimeStampGap", () => {
  const gap: DailyTimeStampGap = {
    day: DAY,
    format: DAILY_TIMESTAMP_GAP_FORMAT,
    noteSha256: "ab".repeat(32),
    run: 2,
    missing: [{ tsaId: "sectigo", attempts: 4, code: "TSA_TIMEOUT" }],
  };

  it("reads back exactly the bytes it encodes, also a closing record", () => {
    expect(decodeDailyTimeStampGap(encodeDailyTimeStampGap(gap))).toEqual(gap);
    const closing = { ...gap, missing: [] };
    expect(decodeDailyTimeStampGap(encodeDailyTimeStampGap(closing))).toEqual(closing);
  });

  it.each([
    ["not canonical", (s: string) => s.replace(":", ": ")],
    ["an extra key", (s: string) => s.replace("{", '{"x":1,')],
    [
      "a run past the sequence",
      (s: string) => s.replace('"run":2', `"run":${MAX_DAILY_TIMESTAMP_GAP_RUNS}`),
    ],
    ["a negative run", (s: string) => s.replace('"run":2', '"run":-1')],
    ["a bad code", (s: string) => s.replace("TSA_TIMEOUT", "a b")],
    ["a bad tsa id", (s: string) => s.replace('"sectigo"', '"Sec Tigo"')],
    ["an entry with an extra key", (s: string) => s.replace('{"attempts"', '{"a":1,"attempts"')],
    ["another format", (s: string) => s.replace(DAILY_TIMESTAMP_GAP_FORMAT, "x")],
  ])("refuses %s", (_, change) => {
    const text = change(new TextDecoder().decode(encodeDailyTimeStampGap(gap)));
    expect(decodeDailyTimeStampGap(new TextEncoder().encode(text))).toBeNull();
  });
});
