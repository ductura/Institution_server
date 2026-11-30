// M3.9-P05: property tests of the daily checkpoint (format v2) over random
// logs of invented entries, accepted on the day or on any day before it.
import { fc, test } from "@fast-check/vitest";
import { describe, expect } from "vitest";

import { parseSignedCheckpointNote, verifyCheckpointNote } from "./checkpoint-note.ts";
import { verifyDailyCheckpoint } from "./checkpoint.ts";
import { createDailyCheckpointService } from "./job.ts";
import {
  createFakeSigner,
  createFakeStore,
  DAY,
  INSTITUTION,
  ORIGIN,
} from "./daily-root.fixture.ts";
import type { DailyRootEntry } from "./daily-root.ts";

const END = Date.parse(`${DAY}T00:00:00.000Z`) + 86_400_000;
const signal = new AbortController().signal;
const signer = createFakeSigner();

const entryArb = fc.record({
  receiptId: fc.stringMatching(/^[a-z0-9-]{1,24}$/),
  // Up to thirty days before the end of DAY: the log is cumulative.
  acceptedAt: fc
    .integer({ min: 1, max: 30 * 86_400_000 })
    .map((back) => new Date(END - back).toISOString()),
  digest: fc.stringMatching(/^[0-9a-f]{64}$/),
});
const listArb = fc.uniqueArray(entryArb, { selector: (e) => e.receiptId, maxLength: 40 });

async function build(list: DailyRootEntry[]) {
  const service = createDailyCheckpointService({
    institutionId: INSTITUTION,
    origin: ORIGIN,
    readEntries: async () => list,
    signer,
    store: createFakeStore(),
  });
  return service.build(DAY, signal);
}

describe("daily checkpoint properties", () => {
  test.prop([listArb, fc.integer()], { numRuns: 40 })(
    "any order of the same log gives the same note bytes",
    async (list, seed) => {
      const shuffled = [...list].sort(
        (a, b) => ((a.receiptId.length * 31 + seed) % 7) - ((b.receiptId.length * 31 + seed) % 7),
      );
      expect((await build(shuffled)).bytes).toEqual((await build(list)).bytes);
    },
  );

  test.prop([listArb], { numRuns: 40 })(
    "the note verifies over its own log and states its size",
    async (list) => {
      const { bytes, record } = await build(list);
      expect(
        await verifyDailyCheckpoint(bytes, [...list].reverse(), signer.publicKey, ORIGIN),
      ).toEqual({
        ok: true,
        treeSize: list.length,
        rootHash: Buffer.from(parseSignedCheckpointNote(record.note)!.rootHash).toString("hex"),
        unsignedDay: DAY,
      });
      const note = parseSignedCheckpointNote(record.note)!;
      expect(note.text.split("\n")).toEqual([ORIGIN, String(list.length), expect.any(String), ""]);
    },
  );

  test.prop([listArb.filter((l) => l.length > 0), fc.nat(), fc.stringMatching(/^[0-9a-f]{64}$/)], {
    numRuns: 40,
  })("a changed digest fails as root_mismatch", async (list, pick, digest) => {
    const index = pick % list.length;
    fc.pre(list[index]!.digest !== digest);
    const { bytes } = await build(list);
    const changed = list.map((e, i) => (i === index ? { ...e, digest } : e));
    expect(await verifyDailyCheckpoint(bytes, changed, signer.publicKey, ORIGIN)).toEqual({
      ok: false,
      problem: "root_mismatch",
    });
  });

  test.prop([listArb.filter((l) => l.length > 0), fc.nat()], { numRuns: 40 })(
    "a removed entry fails",
    async (list, pick) => {
      const { bytes } = await build(list);
      const removed = list.filter((_, i) => i !== pick % list.length);
      expect((await verifyDailyCheckpoint(bytes, removed, signer.publicKey, ORIGIN)).ok).toBe(
        false,
      );
    },
  );

  test.prop([listArb, fc.nat({ max: 39 })], { numRuns: 40 })(
    "any one changed byte of the stored note fails",
    async (list, pick) => {
      const { record } = await build(list);
      const bytes = Buffer.from(record.note, "utf8");
      const at = pick % bytes.length;
      const changed = Buffer.from(bytes);
      changed[at] = changed[at]! ^ 0x01;
      expect((await verifyCheckpointNote(changed, { origin: ORIGIN, publicKey: raw() })).ok).toBe(
        false,
      );
    },
  );

  test.prop([listArb], { numRuns: 20 })("another key fails", async (list) => {
    const { bytes } = await build(list);
    expect(await verifyDailyCheckpoint(bytes, list, createFakeSigner().publicKey, ORIGIN)).toEqual({
      ok: false,
      problem: "signature_missing",
    });
  });
});

function raw(): Uint8Array {
  return new Uint8Array(Buffer.from(signer.publicKey.export({ format: "jwk" }).x!, "base64url"));
}
