// M3.9-P05: the stored daily checkpoint (format v2) and its verifier. Records
// of format v1 stay readable by verifyDailyRoot and are not taken for v2.
import type { KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";

import { canonicalizeJcs } from "../../domain/index.ts";
import {
  checkpointNoteKeyId,
  checkpointNoteSignatureLine,
  checkpointNoteText,
} from "./checkpoint-note.ts";
import {
  DAILY_CHECKPOINT_FORMAT,
  decodeDailyCheckpoint,
  verifyDailyCheckpoint,
} from "./checkpoint.ts";
import { dailyRootOf, dailyRootPublicKey, verifyDailyRoot } from "./daily-root.ts";
import { createDailyCheckpointService, createDailyRootService } from "./job.ts";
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
const signer = createFakeSigner();
const LOG = [entry(10, 5, "2026-11-19"), ...entries(3)];

async function built(list = LOG) {
  return createDailyCheckpointService({
    institutionId: INSTITUTION,
    origin: ORIGIN,
    readEntries: async () => list,
    signer,
    store: createFakeStore(),
  }).build(DAY, signal);
}

const EMPTY_ROOT_HEX = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const check = (
  record: unknown,
  list: unknown = LOG,
  key: KeyObject | null = signer.publicKey,
  origin = ORIGIN,
) => verifyDailyCheckpoint(record, list, key, origin);

describe("daily checkpoint (format v2)", () => {
  it("stores the JCS text of { day, format, note } and reads it back from bytes or object", async () => {
    const { bytes, record } = await built();
    expect(Buffer.from(bytes).toString("utf8")).toBe(canonicalizeJcs(record));
    expect(decodeDailyCheckpoint(bytes)).toEqual(record);
    expect(decodeDailyCheckpoint(record)).toEqual(record);
    expect(await check(bytes)).toEqual({
      ok: true,
      treeSize: 4,
      rootHash: await dailyRootOf(LOG),
      unsignedDay: DAY,
    });
  });

  it("answers the record's day only as unsigned: the note's signature does not cover it", async () => {
    const { record } = await built();
    // A later day changes no signed byte, so the record still verifies; the
    // answer names the day as the record's word, never as checked.
    const later = { ...record, day: "2026-12-31" };
    const answer = await check(later);
    expect(answer).toEqual({
      ok: true,
      treeSize: 4,
      rootHash: await dailyRootOf(LOG),
      unsignedDay: "2026-12-31",
    });
    expect(Object.keys(answer)).not.toContain("day");
    // A day before an entry of the log is still refused.
    expect(await check({ ...record, day: "2026-11-19" })).toEqual({
      ok: false,
      problem: "entry_outside_day",
    });
  });

  it("refuses a malformed record by code, never echoing it", async () => {
    const { record } = await built();
    for (const bad of [
      null,
      "x",
      { ...record, extra: 1 },
      { ...record, format: "ductura.evidence-daily-root.v1" },
      { ...record, day: "2026-02-30" },
      { ...record, note: "" },
      { ...record, note: record.note.slice(0, -1) },
      new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from(canonicalizeJcs(record))]),
      new Uint8Array(),
    ]) {
      const answer = await check(bad);
      expect(answer).toEqual({ ok: false, problem: "record_malformed" });
      expect(JSON.stringify(answer)).not.toContain(ORIGIN);
    }
  });

  it("refuses another origin, another key and a key that is not Ed25519", async () => {
    const { bytes } = await built();
    expect(await check(bytes, LOG, signer.publicKey, "other.example/log")).toEqual({
      ok: false,
      problem: "origin_mismatch",
    });
    expect(await check(bytes, LOG, createFakeSigner().publicKey)).toEqual({
      ok: false,
      problem: "signature_missing",
    });
    expect(await check(bytes, LOG, null)).toEqual({ ok: false, problem: "key_invalid" });
  });

  it("refuses a note whose key ID is right but whose signature is not over its text", async () => {
    const { record } = await built();
    const raw = new Uint8Array(
      Buffer.from(signer.publicKey.export({ format: "jwk" }).x!, "base64url"),
    );
    const text = checkpointNoteText({ origin: ORIGIN, treeSize: 4, rootHash: new Uint8Array(32) })!;
    const old = record.note.slice(record.note.indexOf("\n\n") + 2);
    const signature = Buffer.from(old.slice(old.lastIndexOf(" ") + 1, -1), "base64").subarray(4);
    const forged = `${text}\n${checkpointNoteSignatureLine(ORIGIN, checkpointNoteKeyId(ORIGIN, raw), signature)}`;
    expect(await check({ ...record, note: forged })).toEqual({
      ok: false,
      problem: "signature_invalid",
    });
  });

  it("checks the log against the note: entries after the day, a missing one, a changed one", async () => {
    const { bytes } = await built();
    expect(await check(bytes, [...LOG, entry(9, 1, "2026-11-21")])).toEqual({
      ok: false,
      problem: "entry_outside_day",
    });
    expect(await check(bytes, LOG.slice(1))).toEqual({ ok: false, problem: "count_mismatch" });
    const changed = LOG.map((e, i) => (i === 0 ? { ...e, digest: "0".repeat(64) } : e));
    expect(await check(bytes, changed)).toEqual({ ok: false, problem: "root_mismatch" });
    expect(await check(bytes, [{ receiptId: "x" }])).toEqual({
      ok: false,
      problem: "entries_malformed",
    });
  });

  it("builds, stores and verifies a note whose text is the longest allowed (4096 B)", async () => {
    // 4048 + LF, "0" + LF, 44 base64 + LF: exactly 4096 bytes of text; the
    // signature line repeats the origin, so the whole note is over 8 KiB.
    const origin = "a".repeat(4048);
    const { bytes, record } = await createDailyCheckpointService({
      institutionId: INSTITUTION,
      origin,
      readEntries: async () => [],
      signer,
      store: createFakeStore(),
    }).build(DAY, signal);
    expect(Buffer.byteLength(record.note.slice(0, record.note.indexOf("\n\n") + 1))).toBe(4096);
    expect(Buffer.byteLength(record.note)).toBeGreaterThan(8192);
    expect(await check(bytes, [], signer.publicKey, origin)).toEqual({
      ok: true,
      treeSize: 0,
      rootHash: EMPTY_ROOT_HEX,
      unsignedDay: DAY,
    });
  });

  it("acceptance: an empty log is tree size 0 with the root of the empty tree", async () => {
    const { bytes, record } = await built([]);
    expect(record.note.split("\n").slice(0, 3)).toEqual([
      ORIGIN,
      "0",
      "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
    ]);
    expect(await check(bytes, [])).toEqual({
      ok: true,
      treeSize: 0,
      rootHash: EMPTY_ROOT_HEX,
      unsignedDay: DAY,
    });
    expect(await check(bytes, [entry(1)])).toEqual({ ok: false, problem: "count_mismatch" });
  });

  it("keeps v1 records readable and never takes one format for the other", async () => {
    const v1 = await createDailyRootService({
      institutionId: INSTITUTION,
      readEntries: async () => entries(3),
      signer,
      store: createFakeStore(),
    }).build(DAY, signal);
    expect(await verifyDailyRoot(v1.bytes, entries(3), signer.publicKey)).toEqual({ ok: true });
    expect(await check(v1.bytes, entries(3))).toEqual({ ok: false, problem: "record_malformed" });
    const v2 = await built();
    expect(await verifyDailyRoot(v2.bytes, LOG, signer.publicKey)).toEqual({
      ok: false,
      problem: "record_malformed",
    });
    expect(v2.record.format).toBe(DAILY_CHECKPOINT_FORMAT);
    expect(dailyRootPublicKey(signer.publicPem)).not.toBeNull();
  });
});
