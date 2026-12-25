// IP-17: the nightly check by parts. The store below keeps only what the real one keeps
// (segments, receipts, records of checked parts, saved texts), so every rule is read from
// what the check wrote, not from its own summary. Invented data only.
import { generateKeyPairSync, sign } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { SERVER_CHAIN_REPLAYERS } from "../../../scripts/evidence-verify/index.ts";
import {
  digestEvidenceReceiptPayloadV2,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
} from "../../../server/domain/index.ts";
import {
  nightlyPartCheckLogSinks,
  type nightlyPartCheckJob,
  registerNightlyPartCheck,
  type NightlyPartAlarm,
  type NightlyPartCheckDeps,
  type NightlyPartRead,
  type NightlyPartSummary,
} from "../../../server/evidence/index.ts";
import { buildV4Work } from "../../../test-support/v4-work/index.ts";

type NightlyChainCheckJob = ReturnType<typeof nightlyPartCheckJob>;
type NightlyPartRecord = Parameters<NightlyPartCheckDeps["recordPart"]>[0];

const TEXTS = ["Tim ", "Ana, ", "Bruno, ", "Cvita ", "i Dino ", "pise ", "izmisljeni ", "rad."];
const COUNT = TEXTS.length;
// Random version 4 UUIDs drawn for this test; they name no institution and no person.
const DOMAIN = "5a0c2f6e-3b7d-4c19-9e84-d2f1a7b60c35";
const PRINCIPAL = "b17e94d0-6c2a-4f58-a3e9-08d5c1f7426b";
const KEY_ID = "nocni-dijelovi-test-key";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SLOT = Date.UTC(2026, 11, 10);

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const KEY = {
  algorithm: "Ed25519",
  keyId: KEY_ID,
  keyVersion: "1",
  encoding: "spki-der",
  keyBase64Url: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
  evidenceDomainId: DOMAIN,
  purpose: "receipt",
  validFrom: "2026-01-01T00:00:00.000Z",
  validTo: null,
  revokedAt: null,
} as EvidenceDomainKey;

type Receipt = { payload: EvidenceReceiptPayloadV2 };
type Work = { segments: Uint8Array[]; receipts: Receipt[]; signedAt: number[] };
type Check = {
  id: string;
  from: number;
  to: number;
  toSequence: number;
  at: number;
  verified: boolean;
};

let chain: Uint8Array[];

async function receiptsFor(id: string): Promise<Receipt[]> {
  const receipts: Receipt[] = [];
  for (const [index, bytes] of chain.entries()) {
    const verified = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!verified.ok) throw new Error("test segment is not canonical");
    const { segment } = verified;
    const previous = receipts.at(-1)?.payload;
    const payload: EvidenceReceiptPayloadV2 = {
      receiptSchema: "ductus-evidence-receipt-v2",
      receiptId: `${id}-potvrda-${index + 1}`,
      evidenceDomainId: DOMAIN,
      evidencePackageId: id,
      documentId: segment.documentId,
      revision: index + 1,
      clientTransactionId: `${id}-tx-${index + 1}`,
      principalId: PRINCIPAL,
      sessionId: segment.sessionId,
      segmentId: segment.segmentId,
      segmentHash: verified.sha256,
      predecessorSegmentHash: previous?.segmentHash ?? null,
      previousReceiptId: previous?.receiptId ?? null,
      evidenceSchema: segment.evidenceSchema,
      evidenceProfileId: segment.evidenceProfileId,
      sequenceFrom: segment.sequenceFrom,
      sequenceTo: segment.sequenceTo,
      eventCount: segment.events.length,
      payloadBytes: verified.byteLength,
      acceptedAt: "2026-12-01T08:45:00.000Z",
    };
    const digest = await digestEvidenceReceiptPayloadV2(payload);
    receipts.push({
      payload,
      payloadDigestSha256: digest.sha256,
      signature: {
        algorithm: "Ed25519",
        keyId: KEY_ID,
        keyVersion: "1",
        signatureEncoding: "raw",
        signatureBase64Url: sign(null, digest.signingInput, privateKey).toString("base64url"),
      },
    } as Receipt);
  }
  return receipts;
}

const cache = new Map<string, Receipt[]>();

/** The database and the storage of one test. */
class World {
  works = new Map<string, Work>();
  checks: Check[] = [];
  starts = new Map<string, string>();
  alarms: NightlyPartAlarm[] = [];
  reports: NightlyPartSummary[] = [];
  reads: { id: string; from: number; to: number }[] = [];
  clock = SLOT + HOUR;
  maxSegments = 3;
  beforeRead: (id: string, from: number) => NightlyPartRead | undefined = () => undefined;

  async add(id: string, segments = COUNT, signedAt = SLOT - HOUR): Promise<Work> {
    if (!cache.has(id)) cache.set(id, await receiptsFor(id));
    const work = {
      segments: chain.slice(0, segments),
      receipts: cache.get(id)!.slice(0, segments),
      signedAt: Array.from({ length: segments }, () => signedAt),
    };
    this.works.set(id, work);
    return work;
  }

  /** The newest record of each start, walked from revision 0 without a gap. */
  walk(id: string): Check[] {
    const walked: Check[] = [];
    for (let at = 0; ;) {
      const next = this.checks.findLast((c) => c.id === id && c.verified && c.from === at);
      if (next === undefined) return walked;
      walked.push(next);
      at = next.to;
    }
  }

  deps(over: Partial<NightlyPartCheckDeps> = {}): NightlyPartCheckDeps {
    return {
      evidenceDomainId: DOMAIN,
      replayers: SERVER_CHAIN_REPLAYERS,
      now: () => this.clock,
      alarm: (event) => this.alarms.push(event),
      report: (summary) => this.reports.push(summary),
      listNext: async (after, limit) =>
        [...this.works.entries()]
          .filter(([id]) => after === null || id > after)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .slice(0, limit)
          .map(([id, work]) => {
            const walked = this.walk(id);
            const end = walked.at(-1);
            const position = end?.to ?? 0;
            const signed = work.signedAt[position];
            const oldest = [...walked].sort((a, b) => a.at - b.at)[0];
            return {
              evidencePackageId: id,
              tail: {
                position,
                sequence: end?.toSequence ?? null,
                since: signed === undefined ? null : new Date(signed),
              },
              again:
                oldest === undefined
                  ? null
                  : {
                      position: oldest.from,
                      sequence: oldest.from === 0 ? null : oldest.from,
                      segments: oldest.to - oldest.from,
                      since: new Date(oldest.at),
                    },
            };
          }),
      readPart: async (id, { position: from }, atMost, signal) => {
        const answer = this.beforeRead(id, from);
        if (signal.aborted) return { status: "unavailable", reason: "aborted" };
        if (answer !== undefined) return answer;
        const work = this.works.get(id);
        if (work === undefined) return { status: "not_found" };
        const to = Math.min(
          from + Math.min(atMost ?? Infinity, this.maxSegments),
          work.segments.length,
        );
        this.reads.push({ id, from, to });
        const document = this.starts.get(`${id}:${from}`);
        if (from > 0 && document === undefined) {
          return { status: "unavailable", reason: "start_unavailable" };
        }
        const payloadAt = (position: number) => work.receipts[position - 1]!.payload;
        return {
          status: "found",
          part: {
            segments: work.segments.slice(from, to),
            endSegmentHash: payloadAt(to).segmentHash,
            keys: [KEY],
            receipts: work.receipts.slice(from, to),
            start:
              from === 0
                ? null
                : {
                    position: from,
                    segment: work.segments[from - 1]!,
                    segmentHash: payloadAt(from).segmentHash,
                    receipt: work.receipts[from - 1],
                    document: document!,
                  },
            initialDocument: null,
            last:
              to === from
                ? null
                : {
                    position: to,
                    sequence: payloadAt(to).sequenceTo,
                    segmentHash: payloadAt(to).segmentHash,
                  },
            reachesEnd: to === work.segments.length,
            pendingSegments: 0,
          },
        };
      },
      recordPart: async ({ evidencePackageId: id, from, to, proof }: NightlyPartRecord) => {
        this.checks.push({
          id,
          from: from.position,
          to: to.position,
          toSequence: to.sequence,
          at: this.clock,
          verified: proof !== null,
        });
        return "recorded";
      },
      saveStart: async (id, position, _hash, document) => {
        const key = `${id}:${position}`;
        const saved = this.starts.get(key);
        if (saved !== undefined) return saved === document ? "exists" : "mismatch";
        this.starts.set(key, document);
        return "recorded";
      },
      ...over,
    };
  }

  /** A worker process: its job remembers only what this process did. */
  worker(over: Partial<NightlyPartCheckDeps> = {}): NightlyChainCheckJob {
    let job: NightlyChainCheckJob | null = null;
    registerNightlyPartCheck((registered) => (job = registered as NightlyChainCheckJob), {
      ...this.deps(over),
    });
    return job!;
  }

  /** The whole night `days` after the first one, by a new process. */
  async night(days = 0, signal = new AbortController().signal): Promise<number> {
    this.clock = SLOT + days * DAY + HOUR;
    return this.worker().candidates(new Date(SLOT + days * DAY), signal);
  }

  tiles(id: string): number[][] {
    return this.walk(id).map(({ from, to }) => [from, to]);
  }
}

/** Another valid segment in the place of one already signed. */
function swap(work: Work, position: number): void {
  work.segments[position - 1] = chain[position % COUNT]!;
}

let world: World;

beforeAll(async () => {
  const built = await buildV4Work({ texts: TEXTS });
  chain = built.segments.map((text) => new TextEncoder().encode(text));
});
beforeEach(() => {
  world = new World();
});

describe("a work checked in parts", () => {
  it("is covered from revision 0 to its end without a gap, with the text of every part's end", async () => {
    await world.add("rad-a");
    expect(await world.night()).toBe(3);

    expect(world.tiles("rad-a")).toEqual([
      [0, 3],
      [3, 6],
      [6, 8],
    ]);
    expect([...world.starts.keys()]).toEqual(["rad-a:3", "rad-a:6", "rad-a:8"]);
    expect(world.alarms).toEqual([]);
    expect(world.reports).toEqual([
      {
        day: "2026-12-09",
        checked: 3,
        checkedSegments: COUNT,
        repeatedSegments: 0,
        broken: 0,
        gone: 0,
        unverified: 0,
        pendingSegments: 0,
        waitingParts: 0,
        oldestWaitingMs: null,
      },
    ]);
  });

  it.each([
    [COUNT, 1],
    [COUNT - 1, 2],
    [1, COUNT],
  ])("with at most %i segments in a part takes %i parts", async (maxSegments, parts) => {
    world.maxSegments = maxSegments;
    await world.add("rad-a");
    expect(await world.night()).toBe(parts);
    expect(world.reads.every(({ from, to }) => to - from <= maxSegments)).toBe(true);
    expect(world.walk("rad-a").at(-1)?.to).toBe(COUNT);
  });

  // One key signs thousands of receipts of a part; the record takes a short list.
  it("records every signing key of a part once", async () => {
    await world.add("rad-a");
    const { recordPart } = world.deps();
    const keys: (readonly string[] | undefined)[] = [];
    await world
      .worker({
        recordPart: async (record) => {
          keys.push(record.proof?.keyIds);
          return recordPart(record);
        },
      })
      .candidates(new Date(SLOT), new AbortController().signal);
    expect(keys).toEqual([[KEY_ID], [KEY_ID], [KEY_ID]]);
  });

  it("continues from its last checked part when it grows", async () => {
    await world.add("rad-a", 3);
    await world.night();
    await world.add("rad-a", COUNT, SLOT + HOUR + 1);
    world.reads = [];
    await world.night(1);
    // One earlier part is repeated as the night's share of old text.
    expect(world.reads.filter(({ from }) => from > 0)).toEqual([
      { id: "rad-a", from: 3, to: 6 },
      { id: "rad-a", from: 6, to: 8 },
    ]);
  });
});

describe("the order of the night", () => {
  it("starts with the longest wait and gives every work a part before a second one", async () => {
    await world.add("rad-a", COUNT, SLOT - HOUR);
    await world.add("rad-b", COUNT, SLOT - 3 * HOUR);
    await world.add("rad-c", 2, SLOT - 2 * HOUR);
    await world.night();
    expect(world.reads.map(({ id, from }) => `${id}:${from}`)).toEqual([
      "rad-b:0",
      "rad-c:0",
      "rad-a:0",
      "rad-b:3",
      "rad-a:3",
      "rad-b:6",
      "rad-a:6",
    ]);
  });

  it("leaves what did not fit in the day visible, with the age of the oldest", async () => {
    await world.add("rad-a", COUNT, SLOT - HOUR);
    await world.add("rad-b", COUNT, SLOT - 2 * HOUR);
    world.beforeRead = () => {
      if (world.reads.length === 1) world.clock = SLOT + DAY;
      return undefined;
    };
    await world.night();
    expect(world.reports.at(-1)).toMatchObject({
      checked: 2,
      waitingParts: 2,
      oldestWaitingMs: DAY + 2 * HOUR,
      unverified: 0,
    });
    expect(world.alarms).toEqual([]);

    // The next night starts where this one stopped.
    world.beforeRead = () => undefined;
    world.reads = [];
    await world.night(1);
    expect(world.reads.filter(({ from }) => from === 3).map(({ id }) => id)).toEqual([
      "rad-b",
      "rad-a",
    ]);
    expect(world.tiles("rad-a").at(-1)).toEqual([6, 8]);
  });

  it("raises an alarm once the oldest part waits more than seven days", async () => {
    const wait = async (signedAt: number) => {
      world = new World();
      await world.add("rad-a", COUNT, signedAt);
      world.beforeRead = () => {
        world.clock = SLOT + DAY;
        return undefined;
      };
      await world.night();
      return world.alarms;
    };
    expect(await wait(SLOT + DAY - 7 * DAY)).toEqual([]);
    expect(await wait(SLOT + DAY - 7 * DAY - 1)).toEqual([
      {
        day: "2026-12-09",
        evidencePackageId: "rad-a",
        problem: "overdue",
        at: { segment: 4, sequence: null, detail: null },
      },
    ]);
  });
});

describe("the repeated reading of old text", () => {
  it("reads every segment again within seven days", async () => {
    for (const id of ["rad-a", "rad-b", "rad-c"]) await world.add(id);
    await world.night();
    const readAt = new Map<string, number>();
    const note = (day: number) => {
      for (const { id, from, to } of world.reads) {
        for (let at = from + 1; at <= to; at += 1) readAt.set(`${id}:${at}`, day);
      }
      world.reads = [];
    };
    note(0);
    for (let day = 1; day <= 21; day += 1) {
      await world.night(day);
      note(day);
      expect(readAt.size).toBe(3 * COUNT);
      expect(day - Math.min(...readAt.values())).toBeLessThan(7);
    }
    expect(world.alarms).toEqual([]);
  });

  it("spreads that reading over the nights", async () => {
    for (const id of ["rad-a", "rad-b", "rad-c"]) await world.add(id);
    await world.night();
    for (let day = 1; day <= 5; day += 1) await world.night(day);
    // 24 segments: a share of 4, read in whole parts of at most 3.
    for (const { repeatedSegments } of world.reports.slice(1)) {
      expect(repeatedSegments).toBeGreaterThanOrEqual(4);
      expect(repeatedSegments).toBeLessThanOrEqual(6);
    }
  });

  it("reads in one night everything left waiting while no worker ran", async () => {
    for (const id of ["rad-a", "rad-b", "rad-c"]) await world.add(id);
    await world.night();
    await world.night(7);
    expect(world.reports.at(-1)).toMatchObject({ repeatedSegments: 3 * COUNT, waitingParts: 0 });
  });

  it.each([1, 3, 4, COUNT])("finds segment %i changed after its first check", async (position) => {
    const work = await world.add("rad-a");
    await world.night();
    swap(work, position);
    for (let day = 1; day <= 7 && world.alarms.length === 0; day += 1) await world.night(day);
    expect(world.alarms).toHaveLength(1);
    expect(world.alarms[0]!.evidencePackageId).toBe("rad-a");
    expect(["unreadable", "overdue", "check_threw"]).not.toContain(world.alarms[0]!.problem);
  });
});

describe("a broken chain", () => {
  it.each(Array.from({ length: COUNT }, (_, index) => index + 1))(
    "is found at segment %i whatever the size of a part",
    async (position) => {
      const found = [];
      for (const maxSegments of [1, 2, 3, 5, COUNT]) {
        world = new World();
        world.maxSegments = maxSegments;
        swap(await world.add("rad-a"), position);
        await world.add("rad-b");
        await world.night();
        expect(world.alarms).toHaveLength(1);
        const [alarm] = world.alarms;
        found.push(`${alarm!.evidencePackageId}:${alarm!.problem}:${alarm!.at?.segment}`);
        // Nothing at or after the break is recorded as checked; the other work is whole.
        expect(world.walk("rad-a").at(-1)?.to ?? 0).toBeLessThan(position);
        expect(world.checks.filter(({ verified }) => !verified)).toHaveLength(1);
        expect(world.walk("rad-b").at(-1)?.to).toBe(COUNT);
        expect(world.reports).toMatchObject([{ broken: 1, unverified: 0 }]);
      }
      expect(new Set(found)).toEqual(new Set([`rad-a:predecessor_mismatch:${position}`]));
    },
  );

  it("raises a receipt that does not name its segment, without checking the part", async () => {
    await world.add("rad-a");
    const { readPart } = world.deps();
    const worker = world.worker({
      readPart: async (...args) => {
        const answer = await readPart(...args);
        return answer.status === "found"
          ? {
              ...answer,
              part: {
                ...answer.part,
                receiptMismatch: { segment: 2, detail: "evidencePackageId" },
              },
            }
          : answer;
      },
    });
    await worker.candidates(new Date(SLOT), new AbortController().signal);
    expect(world.alarms).toMatchObject([
      { problem: "receipt_segment_mismatch", at: { segment: 2, detail: "evidencePackageId" } },
    ]);
    expect(world.walk("rad-a")).toEqual([]);
  });

  it("is not recorded when the check itself threw", async () => {
    await world.add("rad-a");
    const thrower = new Proxy(SERVER_CHAIN_REPLAYERS, {
      get: () => {
        throw new Error("izmisljena greska");
      },
      has: () => {
        throw new Error("izmisljena greska");
      },
    });
    await world
      .worker({ replayers: thrower })
      .candidates(new Date(SLOT), new AbortController().signal);
    expect(world.alarms).toMatchObject([{ problem: "check_threw", at: null }]);
    expect(world.checks).toEqual([]);
  });
});

describe("a night that lists the works more than once", () => {
  it("checks a broken work once", async () => {
    await world.add("rad-a");
    await world.night();
    swap(await world.add("rad-b", COUNT, SLOT + 2 * HOUR), 1);
    world.reads = [];
    await world.night(1);
    expect(world.reads.map(({ id }) => id)).toContain("rad-a");
    expect(world.reads.filter(({ id }) => id === "rad-b")).toHaveLength(1);
    expect(world.alarms).toHaveLength(1);
    expect(world.reports.at(-1)).toMatchObject({ broken: 1 });
  });

  it("refuses a list that names a work twice", async () => {
    await world.add("rad-a");
    const { listNext } = world.deps();
    const worker = world.worker({
      listNext: async (after, limit) => (await listNext(after, limit)).flatMap((w) => [w, w]),
    });
    await expect(
      worker.candidates(new Date(SLOT), new AbortController().signal),
    ).rejects.toMatchObject({ code: "works_malformed" });
    expect(world.checks).toEqual([]);
  });
});

describe("a part that could not be checked", () => {
  const signal = () => new AbortController().signal;

  it("without its saved text, or with another one, is unverified and never broken", async () => {
    await world.add("rad-a", 3);
    await world.add("rad-b", 3);
    await world.night();
    await world.add("rad-a", COUNT, SLOT + 2 * HOUR);
    await world.add("rad-b", COUNT, SLOT + 2 * HOUR);
    world.starts.delete("rad-a:3");
    world.starts.set("rad-b:3", '{"type":"doc"}');
    await world.night(1);
    expect(world.alarms).toHaveLength(2);
    expect(world.alarms).toEqual(
      expect.arrayContaining(
        [
          ["rad-a", "start_unavailable"],
          ["rad-b", "start_document_invalid"],
        ].map(([evidencePackageId, detail]) => ({
          day: "2026-12-10",
          evidencePackageId,
          problem: "unreadable",
          at: { segment: 4, sequence: null, detail },
        })),
      ),
    );
    expect(world.checks.every(({ verified }) => verified)).toBe(true);
    expect(world.walk("rad-a").at(-1)?.to).toBe(3);
    expect(world.reports.at(-1)).toMatchObject({ broken: 0, unverified: 2 });
  });

  it("waits out an outage of the storage while the other works are checked", async () => {
    await world.add("rad-a");
    await world.add("rad-b");
    let isOut = true;
    world.beforeRead = (id) =>
      isOut && id === "rad-a"
        ? { status: "unavailable", reason: "storage_not_answering" }
        : undefined;
    const worker = world.worker();
    await expect(worker.candidates(new Date(SLOT), signal())).rejects.toThrow("chain_unavailable");
    expect(world.walk("rad-b").at(-1)?.to).toBe(COUNT);
    expect(world.alarms).toEqual([]);
    expect(world.reports).toEqual([]);

    isOut = false;
    world.clock += HOUR;
    await worker.candidates(new Date(SLOT), signal());
    expect(world.walk("rad-a").at(-1)?.to).toBe(COUNT);
    expect(world.alarms).toEqual([]);
    expect(world.reports).toMatchObject([{ checked: 6, unverified: 0 }]);
  });

  it("is raised as unverified when the outage outlasts the day", async () => {
    await world.add("rad-a");
    world.beforeRead = () => ({ status: "unavailable", reason: "storage_not_answering" });
    const worker = world.worker();
    await expect(worker.candidates(new Date(SLOT), signal())).rejects.toThrow("chain_unavailable");
    world.clock = SLOT + DAY;
    await worker.candidates(new Date(SLOT), signal());
    expect(world.alarms).toMatchObject([
      { problem: "unreadable", at: { segment: 1, detail: "storage_not_answering" } },
    ]);
    expect(world.reports).toMatchObject([{ checked: 0, broken: 0, unverified: 1 }]);
    expect(world.reports[0]!.oldestWaitingMs).toBe(DAY + HOUR);
  });

  it.each(["throws", "unavailable", "not_found"])(
    "is not counted when its record cannot be written (%s)",
    async (answer) => {
      await world.add("rad-a", 2);
      const worker = world.worker({
        recordPart: async () => {
          if (answer === "throws") throw new Error("izmisljena greska");
          return answer;
        },
      });
      for (let reading = 1; reading <= 2; reading += 1) {
        await expect(worker.candidates(new Date(SLOT), signal())).rejects.toThrow(
          "chain_unavailable",
        );
      }
      await worker.candidates(new Date(SLOT), signal());
      expect(world.alarms).toMatchObject([
        { problem: "unreadable", at: { segment: 1, detail: "not_recorded" } },
      ]);
      expect(world.reports).toMatchObject([{ checked: 0, unverified: 1 }]);
    },
  );

  it("is not checked again the same night while a segment waits for its receipt", async () => {
    await world.add("rad-a", 2);
    const { readPart } = world.deps();
    const worker = world.worker({
      readPart: async (...args) => {
        const answer = await readPart(...args);
        return answer.status === "found"
          ? { ...answer, part: { ...answer.part, reachesEnd: true, pendingSegments: 1 } }
          : answer;
      },
    });
    await worker.candidates(new Date(SLOT), signal());
    expect(world.tiles("rad-a")).toEqual([[0, 2]]);
    expect(world.reads).toHaveLength(1);
    expect(world.reports).toMatchObject([{ checked: 1, pendingSegments: 1, unverified: 0 }]);
  });

  it("is not checked while its first segment waits for its receipt", async () => {
    await world.add("rad-a", 2);
    const { readPart } = world.deps();
    const worker = world.worker({
      readPart: async (...args) => {
        const answer = await readPart(...args);
        return answer.status === "found"
          ? {
              ...answer,
              part: {
                ...answer.part,
                segments: [],
                receipts: [],
                last: null,
                reachesEnd: true,
                pendingSegments: 2,
              },
            }
          : answer;
      },
    });
    await worker.candidates(new Date(SLOT), signal());
    expect(world.checks).toEqual([]);
    expect(world.alarms).toEqual([]);
    expect(world.reports).toMatchObject([
      { checked: 0, checkedSegments: 0, pendingSegments: 2, broken: 0, unverified: 0 },
    ]);
  });

  it.each([
    ["mismatch", "start_document_invalid"],
    ["not_found", "not_recorded"],
  ] as const)("is not recorded when saving its text answers %s", async (saved, detail) => {
    await world.add("rad-a", 3);
    const worker = world.worker({ saveStart: async () => saved });
    for (let reading = 0; reading < 3 && world.reports.length === 0; reading += 1) {
      await worker.candidates(new Date(SLOT), signal()).catch(() => undefined);
    }
    expect(world.checks).toEqual([]);
    expect(world.alarms).toMatchObject([{ problem: "unreadable", at: { detail } }]);
    expect(world.reports.at(-1)).toMatchObject({ checked: 0, broken: 0, unverified: 1 });
  });

  it("counts a work removed in the meantime as gone", async () => {
    await world.add("rad-a");
    world.beforeRead = () => {
      world.works.delete("rad-a");
      return undefined;
    };
    await world.night();
    expect(world.alarms).toEqual([]);
    expect(world.reports).toMatchObject([{ checked: 0, gone: 1, unverified: 0 }]);
  });

  it("is refused when the reader's answer does not fit what was asked", async () => {
    await world.add("rad-a");
    const { readPart } = world.deps();
    const worker = world.worker({
      readPart: async (id, from, atMost, abort) => {
        const answer = await readPart(id, from, atMost, abort);
        return answer.status === "found"
          ? { ...answer, part: { ...answer.part, receipts: answer.part.receipts.slice(1) } }
          : answer;
      },
    });
    await worker.candidates(new Date(SLOT), signal()).catch(() => undefined);
    expect(world.checks).toEqual([]);
    expect(world.alarms).toMatchObject([{ problem: "unreadable", at: { detail: "malformed" } }]);
  });
});

describe("an interrupted night", () => {
  it("repeats at most one part in a new process", async () => {
    await world.add("rad-a");
    const stop = new AbortController();
    world.beforeRead = (_id, from) => {
      if (from === 6) stop.abort();
      return undefined;
    };
    await expect(world.night(0, stop.signal)).rejects.toThrow("aborted");
    expect(world.tiles("rad-a")).toEqual([
      [0, 3],
      [3, 6],
    ]);
    world.beforeRead = () => undefined;
    world.reads = [];
    await world.night();
    expect(world.reads).toEqual([{ id: "rad-a", from: 6, to: 8 }]);
    expect(world.alarms).toEqual([]);
  });

  it("gives the same answer when two workers run at once", async () => {
    await world.add("rad-a");
    swap(await world.add("rad-b"), 5);
    await Promise.all([world.night(), world.night()]);
    expect(world.walk("rad-a").at(-1)?.to).toBe(COUNT);
    expect(world.walk("rad-b").at(-1)?.to).toBe(3);
    expect(new Set(world.alarms.map((a) => `${a.evidencePackageId}:${a.at?.segment}`))).toEqual(
      new Set(["rad-b:5"]),
    );
  });

  it("does nothing for a day already over that this process never began", async () => {
    await world.add("rad-a");
    world.clock = SLOT + DAY;
    expect(await world.worker().candidates(new Date(SLOT), new AbortController().signal)).toBe(0);
    expect(world.reads).toEqual([]);
    expect(world.reports).toEqual([]);
  });

  it.each([
    ["works_unavailable", { listNext: async () => Promise.reject(new Error("izmisljena")) }],
    ["works_malformed", { listNext: async () => [{ evidencePackageId: "Rad A" }] as never }],
    [
      "keys_unavailable",
      { readPart: async () => ({ status: "unavailable", reason: "keys_unavailable" }) as const },
    ],
  ])("stops without an alarm on %s", async (code, over) => {
    await world.add("rad-a");
    await expect(
      world
        .worker(over as Partial<NightlyPartCheckDeps>)
        .candidates(new Date(SLOT), new AbortController().signal),
    ).rejects.toThrow(code);
    expect(world.alarms).toEqual([]);
    expect(world.reports).toEqual([]);
  });
});

describe("the log lines of the check by parts", () => {
  const summary: NightlyPartSummary = {
    day: "2026-12-09",
    checked: 2,
    checkedSegments: 5,
    repeatedSegments: 1,
    broken: 0,
    gone: 0,
    unverified: 0,
    pendingSegments: 0,
    waitingParts: 0,
    oldestWaitingMs: null,
  };
  it.each([
    ["info", {}],
    ["warn", { waitingParts: 1, oldestWaitingMs: 5 }],
    ["warn", { pendingSegments: 1 }],
    ["error", { unverified: 1 }],
    ["error", { broken: 1, waitingParts: 1 }],
  ])("are %s for %j", (level, over) => {
    const lines: unknown[][] = [];
    const sinks = nightlyPartCheckLogSinks((...line) => lines.push(line));
    sinks.report({ ...summary, ...over });
    expect(lines).toEqual([[level, expect.any(String), { ...summary, ...over }]]);
  });
});
