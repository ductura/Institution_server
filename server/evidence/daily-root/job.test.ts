import { describe, expect, it } from "vitest";
import { parseSignedCheckpointNote } from "./checkpoint-note.ts";
import {
  DAILY_CHECKPOINT_FORMAT,
  dayWithinEntryBound,
  readCheckpointEntries,
  verifyDailyCheckpoint,
} from "./checkpoint.ts";
import { DAY_MS, dailyRootOf, MAX_DAILY_ROOT_ENTRIES, verifyDailyRoot } from "./daily-root.ts";
import {
  createDailyCheckpointService,
  createDailyRootService,
  DAILY_ROOT_EVERY_MS,
  DAILY_ROOT_JOB,
  DAILY_ROOT_OBJECT_GROUP,
  dailyCheckpointObjectHash,
  dailyRootDay,
  dailyRootJob,
  dailyRootObjectHash,
  DailyRootError,
  registerDailyRoot,
  type DailyCheckpointDeps,
  type DailyRootDeps,
  type DailyRootJob,
} from "./job.ts";
import {
  createFakeSigner,
  createFakeStore,
  DAY,
  entries,
  entry,
  INSTITUTION,
  ORIGIN,
} from "./daily-root.fixture.ts";

const signal = new AbortController().signal;
// The slot that closes DAY starts at midnight of the next day.
const SLOT = new Date("2026-11-21T00:00:00.000Z");

function deps(over: Partial<DailyCheckpointDeps> = {}) {
  const reads: [string, string][] = [];
  const store = createFakeStore();
  const signer = createFakeSigner();
  const all: DailyCheckpointDeps = {
    institutionId: INSTITUTION,
    origin: ORIGIN,
    readEntries: async (from, to) => {
      reads.push([from.toISOString(), to.toISOString()]);
      return entries(3);
    },
    signer,
    store,
    timeStamps: null,
    ...over,
  };
  return { deps: all, reads, store, signer };
}

describe("daily root job", () => {
  it("is a daily job named evidence_daily_root that asks to execute", () => {
    const job = dailyRootJob(deps().deps);
    expect(job.name).toBe(DAILY_ROOT_JOB);
    expect(DAILY_ROOT_JOB).toBe("evidence_daily_root");
    expect(job.everyMs).toBe(DAILY_ROOT_EVERY_MS);
    expect(DAILY_ROOT_EVERY_MS).toBe(86_400_000);
    expect(job.mode).toBe("execute");
    expect(Object.isFrozen(job)).toBe(true);
  });

  it("registers itself through the schedule's function", () => {
    const seen: DailyRootJob[] = [];
    registerDailyRoot((definition) => seen.push(definition), deps().deps);
    expect(seen.map((job) => job.name)).toEqual([DAILY_ROOT_JOB]);
  });

  it("closes the day before the slot, reading the whole log up to the next midnight", async () => {
    const { deps: d, reads } = deps();
    expect(await dailyRootJob(d).candidates(SLOT, signal)).toBe(3);
    expect(reads).toEqual([["1970-01-01T00:00:00.000Z", "2026-11-21T00:00:00.000Z"]]);
    expect(dailyRootDay(SLOT)).toBe(DAY);
    expect(dailyRootDay(new Date("2026-11-21T00:00:01.000Z"))).toBeNull();
  });

  it("the dry run counts and neither signs nor stores", async () => {
    const { deps: d, store, signer } = deps();
    await dailyRootJob(d).candidates(SLOT, signal);
    expect(signer.calls).toBe(0);
    expect(store.objects.size).toBe(0);
  });

  it("execute stores one v2 checkpoint under the day's key and returns its tree size", async () => {
    const { deps: d, store, signer } = deps();
    expect(await dailyRootJob(d).execute(SLOT, signal)).toBe(3);
    const key = `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyCheckpointObjectHash(DAY)}.json`;
    const text = store.objects.get(key)!;
    const record = JSON.parse(text);
    expect(Object.keys(record)).toEqual(["day", "format", "note"]);
    expect(record.day).toBe(DAY);
    expect(record.format).toBe(DAILY_CHECKPOINT_FORMAT);
    const note = parseSignedCheckpointNote(record.note)!;
    expect(note.origin).toBe(ORIGIN);
    expect(note.treeSize).toBe(3);
    expect(note.signatures.map((line) => line.name)).toEqual([ORIGIN]);
    expect(await verifyDailyCheckpoint(record, entries(3), signer.publicKey, ORIGIN)).toEqual({
      ok: true,
      treeSize: 3,
      rootHash: await dailyRootOf(entries(3)),
      unsignedDay: DAY,
    });
  });

  it("signs the exact text of the note, never a JSON payload, and never under the v1 key", async () => {
    const { deps: d, store } = deps();
    const seen: Uint8Array[] = [];
    const sign = d.signer.sign.bind(d.signer);
    d.signer.sign = async (message) => {
      seen.push(message);
      return sign(message);
    };
    const built = await createDailyCheckpointService(d).build(DAY, signal);
    expect(seen).toHaveLength(1);
    expect(Buffer.from(seen[0]!).toString("utf8")).toBe(
      parseSignedCheckpointNote(built.record.note)!.text,
    );
    expect(dailyCheckpointObjectHash(DAY)).not.toBe(dailyRootObjectHash(DAY));
    expect([...store.objects.keys()][0]).not.toContain(dailyRootObjectHash(DAY));
  });

  it("the checkpoint of a later day extends the log of the day before (D-93)", async () => {
    const before = [entry(1, 10, "2026-11-19"), entry(2, 20, "2026-11-19")];
    const today = [...before, entry(3, 30)];
    const { deps: d1, signer } = deps({ readEntries: async () => before });
    const first = await createDailyCheckpointService(d1).build("2026-11-19", signal);
    const second = await createDailyCheckpointService({
      ...d1,
      readEntries: async () => today,
    }).build(DAY, signal);
    expect(parseSignedCheckpointNote(first.record.note)!.treeSize).toBe(2);
    expect(parseSignedCheckpointNote(second.record.note)!.treeSize).toBe(3);
    expect(
      await verifyDailyCheckpoint(second.bytes, today, signer.publicKey, ORIGIN),
    ).toMatchObject({ ok: true });
    // The day before is not enough for today's checkpoint: the log is cumulative.
    expect(
      await verifyDailyCheckpoint(second.bytes, [entry(3, 30)], signer.publicKey, ORIGIN),
    ).toEqual({
      ok: false,
      problem: "count_mismatch",
    });
  });

  it("refuses an origin that cannot be a key name before reading or signing", async () => {
    for (const origin of ["", "ductus example/log", "a+b"]) {
      const { deps: d, signer, store, reads } = deps({ origin });
      await expect(dailyRootJob(d).execute(SLOT, signal)).rejects.toMatchObject({
        code: "origin_invalid",
      });
      expect(signer.calls + store.objects.size + reads.length).toBe(0);
    }
  });

  it("refuses a note text over 4096 bytes before the key port signs", async () => {
    const { deps: d, signer, store } = deps({ origin: "a".repeat(4096) });
    await expect(dailyRootJob(d).execute(SLOT, signal)).rejects.toMatchObject({
      code: "note_too_large",
    });
    expect(signer.calls + store.objects.size).toBe(0);
  });

  it("a second run of the same slot gives the same record: existing, not a second object", async () => {
    const { deps: d, store } = deps();
    const service = createDailyCheckpointService(d);
    const one = await service.build(DAY, signal);
    const two = await service.build(DAY, signal);
    expect(one.stored).toBe("stored");
    expect(two.stored).toBe("existing");
    expect(two.bytes).toEqual(one.bytes);
    expect(store.objects.size).toBe(1);
  });

  it("acceptance 4: an empty log stores tree size 0 with the empty root and does not fail", async () => {
    const { deps: d, store, signer } = deps({ readEntries: async () => [] });
    expect(await dailyRootJob(d).execute(SLOT, signal)).toBe(0);
    const record = JSON.parse([...store.objects.values()][0]!);
    expect(
      record.note.startsWith(
        `${ORIGIN}\n0\n47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=\n\n— ${ORIGIN} `,
      ),
    ).toBe(true);
    expect(await verifyDailyCheckpoint(record, [], signer.publicKey, ORIGIN)).toEqual({
      ok: true,
      treeSize: 0,
      rootHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      unsignedDay: DAY,
    });
  });

  it("a different record for a day already stored is a conflict and is never overwritten", async () => {
    const store = createFakeStore();
    const signer = createFakeSigner();
    const first = deps({ store, signer, readEntries: async () => entries(2) }).deps;
    const later = deps({ store, signer, readEntries: async () => entries(3) }).deps;
    await dailyRootJob(first).execute(SLOT, signal);
    const before = [...store.objects.values()];
    await expect(dailyRootJob(later).execute(SLOT, signal)).rejects.toMatchObject({
      code: "daily_root_conflict",
    });
    expect([...store.objects.values()]).toEqual(before);
  });

  it("refuses entries after the day and malformed entries by code, storing nothing", async () => {
    const outside = deps({ readEntries: async () => [entry(1, 1, "2026-11-21")] });
    await expect(dailyRootJob(outside.deps).execute(SLOT, signal)).rejects.toMatchObject({
      code: "entry_outside_day",
    });
    const bad = deps({ readEntries: async () => [{ receiptId: "x" }] });
    await expect(dailyRootJob(bad.deps).execute(SLOT, signal)).rejects.toMatchObject({
      code: "entries_malformed",
    });
    expect(outside.store.objects.size + bad.store.objects.size).toBe(0);
  });

  it("stores nothing when the signer fails or signs with another key", async () => {
    const failing = deps();
    failing.deps.signer.sign = async () =>
      ({ ok: false, error: { code: "x", message: "x" } }) as never;
    await expect(dailyRootJob(failing.deps).execute(SLOT, signal)).rejects.toMatchObject({
      code: "signing_unavailable",
    });

    const other = createFakeSigner();
    const mixed = deps();
    mixed.deps.signer = {
      sign: (message) => other.sign(message),
      publicVerificationKey: () => createFakeSigner("daily-root-test-key").publicVerificationKey(),
    };
    await expect(dailyRootJob(mixed.deps).execute(SLOT, signal)).rejects.toMatchObject({
      code: "self_check_failed",
    });
    expect(failing.store.objects.size + mixed.store.objects.size).toBe(0);
  });

  it("maps storage answers to closed codes", async () => {
    for (const [answer, code] of [
      [{ status: "invalid" }, "storage_invalid"],
      [{ status: "unavailable", reason: "down" }, "storage_unavailable"],
    ] as const) {
      const { deps: d, store } = deps();
      store.answer = answer as never;
      await expect(dailyRootJob(d).execute(SLOT, signal)).rejects.toMatchObject({ code });
    }
  });

  it("throws the error the composition root gives, or a DailyRootError", async () => {
    class Given extends Error {}
    const { deps: d } = deps({ readEntries: async () => null, fail: (code) => new Given(code) });
    await expect(dailyRootJob(d).execute(SLOT, signal)).rejects.toBeInstanceOf(Given);
    const plain = deps({ readEntries: async () => null }).deps;
    await expect(dailyRootJob(plain).execute(SLOT, signal)).rejects.toBeInstanceOf(DailyRootError);
    await expect(
      dailyRootJob(plain).execute(new Date("2026-11-21T10:00:00.000Z"), signal),
    ).rejects.toMatchObject({ code: "day_invalid" });
  });
});

// Review finding P2 on #1157: MAX_DAILY_ROOT_ENTRIES bounds the entries of one day,
// never the cumulative log of D-93, so a log past it keeps its daily
// checkpoint. A full build over a million leaves hashes for minutes, so the
// read goes through the dry run, which reads and orders exactly as execute
// does, and the verifier is shown to read the log past the bound before it
// compares the tree size.
describe("daily bound of the cumulative log", () => {
  const LONG = 60_000;
  const start = Date.parse(`${DAY}T00:00:00.000Z`);
  const digest = "a".repeat(64);
  /** `count` invented entries, all accepted before DAY, one millisecond apart. */
  const earlier = (count: number) =>
    Array.from({ length: count }, (_, n) => ({
      receiptId: `earlier-${n}`,
      acceptedAt: new Date(start - 1 - n).toISOString(),
      digest,
    }));

  it(
    "a log over 1 000 000 entries with a small day is read, not entries_malformed",
    async () => {
      const log = [...earlier(MAX_DAILY_ROOT_ENTRIES + 1), entry(1), entry(2)];
      const d = deps({ readEntries: async () => log });
      expect(await dailyRootJob(d.deps).candidates(SLOT, signal)).toBe(MAX_DAILY_ROOT_ENTRIES + 3);
      expect(d.signer.calls).toBe(0);

      // The verifier reads the same log and only then finds that the note of
      // three entries does not describe it.
      const small = deps();
      const { bytes } = await createDailyCheckpointService(small.deps).build(DAY, signal);
      expect(await verifyDailyCheckpoint(bytes, log, small.signer.publicKey, ORIGIN)).toEqual({
        ok: false,
        problem: "count_mismatch",
      });
    },
    LONG,
  );

  it(
    "more than 1 000 000 entries on the day itself is still entries_malformed, signing nothing",
    async () => {
      const day = Array.from({ length: MAX_DAILY_ROOT_ENTRIES + 1 }, (_, n) => ({
        receiptId: `today-${n}`,
        acceptedAt: new Date(start + (n % DAY_MS)).toISOString(),
        digest,
      }));
      const d = deps({ readEntries: async () => [...earlier(2), ...day] });
      await expect(dailyRootJob(d.deps).execute(SLOT, signal)).rejects.toMatchObject({
        code: "entries_malformed",
      });
      expect(d.signer.calls).toBe(0);
      expect(d.store.objects.size).toBe(0);
    },
    LONG,
  );

  it("counts only the entries accepted on the day against the bound", () => {
    const log = [...earlier(3), entry(1), entry(2)];
    expect(readCheckpointEntries(log, DAY)).toHaveLength(5);
    expect(dayWithinEntryBound(log, DAY)).toBe(true);
    expect(readCheckpointEntries([...log, entry(3, 0, "2026-11-21")], DAY)).toBe(
      "entry_outside_day",
    );
    expect(readCheckpointEntries("not a list", DAY)).toBe("entries_malformed");
    expect(readCheckpointEntries([entry(1), entry(1)], DAY)).toBe("entries_malformed");
    expect(dayWithinEntryBound(log, "not a day")).toBe(false);
  });
});

// The v1 builder still writes the records and fixtures of format v1 (the
// portable submission record carries them), so its failure paths keep the
// cases they had before the job moved to v2.
describe("v1 builder (createDailyRootService)", () => {
  function v1(over: Partial<DailyRootDeps> = {}) {
    const store = createFakeStore();
    const signer = createFakeSigner();
    const all: DailyRootDeps = {
      institutionId: INSTITUTION,
      readEntries: async () => entries(3),
      signer,
      store,
      ...over,
    };
    return { deps: all, store, signer };
  }

  it("stores one v1 record under the v1 key of the day, verified by verifyDailyRoot", async () => {
    const { deps: d, store, signer } = v1();
    const built = await createDailyRootService(d).build(DAY, signal);
    expect(built.stored).toBe("stored");
    expect(built.record.count).toBe(3);
    const key = `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyRootObjectHash(DAY)}.json`;
    expect([...store.objects.keys()]).toEqual([key]);
    expect(await verifyDailyRoot(built.bytes, entries(3), signer.publicKey)).toEqual({ ok: true });
  });

  it("a different record for a day already stored is a conflict and is never overwritten", async () => {
    const store = createFakeStore();
    const signer = createFakeSigner();
    await createDailyRootService(
      v1({ store, signer, readEntries: async () => entries(2) }).deps,
    ).build(DAY, signal);
    const before = [...store.objects.values()];
    await expect(
      createDailyRootService(v1({ store, signer }).deps).build(DAY, signal),
    ).rejects.toMatchObject({ code: "daily_root_conflict" });
    expect([...store.objects.values()]).toEqual(before);
  });

  it("refuses entries of another day, before or after, and malformed entries, storing nothing", async () => {
    for (const other of ["2026-11-19", "2026-11-21"]) {
      const outside = v1({ readEntries: async () => [entry(1), entry(2, 2, other)] });
      await expect(createDailyRootService(outside.deps).build(DAY, signal)).rejects.toMatchObject({
        code: "entry_outside_day",
      });
      expect(outside.signer.calls + outside.store.objects.size).toBe(0);
    }
    const bad = v1({ readEntries: async () => [{ receiptId: "x" }] });
    await expect(createDailyRootService(bad.deps).build(DAY, signal)).rejects.toMatchObject({
      code: "entries_malformed",
    });
    expect(bad.signer.calls + bad.store.objects.size).toBe(0);
    await expect(
      createDailyRootService(v1().deps).build("2026-02-30", signal),
    ).rejects.toMatchObject({ code: "day_invalid" });
  });

  it("stores nothing when the signer fails or signs with another key", async () => {
    const failing = v1();
    failing.deps.signer.sign = async () =>
      ({ ok: false, error: { code: "x", message: "x" } }) as never;
    await expect(createDailyRootService(failing.deps).build(DAY, signal)).rejects.toMatchObject({
      code: "signing_unavailable",
    });

    const unavailable = v1();
    unavailable.deps.signer.publicVerificationKey = async () =>
      ({ ok: false, error: { code: "x", message: "x" } }) as never;
    await expect(createDailyRootService(unavailable.deps).build(DAY, signal)).rejects.toMatchObject(
      { code: "signing_unavailable" },
    );

    const other = createFakeSigner();
    const mixed = v1();
    mixed.deps.signer = {
      sign: (message) => other.sign(message),
      publicVerificationKey: () => createFakeSigner("daily-root-test-key").publicVerificationKey(),
    };
    await expect(createDailyRootService(mixed.deps).build(DAY, signal)).rejects.toMatchObject({
      code: "self_check_failed",
    });

    const renamed = v1();
    const sign = renamed.deps.signer.sign.bind(renamed.deps.signer);
    renamed.deps.signer.sign = async (message) => {
      const signed = await sign(message);
      return signed.ok ? { ok: true, value: { ...signed.value, keyId: "another-key" } } : signed;
    };
    await expect(createDailyRootService(renamed.deps).build(DAY, signal)).rejects.toMatchObject({
      code: "self_check_failed",
    });
    expect(
      failing.store.objects.size +
        unavailable.store.objects.size +
        mixed.store.objects.size +
        renamed.store.objects.size,
    ).toBe(0);
  });

  it("maps storage answers to closed codes", async () => {
    for (const [answer, code] of [
      [{ status: "invalid" }, "storage_invalid"],
      [{ status: "unavailable", reason: "down" }, "storage_unavailable"],
    ] as const) {
      const { deps: d, store } = v1();
      store.answer = answer as never;
      await expect(createDailyRootService(d).build(DAY, signal)).rejects.toMatchObject({ code });
    }
  });

  it("throws the error the composition root gives, or a DailyRootError", async () => {
    class Given extends Error {}
    const given = v1({ readEntries: async () => null, fail: (code) => new Given(code) });
    await expect(createDailyRootService(given.deps).build(DAY, signal)).rejects.toBeInstanceOf(
      Given,
    );
    const plain = v1({ readEntries: async () => null });
    await expect(createDailyRootService(plain.deps).build(DAY, signal)).rejects.toBeInstanceOf(
      DailyRootError,
    );
  });
});
