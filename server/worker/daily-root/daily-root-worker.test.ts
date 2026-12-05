// EVID-DNEVNI-ZIG: the worker runs the daily checkpoint job of
// server/evidence/daily-root for the slot of the last midnight UTC, stamps it
// with every configured TSA and writes an error line when no stamp of the day
// that began 26 hours ago is stored. Every institution, receipt and TSA
// answer below is invented; the signer is a throwaway Ed25519 key.
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  DailyRootError,
  dailyTimeStampObjectHash,
  DAILY_ROOT_OBJECT_GROUP,
  decodeDailyTimeStamp,
  EvidenceLogSourceError,
  type DailyPublisherPort,
  type DailyRootSigner,
  type DailyTimeStampOutcome,
  type EvidenceDomainInstitution,
} from "../../evidence/index.ts";
import type { DayAddressedObjectStore } from "../../external/storage/index.ts";
import { createLogger, type LogLevel } from "../../log/index.ts";

import {
  createDailyRootWorker,
  DAILY_ROOT_ANCHOR_ALARM_EVENT,
  DAILY_ROOT_FAILED_EVENT,
  DAILY_ROOT_NOT_CONFIGURED_EVENT,
  DAILY_ROOT_OVERDUE_EVENT,
  DAILY_ROOT_OVERDUE_UNKNOWN_EVENT,
  DAILY_ROOT_PASS_EVENT,
  DAILY_ROOT_TIME_STAMP_ALARM_EVENT,
  type DailyRootWorkerDeps,
} from "./index.ts";

const INSTITUTION = "00000000-0000-4000-8000-0000000000d1";
const ORIGIN = "ductus.example/log";
const TSAS = ["digicert", "sectigo"] as const;
/** 2026-11-21 10:00 UTC: the slot of 2026-11-21 closes 2026-11-20. */
const NOW = new Date("2026-11-21T10:00:00.000Z");

function captureLog() {
  const lines: { level: LogLevel; record: Record<string, unknown> }[] = [];
  const log = createLogger((level, line) => {
    const parsed = JSON.parse(line) as { event: string; fields?: Record<string, unknown> };
    // The event with its fields, flat.
    lines.push({ level, record: { ...parsed.fields, event: parsed.event } });
  });
  const events = () => lines.map((line) => line.record.event);
  return { log, lines, events };
}

function fakeSigner(): DailyRootSigner & { calls: number } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signer = {
    calls: 0,
    async sign(message: Uint8Array) {
      signer.calls += 1;
      return {
        ok: true as const,
        value: {
          algorithm: "Ed25519" as const,
          keyId: "daily-root-test-key",
          keyVersion: "v1",
          signatureEncoding: "raw" as const,
          signatureBase64Url: sign(null, message, privateKey).toString("base64url"),
        },
      };
    },
    async publicVerificationKey() {
      return {
        ok: true as const,
        value: {
          algorithm: "Ed25519" as const,
          keyId: "daily-root-test-key",
          keyVersion: "v1",
          encoding: "spki-der" as const,
          keyBase64Url: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
        },
      };
    },
  };
  return signer;
}

type Store = Pick<DayAddressedObjectStore, "putDayAddressed" | "readDayAddressed"> & {
  objects: Map<string, string>;
  down: boolean;
};

/** Immutable day-addressed objects, as the storage port promises. */
function fakeStore(): Store {
  const store: Store = {
    objects: new Map(),
    down: false,
    async putDayAddressed(input) {
      if (store.down) return { status: "unavailable", reason: "storage_down" };
      const key = `v2/${input.institutionId}/${input.group}/${input.dayKey}.json`;
      const existing = store.objects.get(key);
      if (existing !== undefined)
        return existing === input.canonicalPayload
          ? { status: "existing", storageRef: key }
          : { status: "conflict" };
      store.objects.set(key, input.canonicalPayload);
      return { status: "stored", storageRef: key };
    },
    async readDayAddressed(input) {
      if (store.down) return { status: "unavailable", reason: "storage_down" };
      const text = store.objects.get(
        `v2/${input.institutionId}/${input.group}/${input.dayKey}.json`,
      );
      return text === undefined
        ? { status: "not_found" }
        : { status: "found", bytes: new TextEncoder().encode(text) };
    },
  } as Store;
  return store;
}

const bytes = (...values: number[]) => new Uint8Array(values);
function stamp(tsaId: string, seed: number): DailyTimeStampOutcome {
  return {
    tsaId,
    attempts: 1,
    ok: true,
    tsr: bytes(0x30, seed, 0x00, 0xff),
    certificates: [bytes(0x30, seed + 1), bytes(0x30, seed + 2)],
    crls: [bytes(0x30, seed + 4)],
    revocationProblem: null,
  };
}
const failed = (tsaId: string): DailyTimeStampOutcome => ({
  tsaId,
  attempts: 3,
  ok: false,
  code: "TSA_UNREACHABLE",
});

const receipt = (n: number, at: string) => ({
  receiptId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  acceptedAt: at,
  digest: createHash("sha256").update(`invented receipt ${n}`).digest("hex"),
});

function setup(
  overrides: Partial<DailyRootWorkerDeps> = {},
  answers?: () => DailyTimeStampOutcome[],
) {
  const store = fakeStore();
  const signer = fakeSigner();
  const { log, lines, events } = captureLog();
  const reads: [Date, Date][] = [];
  const stampCalls: Uint8Array[] = [];
  let now = NOW;
  const deps: DailyRootWorkerDeps = {
    institution: async (): Promise<EvidenceDomainInstitution> => ({
      status: "found",
      institutionId: INSTITUTION,
    }),
    readEntries: async (from, to) => {
      reads.push([from, to]);
      return [receipt(1, "2026-11-19T08:00:00.000Z"), receipt(2, "2026-11-20T23:59:59.999Z")];
    },
    signer,
    store,
    origin: ORIGIN,
    stamper: async (digest) => {
      stampCalls.push(digest);
      return answers ? answers() : [stamp("digicert", 1), stamp("sectigo", 9)];
    },
    tsaIds: TSAS,
    log,
    now: () => now,
    ...overrides,
  };
  const worker = createDailyRootWorker(deps);
  return {
    worker,
    store,
    signer,
    lines,
    events,
    reads,
    stampCalls,
    setNow: (at: Date) => {
      now = at;
    },
  };
}

const stampOf = (store: Store, day: string, tsaId: string) => {
  const text = store.objects.get(
    `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyTimeStampObjectHash(day, tsaId)}.json`,
  );
  return text === undefined ? null : decodeDailyTimeStamp(new TextEncoder().encode(text));
};

describe("daily root worker", () => {
  it("stores the checkpoint of the day before and a stamp of every TSA", async () => {
    const t = setup();
    const summary = await t.worker.runPass();
    expect(summary).toMatchObject({ day: "2026-11-20", job: "ran", treeSize: 2, stamped: true });
    // The whole log up to the end of the day the slot closes.
    expect(t.reads).toEqual([[new Date(0), new Date("2026-11-21T00:00:00.000Z")]]);
    for (const tsa of TSAS) expect(stampOf(t.store, "2026-11-20", tsa)?.tsaId).toBe(tsa);
    expect(
      t.lines.find((line) => line.record.event === DAILY_ROOT_PASS_EVENT)?.record,
    ).toMatchObject({
      day: "2026-11-20",
      treeSize: 2,
      stamped: true,
    });
  });

  it("does not run the job again once the slot is done", async () => {
    const t = setup();
    await t.worker.runPass();
    const second = await t.worker.runPass();
    expect(second?.job).toBe("done");
    expect(t.signer.calls).toBe(1);
    expect(t.stampCalls).toHaveLength(1);
  });

  it("runs the next slot on the next day", async () => {
    const t = setup();
    await t.worker.runPass();
    t.setNow(new Date("2026-11-22T00:30:00.000Z"));
    const next = await t.worker.runPass();
    expect(next).toMatchObject({ day: "2026-11-21", job: "ran" });
    expect(stampOf(t.store, "2026-11-21", "digicert")).not.toBeNull();
  });

  it("asks again only the TSA that failed, until every TSA has stamped", async () => {
    let call = 0;
    const t = setup({}, () => {
      call += 1;
      return call === 1 ? [stamp("digicert", 1), failed("sectigo")] : [stamp("sectigo", 9)];
    });
    const first = await t.worker.runPass();
    expect(first).toMatchObject({ job: "ran", stamped: false });
    expect(
      t.lines.find((line) => line.record.event === DAILY_ROOT_TIME_STAMP_ALARM_EVENT)?.record,
    ).toMatchObject({ day: "2026-11-20", kind: "time_stamp_missing", tsaIds: ["sectigo"] });
    const second = await t.worker.runPass();
    expect(second).toMatchObject({ job: "ran", stamped: true });
    expect(stampOf(t.store, "2026-11-20", "sectigo")).not.toBeNull();
    expect((await t.worker.runPass())?.job).toBe("done");
  });

  it("writes the overdue error when no stamp of the day that began 26 h ago is stored", async () => {
    // Every TSA fails: the job stores the checkpoint, no stamp.
    const t = setup({}, () => [failed("digicert"), failed("sectigo")]);
    t.setNow(new Date("2026-11-21T01:59:00.000Z"));
    // 25 h 59 min after the start of 2026-11-20 the day checked is still 2026-11-19.
    expect((await t.worker.runPass())?.checkedDay).toBe("2026-11-19");
    t.setNow(new Date("2026-11-21T02:00:00.000Z"));
    const late = await t.worker.runPass();
    expect(late).toMatchObject({ checkedDay: "2026-11-20", overdue: "overdue", stamped: false });
    const line = t.lines.findLast((entry) => entry.record.event === DAILY_ROOT_OVERDUE_EVENT);
    expect(line?.level).toBe("error");
    expect(line?.record).toMatchObject({ day: "2026-11-20", overdueHours: 26 });
  });

  it("writes no overdue line while a stamp of the checked day is stored", async () => {
    const t = setup();
    await t.worker.runPass();
    t.setNow(new Date("2026-11-21T02:00:00.000Z"));
    const summary = await t.worker.runPass();
    expect(summary).toMatchObject({ checkedDay: "2026-11-20", overdue: "ok" });
    expect(t.events()).not.toContain(DAILY_ROOT_OVERDUE_EVENT);
  });

  it("does not count bytes of another day under the key as the day's stamp", async () => {
    const t = setup();
    await t.worker.runPass();
    // A record of 2026-11-20 copied under the key of 2026-11-19.
    const copy = t.store.objects.get(
      `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyTimeStampObjectHash("2026-11-20", "digicert")}.json`,
    )!;
    t.store.objects.set(
      `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyTimeStampObjectHash("2026-11-19", "digicert")}.json`,
      copy,
    );
    t.setNow(new Date("2026-11-21T01:00:00.000Z"));
    expect(await t.worker.runPass()).toMatchObject({
      checkedDay: "2026-11-19",
      overdue: "overdue",
    });
  });

  it("does not run the job without an origin, and still raises the overdue error", async () => {
    const t = setup({ origin: null });
    t.setNow(new Date("2026-11-21T02:00:00.000Z"));
    const summary = await t.worker.runPass();
    expect(summary).toMatchObject({ job: "not_configured", overdue: "overdue" });
    expect(t.signer.calls).toBe(0);
    expect(t.stampCalls).toHaveLength(0);
    expect(
      t.lines.find((line) => line.record.event === DAILY_ROOT_NOT_CONFIGURED_EVENT)?.record,
    ).toMatchObject({ missing: ["origin"] });
    expect(t.events()).toContain(DAILY_ROOT_OVERDUE_EVENT);
  });

  it.each([
    ["signer", { signer: null }],
    ["storage", { store: null }],
    ["time_stamper", { stamper: null }],
    ["time_stamper", { tsaIds: [] }],
  ] as const)("names a missing %s and runs nothing", async (missing, override) => {
    const t = setup(override as Partial<DailyRootWorkerDeps>);
    expect((await t.worker.runPass())?.job).toBe("not_configured");
    expect(
      t.lines.find((line) => line.record.event === DAILY_ROOT_NOT_CONFIGURED_EVENT)?.record,
    ).toMatchObject({ missing: [missing] });
    expect(t.signer.calls).toBe(0);
  });

  it("logs a closed code when the log cannot be read, and runs the slot again", async () => {
    let fail = true;
    const t = setup({
      readEntries: async () => {
        if (fail) throw new EvidenceLogSourceError("log_unavailable");
        return [];
      },
    });
    expect((await t.worker.runPass())?.job).toBe("failed");
    expect(
      t.lines.find((line) => line.record.event === DAILY_ROOT_FAILED_EVENT)?.record,
    ).toMatchObject({
      day: "2026-11-20",
      code: "log_unavailable",
    });
    fail = false;
    expect(await t.worker.runPass()).toMatchObject({ job: "ran", treeSize: 0, stamped: true });
  });

  it("logs the job's own code and never a thrown message", async () => {
    const t = setup({
      readEntries: async () => {
        throw new Error("connection to 10.0.0.1 refused for demo-ana");
      },
    });
    await t.worker.runPass();
    const line = t.lines.find((entry) => entry.record.event === DAILY_ROOT_FAILED_EVENT);
    expect(line?.record.code).toBe("job_threw");
    expect(JSON.stringify(t.lines)).not.toContain("demo-ana");
    const bad = setup({ readEntries: async () => [{ receiptId: "x" }] });
    await bad.worker.runPass();
    expect(
      bad.lines.find((entry) => entry.record.event === DAILY_ROOT_FAILED_EVENT)?.record.code,
    ).toBe(new DailyRootError("entries_malformed").code);
  });

  it("fails the pass for an unknown domain without signing", async () => {
    const t = setup({ institution: async () => ({ status: "none" }) });
    expect((await t.worker.runPass())?.job).toBe("failed");
    expect(t.lines.find((line) => line.record.event === DAILY_ROOT_FAILED_EVENT)?.record.code).toBe(
      "domain_unknown",
    );
    expect(t.signer.calls).toBe(0);
  });

  it("says the check could not read when the storage does not answer", async () => {
    const t = setup();
    t.store.down = true;
    const summary = await t.worker.runPass();
    expect(summary).toMatchObject({ job: "failed", overdue: "unknown" });
    expect(t.events()).toContain(DAILY_ROOT_OVERDUE_UNKNOWN_EVENT);
    expect(t.events()).not.toContain(DAILY_ROOT_OVERDUE_EVENT);
  });

  it("refuses an interval or bound out of range", () => {
    expect(() => setup({ config: { intervalMs: 0 } })).toThrow(RangeError);
    expect(() => setup({ config: { overdueMs: 3_600_000 } })).toThrow(RangeError);
  });

  it("stops: no pass after stop, and the running job's signal is aborted", async () => {
    let seen: AbortSignal | null = null;
    let release: () => void = () => {};
    const t = setup({
      stamper: async (_digest, signal) => {
        seen = signal;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return [stamp("digicert", 1), stamp("sectigo", 9)];
      },
    });
    const running = t.worker.runPass();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const stopped = t.worker.stop();
    expect(seen!.aborted).toBe(true);
    release();
    await stopped;
    await running;
    expect(await t.worker.runPass()).toBeNull();
  });

  // EVID-JAVNO-SIDRO: the publication outside our infrastructure, through the job.
  describe("public anchor", () => {
    function withAnchor(publish: DailyPublisherPort) {
      const published: string[] = [];
      const t = setup({
        anchor: {
          witnesses: [],
          addCheckpoint: async () => ({ status: "failed", code: "witness_not_configured" }),
          publish: async (input, given) => {
            published.push(input.day);
            return publish(input, given);
          },
        },
      });
      return { ...t, published };
    }

    it("publishes the day's note once and the slot is done", async () => {
      const t = withAnchor(async () => ({ status: "published" }));
      expect(await t.worker.runPass()).toMatchObject({ job: "ran", stamped: true });
      expect((await t.worker.runPass())?.job).toBe("done");
      expect(t.published).toEqual(["2026-11-20"]);
      expect(t.events()).not.toContain(DAILY_ROOT_ANCHOR_ALARM_EVENT);
    });

    it("a failed publication is a warning with its code, and the next pass publishes", async () => {
      let fail = true;
      const t = withAnchor(async () =>
        fail ? { status: "failed", code: "publisher_unreachable" } : { status: "published" },
      );
      expect(await t.worker.runPass()).toMatchObject({ job: "ran", stamped: false });
      const alarm = t.lines.find((line) => line.record.event === DAILY_ROOT_ANCHOR_ALARM_EVENT);
      expect(alarm?.level).toBe("warn");
      expect(alarm?.record).toMatchObject({
        day: "2026-11-20",
        kind: "publication_failed",
        codes: ["publisher_unreachable"],
      });
      fail = false;
      expect(await t.worker.runPass()).toMatchObject({ job: "ran", stamped: true });
      expect(t.published).toEqual(["2026-11-20", "2026-11-20"]);
    });

    it("without an anchor nothing is published (the owner has not opened a destination)", async () => {
      const t = setup({ anchor: null });
      expect(await t.worker.runPass()).toMatchObject({ job: "ran", stamped: true });
      expect(t.events()).not.toContain(DAILY_ROOT_ANCHOR_ALARM_EVENT);
    });
  });
});
