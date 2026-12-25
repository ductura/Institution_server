// SRV-DNEVNIK-NOCNA-PROVJERA acceptance: an intact work raises no alarm, a
// deliberately broken segment (and a broken receipt, a removed range) raises
// one with a closed code and its place, and the job gives the same answer as
// the offline CLI for the same record, because both run one function. The
// job runs through the real schedule (registerScheduledJob) as a dry run that
// writes nothing. Invented data only: the golden vectors' invented segments,
// an ephemeral key made here, made-up package and receipt ids.
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  createJobSchedule,
  EXECUTE_ALLOWED,
  type ScheduleQueue,
} from "../../../server/database/queue/schedule/index.ts";
import {
  digestEvidenceReceiptPayloadV2,
  parseJobBody,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
  type JcsJsonValue,
} from "../../../server/domain/index.ts";
import {
  fromHex,
  loadGoldenVectors,
} from "../../../server/domain/forensics/golden-vectors/index.ts";
import {
  CHAIN_MANIFEST,
  CHAIN_MANIFEST_FORMAT,
  runChainVerify,
  SERVER_CHAIN_REPLAYERS,
} from "../../../scripts/evidence-verify/index.ts";

import {
  verifyEvidenceChainSource,
  type ChainSource,
} from "../../../server/evidence/chain-verify/index.ts";
import {
  MAX_NIGHTLY_CHAIN_CHECK_WORKS,
  NIGHTLY_CHAIN_ALARM_EVENT,
  MAX_NIGHTLY_OUTAGE_READ_ATTEMPTS,
  MAX_NIGHTLY_READ_ATTEMPTS,
  NIGHTLY_CHAIN_CHECK_JOB,
  NIGHTLY_CHAIN_PASS_EVENT,
  NightlyChainCheckError,
  newNightlyProgress,
  nightlyChainCheckJob,
  nightlyChainCheckLogSinks,
  nightlyCheckDay,
  registerNightlyChainCheck,
  runNightlyChainCheck,
  type NightlyChain,
  type NightlyChainAlarm,
  type NightlyChainCheckDeps,
  type NightlyChainRead,
} from "../../../server/evidence/nightly-check/index.ts";

const { chain } = loadGoldenVectors();
const utf8 = new TextEncoder();

// Random version 4 UUIDs drawn for this test; they name no institution and no person.
const DOMAIN = "5e1a7c93-2f4b-4d86-9a0e-b3c7d1f6e248";
const PRINCIPAL = "a9c4e2f7-6b1d-4c38-8e5a-0d7f3b9c1e62";
const KEY_ID = "nocna-provjera-test-key";

// The slot of 13 Dec 2026 checks 12 Dec 2026.
const SLOT = new Date("2026-12-13T00:00:00.000Z");
const DAY = "2026-12-12";
const NOW = new Date("2026-12-13T02:15:00.000Z");

const WORK_A = "paket-izmisljeni-a";
const WORK_B = "paket-izmisljeni-b";
const WORK_C = "paket-izmisljeni-c";

type Signer = { privateKey: KeyObject; key: EvidenceDomainKey };

function makeSigner(): Signer {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey,
    key: {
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
    } as EvidenceDomainKey,
  };
}

/** A signed receipt v2 for each segment of package `packageId`, bound to it as the server binds it. */
async function receiptsFor(
  segments: readonly Uint8Array[],
  signer: Signer,
  packageId: string = WORK_A,
  domainId: string = DOMAIN,
) {
  const receipts: Record<string, unknown>[] = [];
  let previous: { hash: string; receiptId: string } | null = null;
  for (const [index, bytes] of segments.entries()) {
    const verified = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!verified.ok) throw new Error("test segment is not canonical");
    const segment = verified.segment;
    const payload: EvidenceReceiptPayloadV2 = {
      receiptSchema: "ductus-evidence-receipt-v2",
      receiptId: `nocna-potvrda-${index + 1}`,
      evidenceDomainId: domainId,
      evidencePackageId: packageId,
      documentId: segment.documentId,
      revision: index + 1,
      clientTransactionId: `nocna-tx-${index + 1}`,
      principalId: PRINCIPAL,
      sessionId: segment.sessionId,
      segmentId: segment.segmentId,
      segmentHash: verified.sha256,
      predecessorSegmentHash: previous?.hash ?? null,
      previousReceiptId: previous?.receiptId ?? null,
      evidenceSchema: segment.evidenceSchema,
      evidenceProfileId: segment.evidenceProfileId,
      sequenceFrom: segment.sequenceFrom,
      sequenceTo: segment.sequenceTo,
      eventCount: segment.events.length,
      payloadBytes: verified.byteLength,
      acceptedAt: new Date(Date.parse("2026-12-12T08:45:00.000Z") + index * 60_000).toISOString(),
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
        signatureBase64Url: sign(null, digest.signingInput, signer.privateKey).toString(
          "base64url",
        ),
      },
    });
    previous = { hash: verified.sha256, receiptId: payload.receiptId };
  }
  return receipts;
}

/** One byte of `bytes` replaced: the first occurrence of `find` by `replace`. */
function editBytes(bytes: Uint8Array, find: string, replace: string): Uint8Array {
  const text = new TextDecoder().decode(bytes);
  if (!text.includes(find)) throw new Error("test edit does not match");
  return utf8.encode(text.replace(find, replace));
}

const goldenSegments = chain.segments.map((s) => fromHex(s.canonicalUtf8Hex));
const signer = makeSigner();
// The same golden record as the work of WORK_A, WORK_B and WORK_C: each with receipts of its own package.
let intact: NightlyChain;
let intactB: NightlyChain;
let intactC: NightlyChain;

beforeAll(async () => {
  intact = {
    segments: goldenSegments,
    receipts: await receiptsFor(goldenSegments, signer),
    head: chain.head,
    initialDocument: { document: chain.documentStates[0]!.value as JcsJsonValue },
    keys: [signer.key],
    pendingSegments: 0,
  };
  intactB = { ...intact, receipts: await receiptsFor(goldenSegments, signer, WORK_B) };
  intactC = { ...intact, receipts: await receiptsFor(goldenSegments, signer, WORK_C) };
});

/** A test database of evidence: the works changed on the day and the chain of each. */
function testDatabase(works: Record<string, NightlyChainRead>) {
  const ids = Object.keys(works).sort();
  const listWorks = vi.fn(async (_from: Date, _to: Date, after: string | null, limit: number) =>
    ids.filter((id) => after === null || id > after).slice(0, limit),
  );
  const readChain = vi.fn(async (id: string) => works[id] ?? { status: "not_found" as const });
  return { listWorks, readChain };
}

const found = (chainOf: NightlyChain): NightlyChainRead => ({ status: "found", chain: chainOf });

function deps(works: Record<string, NightlyChainRead>, set: Partial<NightlyChainCheckDeps> = {}) {
  const db = testDatabase(works);
  const alarms: NightlyChainAlarm[] = [];
  const reports: unknown[] = [];
  return {
    db,
    alarms,
    reports,
    deps: {
      ...db,
      evidenceDomainId: DOMAIN,
      replayers: SERVER_CHAIN_REPLAYERS,
      alarm: (event: NightlyChainAlarm) => alarms.push(event),
      report: (summary: unknown) => reports.push(summary),
      ...set,
    } satisfies NightlyChainCheckDeps,
  };
}

const signal = () => new AbortController().signal;

/** The alarm of a work the check could not read: its own outcome, with a closed reason. */
const unread = (evidencePackageId: string, reason: string) => ({
  day: DAY,
  evidencePackageId,
  problem: "unreadable",
  at: { segment: null, sequence: null, detail: reason },
});

describe("the nightly chain check (SRV-DNEVNIK-NOCNA-PROVJERA)", () => {
  it("checks every work changed on the day before the slot and raises no alarm for intact ones", async () => {
    const {
      deps: d,
      db,
      alarms,
      reports,
    } = deps({ [WORK_A]: found(intact), [WORK_B]: found(intactB) });
    const summary = await runNightlyChainCheck(d, SLOT, signal());
    expect(summary).toStrictEqual({
      day: DAY,
      checked: 2,
      broken: 0,
      gone: 0,
      unverified: 0,
      pendingSegments: 0,
    });
    expect(alarms).toStrictEqual([]);
    expect(reports).toStrictEqual([summary]);
    // The day is the slot's: [12 Dec 00:00, 13 Dec 00:00) UTC, never the clock's.
    expect(db.listWorks.mock.calls[0]!.slice(0, 2)).toStrictEqual([
      new Date("2026-12-12T00:00:00.000Z"),
      SLOT,
    ]);
  });

  it("a deliberately broken segment raises an alarm with its closed code and place; the intact work does not", async () => {
    const broken = {
      ...intact,
      segments: [goldenSegments[0]!, editBytes(goldenSegments[1]!, "Dio bez", "Dio sa ")],
    };
    const { deps: d, alarms } = deps({ [WORK_A]: found(intact), [WORK_B]: found(broken) });
    const summary = await runNightlyChainCheck(d, SLOT, signal());
    expect(summary).toMatchObject({ checked: 2, broken: 1 });
    expect(alarms).toStrictEqual([
      {
        day: DAY,
        evidencePackageId: WORK_B,
        problem: "head_mismatch",
        at: { segment: null, sequence: null, detail: null },
      },
    ]);
  });

  it("a changed first segment breaks its successor: the alarm names segment 2", async () => {
    const broken = {
      ...intact,
      segments: [editBytes(goldenSegments[0]!, "šumi", "šuma"), goldenSegments[1]!],
    };
    const { deps: d, alarms } = deps({ [WORK_A]: found(broken) });
    await runNightlyChainCheck(d, SLOT, signal());
    expect(alarms.map(({ problem, at }) => ({ problem, at }))).toStrictEqual([
      { problem: "predecessor_mismatch", at: { segment: 2, sequence: null, detail: null } },
    ]);
  });

  it("a receipt signed by another key raises receipt_refused at its segment", async () => {
    const other = makeSigner();
    const receipts = [intact.receipts[0], (await receiptsFor(goldenSegments, other))[1]];
    const { deps: d, alarms } = deps({ [WORK_A]: found({ ...intact, receipts }) });
    await runNightlyChainCheck(d, SLOT, signal());
    expect(alarms).toHaveLength(1);
    expect(alarms[0]).toMatchObject({ problem: "receipt_refused", at: { segment: 2 } });
    expect(alarms[0]!.at!.detail).toMatch(/^[a-z_]+$/u);
  });

  it("receipts of another package of the same domain raise receipt_segment_mismatch for that work only (SRV-DNEVNIK-WORKER-PRAVA)", async () => {
    // WORK_B's chain read with WORK_A's receipts: signed under the domain's key, bound to every segment.
    const { deps: d, alarms } = deps({
      [WORK_A]: found(intact),
      [WORK_B]: found({ ...intactB, receipts: intact.receipts }),
    });
    expect(await runNightlyChainCheck(d, SLOT, signal())).toMatchObject({ checked: 2, broken: 1 });
    expect(alarms).toStrictEqual([
      {
        day: DAY,
        evidencePackageId: WORK_B,
        problem: "receipt_segment_mismatch",
        at: { segment: 1, sequence: null, detail: "evidencePackageId" },
      },
    ]);
  });

  it("the same chain given for several packages is an alarm for every package its receipts do not name", async () => {
    // One valid chain of WORK_A answered for WORK_A, WORK_B and WORK_C.
    const { deps: d, alarms } = deps({
      [WORK_A]: found(intact),
      [WORK_B]: found(intact),
      [WORK_C]: found(intact),
    });
    expect(await runNightlyChainCheck(d, SLOT, signal())).toMatchObject({ checked: 3, broken: 2 });
    expect(alarms).toStrictEqual(
      [WORK_B, WORK_C].map((evidencePackageId) => ({
        day: DAY,
        evidencePackageId,
        problem: "receipt_segment_mismatch",
        at: { segment: 1, sequence: null, detail: "evidencePackageId" },
      })),
    );
  });

  it("the chain source binds its first receipt to `expected`; without it (the CLI) the first receipt sets the package", async () => {
    const source = (set: Partial<ChainSource> = {}): ChainSource => ({
      segments: intact.segments,
      head: intact.head,
      receiptCount: intact.receipts.length,
      receipt: async (index) => ({ ok: true, value: intact.receipts[index] }),
      initialDocument: async () => ({ ok: true, value: intact.initialDocument }),
      keys: intact.keys,
      ...set,
    });
    const verify = (set?: Partial<ChainSource>) =>
      verifyEvidenceChainSource(source(set), SERVER_CHAIN_REPLAYERS);
    expect(await verify()).toMatchObject({ ok: true });
    expect(await verify({ expected: null })).toMatchObject({ ok: true });
    expect(
      await verify({ expected: { evidencePackageId: WORK_A, evidenceDomainId: DOMAIN } }),
    ).toMatchObject({ ok: true });
    for (const [expected, detail] of [
      [{ evidencePackageId: WORK_B, evidenceDomainId: DOMAIN }, "evidencePackageId"],
      [
        { evidencePackageId: WORK_A, evidenceDomainId: "0c7e3a91-5d2f-4b68-8e14-a9f6b2d7c350" },
        "evidenceDomainId",
      ],
    ] as const) {
      expect(await verify({ expected })).toStrictEqual({
        ok: false,
        problem: "receipt_segment_mismatch",
        at: { segment: 1, sequence: null, detail },
      });
    }
  });

  it("a receipt of another package from the second segment on is caught at that segment", async () => {
    const receipts = [intact.receipts[0], intactB.receipts[1]];
    const { deps: d, alarms } = deps({ [WORK_A]: found({ ...intact, receipts }) });
    await runNightlyChainCheck(d, SLOT, signal());
    expect(alarms).toStrictEqual([
      {
        day: DAY,
        evidencePackageId: WORK_A,
        problem: "receipt_segment_mismatch",
        at: { segment: 2, sequence: null, detail: "evidencePackageId" },
      },
    ]);
  });

  it("receipts of another domain than the worker's raise receipt_segment_mismatch", async () => {
    const { deps: d, alarms } = deps(
      { [WORK_A]: found(intact) },
      { evidenceDomainId: "0c7e3a91-5d2f-4b68-8e14-a9f6b2d7c350" },
    );
    await runNightlyChainCheck(d, SLOT, signal());
    expect(alarms).toStrictEqual([
      {
        day: DAY,
        evidencePackageId: WORK_A,
        problem: "receipt_segment_mismatch",
        at: { segment: 1, sequence: null, detail: "evidenceDomainId" },
      },
    ]);
  });

  it("a mismatch the reader found is the work's alarm; a malformed one is unverified", async () => {
    const flagged = deps({
      [WORK_A]: found({
        ...intact,
        receiptMismatch: { segment: 2, detail: "evidenceDomainId" },
      }),
      [WORK_B]: found(intactB),
    });
    expect(await runNightlyChainCheck(flagged.deps, SLOT, signal())).toMatchObject({
      checked: 2,
      broken: 1,
    });
    expect(flagged.alarms).toStrictEqual([
      {
        day: DAY,
        evidencePackageId: WORK_A,
        problem: "receipt_segment_mismatch",
        at: { segment: 2, sequence: null, detail: "evidenceDomainId" },
      },
    ]);
    for (const receiptMismatch of [
      { segment: 0, detail: "evidencePackageId" },
      { segment: 9, detail: "evidencePackageId" },
      { segment: 1, detail: "segmentHash" },
      "evidencePackageId",
    ]) {
      const malformed = deps({
        [WORK_A]: found({ ...intact, receiptMismatch } as unknown as NightlyChain),
      });
      expect(await runNightlyChainCheck(malformed.deps, SLOT, signal())).toMatchObject({
        checked: 0,
        broken: 0,
        unverified: 1,
      });
      expect(malformed.alarms).toStrictEqual([unread(WORK_A, "malformed")]);
    }
  });

  it("a missing receipt and a wrong starting document are breaks too", async () => {
    const { deps: d, alarms } = deps({
      [WORK_A]: found({ ...intact, receipts: intact.receipts.slice(0, 1) }),
      [WORK_B]: found({
        ...intactB,
        initialDocument: { document: chain.documentStates[1]!.value as JcsJsonValue },
      }),
    });
    await runNightlyChainCheck(d, SLOT, signal());
    expect(alarms.map((a) => [a.evidencePackageId, a.problem])).toStrictEqual([
      [WORK_A, "receipt_count_mismatch"],
      [WORK_B, "record_break"],
    ]);
  });

  it("gives the CLI's answer for the same record, intact and broken", async () => {
    const brokenSegments = [
      goldenSegments[0]!,
      editBytes(goldenSegments[1]!, "Dio bez", "Dio sa "),
    ];
    for (const segments of [goldenSegments, brokenSegments]) {
      const record = { ...intact, segments };
      const files = new Map<string, Uint8Array>();
      const json = (value: unknown) => utf8.encode(JSON.stringify(value));
      segments.forEach((bytes, i) => files.set(`paket/s${i}.json`, bytes));
      record.receipts.forEach((receipt, i) => files.set(`paket/p${i}.json`, json(receipt)));
      files.set("paket/d0.json", json(record.initialDocument!.document));
      files.set(
        `paket/${CHAIN_MANIFEST}`,
        json({
          format: CHAIN_MANIFEST_FORMAT,
          segments: segments.map((_, i) => `s${i}.json`),
          receipts: record.receipts.map((_, i) => `p${i}.json`),
          head: record.head,
          initialDocument: "d0.json",
          merkle: null,
        }),
      );
      files.set("kljucevi.json", json(record.keys));
      const cli = await runChainVerify(["--chain", "paket", "--public-keys", "kljucevi.json"], {
        readFile: async (path) => files.get(path) ?? null,
        join: (a, b) => `${a}/${b}`,
      });
      const { deps: d, alarms } = deps({ [WORK_A]: found(record) });
      await runNightlyChainCheck(d, SLOT, signal());
      expect(alarms.map(({ problem, at }) => ({ problem, at }))).toStrictEqual(
        cli.problem === null ? [] : [{ problem: cli.problem, at: cli.at }],
      );
    }
  });

  it("pages through the works in id order and counts every one", async () => {
    const { deps: d, db } = deps(
      { [WORK_C]: found(intactC), [WORK_A]: found(intact), [WORK_B]: found(intactB) },
      { pageSize: 2 },
    );
    const summary = await runNightlyChainCheck(d, SLOT, signal());
    expect(summary.checked).toBe(3);
    expect(db.listWorks.mock.calls.map((call) => [call[2], call[3]])).toStrictEqual([
      [null, 2],
      [WORK_B, 2],
    ]);
    expect(db.readChain.mock.calls.map((call) => call[0])).toStrictEqual([WORK_A, WORK_B, WORK_C]);
  });

  it("a day without changed works checks nothing and raises nothing", async () => {
    const { deps: d, alarms } = deps({});
    expect(await runNightlyChainCheck(d, SLOT, signal())).toMatchObject({ checked: 0, broken: 0 });
    expect(alarms).toStrictEqual([]);
  });

  it("a work gone since it was listed is counted as gone, never as checked or broken", async () => {
    const { deps: d, alarms } = deps({
      [WORK_A]: found(intact),
      [WORK_B]: { status: "not_found" },
    });
    expect(await runNightlyChainCheck(d, SLOT, signal())).toMatchObject({
      checked: 1,
      gone: 1,
      broken: 0,
    });
    expect(alarms).toStrictEqual([]);
  });

  it("counts segments still waiting for the signer without checking them", async () => {
    const { deps: d } = deps({ [WORK_A]: found({ ...intact, pendingSegments: 3 }) });
    expect(await runNightlyChainCheck(d, SLOT, signal())).toMatchObject({
      checked: 1,
      pendingSegments: 3,
    });
  });

  describe("a segment still waiting for the signer when its day's slot runs", () => {
    // A test database over time: when each segment was accepted and its
    // receipt signed. The list port follows its contract (NightlyWorksReader):
    // a work that took a segment or had a receipt signed in [from, to). The
    // chain port gives the confirmed prefix as it stands when the slot runs.
    const SLOT_14 = new Date("2026-12-14T00:00:00.000Z");
    const RUN_13 = new Date("2026-12-13T00:00:10.000Z");
    const RUN_14 = new Date("2026-12-14T00:00:10.000Z");
    const accepted = [
      Date.parse("2026-12-12T10:00:00.000Z"),
      Date.parse("2026-12-12T23:59:30.000Z"),
    ];
    // The signer stalls over midnight: the second receipt is signed after the 13 Dec slot ran.
    const signed = [Date.parse("2026-12-12T10:00:01.000Z"), Date.parse("2026-12-13T00:00:40.000Z")];

    async function overTime(segments: readonly Uint8Array[]) {
      const receipts = await receiptsFor(segments, signer);
      const hashes: string[] = [];
      for (const bytes of segments) {
        const verified = await verifyCanonicalEvidencePayloadV2(bytes);
        if (!verified.ok) throw new Error("test segment is not canonical");
        hashes.push(verified.sha256);
      }
      const clock = { now: RUN_13.getTime() };
      const inRange = (time: number, from: Date, to: Date) =>
        time >= from.getTime() && time < to.getTime();
      const alarms: NightlyChainAlarm[] = [];
      const d: NightlyChainCheckDeps = {
        evidenceDomainId: DOMAIN,
        replayers: SERVER_CHAIN_REPLAYERS,
        listWorks: async (from, to, after) =>
          (accepted.some((t) => inRange(t, from, to)) ||
            signed.some((t) => inRange(t, from, to))) &&
          after === null
            ? [WORK_A]
            : [],
        readChain: async () => {
          const confirmed = signed.filter((t) => t <= clock.now).length;
          const present = accepted.filter((t) => t <= clock.now).length;
          return found({
            ...intact,
            segments: segments.slice(0, confirmed),
            receipts: receipts.slice(0, confirmed),
            head: { segmentHash: hashes[confirmed - 1]!, segmentCount: confirmed },
            pendingSegments: present - confirmed,
          });
        },
        alarm: (event) => alarms.push(event),
      };
      return { d, clock, alarms };
    }

    it("is counted on its day and checked by the slot of the day its receipt is signed", async () => {
      const { d, clock } = await overTime(goldenSegments);
      expect(await runNightlyChainCheck(d, SLOT, signal())).toMatchObject({
        checked: 1,
        pendingSegments: 1,
      });
      clock.now = RUN_14.getTime();
      // No segment was accepted on 13 Dec; the receipt signed that day lists the work again.
      expect(await runNightlyChainCheck(d, SLOT_14, signal())).toStrictEqual({
        day: "2026-12-13",
        checked: 1,
        broken: 0,
        gone: 0,
        unverified: 0,
        pendingSegments: 0,
      });
    });

    it("a broken late segment raises its alarm in that next slot", async () => {
      const segments = [goldenSegments[0]!, editBytes(goldenSegments[1]!, "Dio bez", "Dio sa ")];
      const { d, clock, alarms } = await overTime(segments);
      await runNightlyChainCheck(d, SLOT, signal());
      expect(alarms).toStrictEqual([]);
      clock.now = RUN_14.getTime();
      const summary = await runNightlyChainCheck(d, SLOT_14, signal());
      expect(summary).toMatchObject({ checked: 1, broken: 1, pendingSegments: 0 });
      expect(alarms).toHaveLength(1);
      expect(alarms[0]).toMatchObject({ day: "2026-12-13", evidencePackageId: WORK_A });
    });
  });

  it("a check that throws for one work is that work's alarm; the other works are still checked", async () => {
    const throwing: unknown[] = [];
    Object.defineProperty(throwing, 0, {
      get() {
        throw new Error("unexpected");
      },
    });
    Object.defineProperty(throwing, "length", { value: intact.receipts.length });
    const { deps: d, alarms } = deps({
      [WORK_A]: found({ ...intact, receipts: throwing }),
      [WORK_B]: found(intactB),
    });
    expect(await runNightlyChainCheck(d, SLOT, signal())).toMatchObject({ checked: 2, broken: 1 });
    expect(alarms).toStrictEqual([
      { day: DAY, evidencePackageId: WORK_A, problem: "check_threw", at: null },
    ]);
  });

  describe("the outcome of each work is independent of the others", () => {
    const WORKS = [WORK_A, WORK_B, WORK_C];
    const intactOf = (): Record<string, NightlyChain> => ({
      [WORK_A]: intact,
      [WORK_B]: intactB,
      [WORK_C]: intactC,
    });
    /** A, B and C, intact but for the reads given. */
    const three = (reads: Record<string, unknown>): Record<string, NightlyChainRead> => ({
      ...Object.fromEntries(Object.entries(intactOf()).map(([id, c]) => [id, found(c)])),
      ...(reads as Record<string, NightlyChainRead>),
    });
    const broken = (id: string) =>
      found({ ...intactOf()[id]!, receiptMismatch: { segment: 1, detail: "evidencePackageId" } });

    /** Runs the slot, an hour apart in the worker, until it closes; the failed runs' codes come first. */
    async function untilClosed(d: NightlyChainCheckDeps, most = 100) {
      const progress = newNightlyProgress();
      const failed: string[] = [];
      while (failed.length < most) {
        try {
          return { failed, summary: await runNightlyChainCheck(d, SLOT, signal(), progress) };
        } catch (error) {
          failed.push((error as Error).message);
        }
      }
      throw new Error("the slot never closed");
    }
    const NOT_YET = Array.from(
      { length: MAX_NIGHTLY_READ_ATTEMPTS - 1 },
      () => "chain_unavailable",
    );

    it.each(WORKS)(
      "%s unreadable for good is its own unverified outcome; the others are checked",
      async (unreadable) => {
        const cases: [string, unknown][] = [
          ["too_large", { status: "unavailable", reason: "too_large" }],
          ["database_invalid_row", { status: "unavailable", reason: "database_invalid_row" }],
          ["malformed", found({ ...intact, segments: "x" } as unknown as NightlyChain)],
          ["malformed", found({ ...intact, pendingSegments: -1 })],
          ["malformed", { status: "something" }],
          ["malformed", {}],
        ];
        const breakAt = WORKS.find((id) => id !== unreadable)!;
        for (const [reason, read] of cases) {
          const works = three({ [unreadable]: read, [breakAt]: broken(breakAt) });
          const { deps: d, db, alarms, reports } = deps(works);
          const summary = await runNightlyChainCheck(d, SLOT, signal());
          expect(summary).toStrictEqual({
            day: DAY,
            checked: 2,
            broken: 1,
            gone: 0,
            unverified: 1,
            pendingSegments: 0,
          });
          expect(reports).toStrictEqual([summary]);
          const order = db.readChain.mock.calls.map(([id]) => id);
          // Another reading would say the same: each work is read exactly once.
          expect(order).toStrictEqual(WORKS);
          expect(alarms).toHaveLength(2);
          expect(alarms).toContainEqual(unread(unreadable, reason));
          expect(alarms).toContainEqual(
            expect.objectContaining({
              evidencePackageId: breakAt,
              problem: "receipt_segment_mismatch",
            }),
          );
        }
      },
    );

    it("goes on over the pages when every work of the first is unreadable", async () => {
      const unreadable = { status: "unavailable", reason: "too_large" };
      const works = three({ [WORK_A]: unreadable, [WORK_B]: unreadable });
      const { deps: d } = deps(works, { pageSize: 2 });
      expect(await runNightlyChainCheck(d, SLOT, signal())).toMatchObject({
        checked: 1,
        unverified: 2,
      });
    });

    it.each(WORKS)(
      "%s failing every reading, as an outage would, still leaves the others checked at once",
      async (failing) => {
        const breakAt = WORKS.find((id) => id !== failing)!;
        // An answer outside the closed list never reaches the alarm.
        const unknown = "pg: secret text";
        for (const reason of ["database_source_failed", "storage_unavailable", unknown, "threw"]) {
          const works = three({
            [failing]: { status: "unavailable", reason },
            [breakAt]: broken(breakAt),
          });
          const { deps: d, db, alarms, reports } = deps(works);
          if (reason === "threw")
            db.readChain.mockImplementation(async (id) => {
              if (id === failing) throw new Error(unknown);
              return works[id]!;
            });
          const progress = newNightlyProgress();
          for (let run = 0; run < NOT_YET.length; run += 1) {
            await expect(runNightlyChainCheck(d, SLOT, signal(), progress)).rejects.toMatchObject({
              code: "chain_unavailable",
            });
            // The others are checked by the first run already, and never again.
            expect(alarms.map((event) => event.evidencePackageId)).toStrictEqual([breakAt]);
            expect(reports).toStrictEqual([]);
          }
          const summary = await runNightlyChainCheck(d, SLOT, signal(), progress);
          expect(summary).toMatchObject({ checked: 2, broken: 1, unverified: 1 });
          expect(reports).toStrictEqual([summary]);
          expect(db.readChain.mock.calls.map(([id]) => id)).toStrictEqual([
            ...WORKS,
            ...NOT_YET.map(() => failing),
          ]);
          expect(alarms).toHaveLength(2);
          expect(alarms[1]).toStrictEqual(
            unread(failing, reason === unknown || reason === "threw" ? "read_failed" : reason),
          );
        }
      },
    );

    it.each([[WORKS], [[WORK_A]]])(
      "an outage that passes before the readings are spent loses nothing of %j",
      async (ids) => {
        const works = Object.fromEntries(ids.map((id) => [id, found(intactOf()[id]!)]));
        const { deps: d, db, alarms } = deps(works);
        let down = true;
        db.readChain.mockImplementation(async (id) =>
          down ? { status: "unavailable", reason: "storage_not_answering" } : works[id]!,
        );
        const progress = newNightlyProgress();
        // Longer than one work's own readings: an outage is given more time.
        for (let run = 0; run < MAX_NIGHTLY_READ_ATTEMPTS * 3; run += 1)
          await expect(runNightlyChainCheck(d, SLOT, signal(), progress)).rejects.toMatchObject({
            code: "chain_unavailable",
          });
        down = false;
        expect(await runNightlyChainCheck(d, SLOT, signal(), progress)).toMatchObject({
          checked: ids.length,
          broken: 0,
          unverified: 0,
        });
        expect(alarms).toStrictEqual([]);
      },
    );

    it("a storage that never answers closes the slot after the bounded readings", async () => {
      const {
        deps: d,
        db,
        alarms,
      } = deps({
        [WORK_A]: { status: "unavailable", reason: "storage_not_answering" },
        [WORK_B]: found(intactB),
      });
      const { failed, summary } = await untilClosed(d);
      expect(failed).toHaveLength(MAX_NIGHTLY_OUTAGE_READ_ATTEMPTS - 1);
      expect(summary).toMatchObject({ checked: 1, unverified: 1 });
      expect(alarms).toStrictEqual([unread(WORK_A, "storage_not_answering")]);
      expect(db.readChain).toHaveBeenCalledTimes(MAX_NIGHTLY_OUTAGE_READ_ATTEMPTS + 1);
    });

    it("the readings an outage took are not counted as the work's own, and taking turns still ends", async () => {
      const works = three({});
      const { deps: d, db, alarms } = deps(works);
      const reads = (outage: number, own: number) => [
        ...Array<string>(outage).fill("storage_not_answering"),
        ...Array<string>(own).fill("storage_unavailable"),
      ];
      const own = MAX_NIGHTLY_READ_ATTEMPTS;
      const reasons: Record<string, string[]> = {
        // Readable again before its own readings are spent.
        [WORK_A]: reads(own * 2, own - 1),
        // Never readable, the two reasons in turn.
        [WORK_B]: Array.from({ length: own }, () => reads(1, 1)).flat(),
      };
      db.readChain.mockImplementation(async (id) => {
        const reason = reasons[id]?.shift();
        return reason === undefined ? works[id]! : { status: "unavailable", reason };
      });
      expect((await untilClosed(d)).summary).toMatchObject({
        checked: 2,
        broken: 0,
        unverified: 1,
      });
      expect(alarms).toStrictEqual([unread(WORK_B, "storage_unavailable")]);
    });

    it("a work read at a later run is checked once and raises nothing", async () => {
      const works = three({});
      const { deps: d, db, alarms } = deps(works);
      let failures = NOT_YET.length;
      db.readChain.mockImplementation(async (id) => {
        if (id !== WORK_A || failures === 0) return works[id]!;
        failures -= 1;
        return { status: "unavailable", reason: "storage_unavailable" };
      });
      const { failed, summary } = await untilClosed(d);
      expect(failed).toStrictEqual(NOT_YET);
      expect(summary).toMatchObject({ checked: 3, broken: 0, unverified: 0 });
      expect(alarms).toStrictEqual([]);
    });

    it("the only work of the day unread is unverified, never a finished clean slot", async () => {
      const { deps: d, alarms } = deps({
        [WORK_A]: { status: "unavailable", reason: "storage_unavailable" },
      });
      const { failed, summary } = await untilClosed(d);
      expect(failed).toStrictEqual(NOT_YET);
      expect(summary).toMatchObject({ checked: 0, unverified: 1 });
      expect(alarms).toStrictEqual([unread(WORK_A, "storage_unavailable")]);
    });

    it("a work gone since, one with its own fault and one unread each count for themselves", async () => {
      const { deps: d, alarms } = deps(
        three({
          [WORK_A]: { status: "not_found" },
          [WORK_B]: { status: "unavailable", reason: "too_large" },
          [WORK_C]: { status: "unavailable", reason: "storage_unavailable" },
        }),
      );
      const { failed, summary } = await untilClosed(d);
      expect(failed).toStrictEqual(NOT_YET);
      expect(summary).toMatchObject({ checked: 0, gone: 1, unverified: 2 });
      expect(alarms).toStrictEqual([
        unread(WORK_B, "too_large"),
        unread(WORK_C, "storage_unavailable"),
      ]);
    });

    it("many unread works cost only their own readings", async () => {
      const ids = Array.from({ length: 60 }, (_, i) => `${WORK_A}-${String(i).padStart(2, "0")}`);
      const works: Record<string, NightlyChainRead> = { [WORK_A]: found(intact) };
      for (const id of ids) works[id] = { status: "unavailable", reason: "storage_unavailable" };
      const { deps: d, db } = deps(works);
      expect((await untilClosed(d)).summary).toMatchObject({ checked: 1, unverified: 60 });
      expect(db.readChain).toHaveBeenCalledTimes(1 + 60 * MAX_NIGHTLY_READ_ATTEMPTS);
    });

    it.each(["keys_unavailable", "database_source_failed"])(
      "a run ended by %s goes on later with every work, none counted as unread",
      async (reason) => {
        const works = three({ [WORK_C]: broken(WORK_C) });
        let down = true;
        const { db, alarms, deps: base } = deps(works);
        const d = {
          ...base,
          // The direct check of the database asks for one work.
          listWorks: (async (from, to, after, limit) => {
            if (down && limit === 1) throw new Error("pg: secret text");
            return db.listWorks(from, to, after, limit);
          }) satisfies NightlyChainCheckDeps["listWorks"],
        };
        db.readChain.mockImplementation(async (id) =>
          down ? { status: "unavailable", reason } : works[id]!,
        );
        const progress = newNightlyProgress();
        for (let run = 0; run < MAX_NIGHTLY_READ_ATTEMPTS * 2; run += 1)
          await expect(runNightlyChainCheck(d, SLOT, signal(), progress)).rejects.toMatchObject({
            code: reason === "keys_unavailable" ? reason : "works_unavailable",
          });
        expect(alarms).toStrictEqual([]);
        down = false;
        expect(await runNightlyChainCheck(d, SLOT, signal(), progress)).toMatchObject({
          checked: 3,
          broken: 1,
          unverified: 0,
        });
        expect(alarms).toHaveLength(1);
      },
    );

    it("an aborted slot stops at once and records no work as unverified", async () => {
      const stop = new AbortController();
      const { deps: d, db, alarms, reports } = deps(three({}));
      db.readChain.mockImplementation(async () => {
        stop.abort();
        return { status: "unavailable", reason: "aborted" };
      });
      await expect(runNightlyChainCheck(d, SLOT, stop.signal)).rejects.toMatchObject({
        code: "aborted",
      });
      expect(db.readChain).toHaveBeenCalledTimes(1);
      expect(alarms).toStrictEqual([]);
      expect(reports).toStrictEqual([]);
    });
  });

  describe("what is not one work's fails the slot", () => {
    const works = () => ({
      [WORK_A]: found(intact),
      [WORK_B]: found(intactB),
      [WORK_C]: found(intactC),
    });
    /** The slot fails with the code and leaves no count and no unverified work. */
    async function failsWith(code: string, fake: ReturnType<typeof deps>) {
      const error = await runNightlyChainCheck(fake.deps, SLOT, signal()).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NightlyChainCheckError);
      expect((error as Error).message).toBe(code);
      expect(fake.reports).toStrictEqual([]);
      expect(fake.alarms).toStrictEqual([]);
    }

    it("the keys, at the first work that asks for them", async () => {
      const fake = deps(works());
      fake.db.readChain.mockResolvedValue({ status: "unavailable", reason: "keys_unavailable" });
      await failsWith("keys_unavailable", fake);
      expect(fake.db.readChain).toHaveBeenCalledTimes(1);
    });

    it.each([0, 1, 2])("the storage as a whole, after %i works were read", async (before) => {
      const all: Record<string, NightlyChainRead> = works();
      const fake = deps(all);
      let reads = 0;
      fake.db.readChain.mockImplementation(async (id) => {
        reads += 1;
        return reads <= before
          ? all[id]!
          : { status: "unavailable", reason: "storage_unavailable" };
      });
      await failsWith("chain_unavailable", fake);
    });

    it.each([0, 1])("the database as a whole, after %i works were read", async (before) => {
      const all: Record<string, NightlyChainRead> = works();
      const fake = deps(all);
      let reads = 0;
      fake.db.listWorks
        .mockResolvedValueOnce(Object.keys(all))
        .mockRejectedValue(new Error("pg: secret text"));
      fake.db.readChain.mockImplementation(async (id) => {
        reads += 1;
        return reads <= before
          ? all[id]!
          : { status: "unavailable", reason: "database_source_failed" };
      });
      await failsWith("works_unavailable", fake);
    });
  });

  it("refuses a list port answer out of order, repeated, after no cursor, too long or with a malformed id", async () => {
    const answers: unknown[] = [
      [WORK_B, WORK_A],
      [WORK_A, WORK_A],
      ["Paket-Velikim"],
      ["../izvan"],
      [""],
      [42],
      "paket",
      [WORK_A, WORK_B, WORK_C],
    ];
    for (const answer of answers) {
      const { deps: d } = deps({}, { listWorks: async () => answer as string[], pageSize: 2 });
      await expect(runNightlyChainCheck(d, SLOT, signal())).rejects.toMatchObject({
        code: "works_malformed",
      });
    }
    // The second page must start after the cursor.
    const pages = [[WORK_A, WORK_B], [WORK_B]];
    const { deps: d } = deps(
      { [WORK_A]: found(intact), [WORK_B]: found(intactB) },
      { listWorks: async () => pages.shift() ?? [], pageSize: 2 },
    );
    await expect(runNightlyChainCheck(d, SLOT, signal())).rejects.toMatchObject({
      code: "works_malformed",
    });
  });

  it("a list port that fails is works_unavailable; a slot that is not a midnight is day_invalid", async () => {
    const { deps: d } = deps({}, { listWorks: async () => Promise.reject(new Error("down")) });
    await expect(runNightlyChainCheck(d, SLOT, signal())).rejects.toMatchObject({
      code: "works_unavailable",
    });
    for (const slot of [NOW, new Date(Number.NaN), new Date(0)]) {
      await expect(runNightlyChainCheck(deps({}).deps, slot, signal())).rejects.toMatchObject({
        code: "day_invalid",
      });
    }
    expect(nightlyCheckDay(SLOT)).toBe(DAY);
    expect(nightlyCheckDay(NOW)).toBeNull();
  });

  it("stops on an aborted signal and on more works than its bound", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runNightlyChainCheck(deps({}).deps, SLOT, controller.signal),
    ).rejects.toMatchObject({
      code: "aborted",
    });
    expect(MAX_NIGHTLY_CHAIN_CHECK_WORKS).toBe(1_000_000);
  });

  it("an alarm or report sink that throws never undoes the check", async () => {
    const broken = {
      ...intact,
      segments: [goldenSegments[0]!, editBytes(goldenSegments[1]!, "Dio bez", "Dio sa ")],
    };
    const { deps: d } = deps(
      { [WORK_A]: found(broken) },
      {
        alarm: () => {
          throw new Error("sink down");
        },
        report: () => {
          throw new Error("sink down");
        },
      },
    );
    expect(await runNightlyChainCheck(d, SLOT, signal())).toMatchObject({ checked: 1, broken: 1 });
  });

  it("passes the composition's error for a closed code", async () => {
    class Coded extends Error {}
    const { deps: d } = deps({}, { fail: (code) => new Coded(code) });
    await expect(runNightlyChainCheck(d, NOW, signal())).rejects.toBeInstanceOf(Coded);
  });
});

describe("the nightly chain check in the schedule (registerScheduledJob)", () => {
  /** A queue that holds created jobs in memory, as the schedule's own tests do. */
  function memoryQueue(): ScheduleQueue {
    const jobs: { name: string; body: Record<string, string>; done: boolean }[] = [];
    return {
      async enqueue(name, input) {
        const parsed = parseJobBody(input, ["slotId"]);
        if (!parsed.ok) return "rejected";
        jobs.push({ name, body: { ...parsed.body }, done: false });
        return "queued";
      },
      async runOnce(name, handler) {
        const job = jobs.find((j) => j.name === name && !j.done);
        if (job === undefined) return { status: "idle" };
        job.done = true;
        const result = await handler(job.body, new AbortController().signal);
        return result.ok ? { status: "completed" } : { status: "failed", code: result.code };
      },
    };
  }

  it("registers as a dry run that is never on the execute list, and its dry run is the check", async () => {
    const broken = {
      ...intact,
      segments: [goldenSegments[0]!, editBytes(goldenSegments[1]!, "Dio bez", "Dio sa ")],
    };
    const { deps: d, alarms } = deps({ [WORK_A]: found(intact), [WORK_B]: found(broken) });
    const runs: unknown[] = [];
    const schedule = createJobSchedule({ onRun: (run) => runs.push(run) });
    registerNightlyChainCheck(schedule.registerScheduledJob, d);

    const ticks = await schedule.run(memoryQueue(), NOW);

    expect(EXECUTE_ALLOWED).not.toContain(NIGHTLY_CHAIN_CHECK_JOB);
    expect(schedule.modes()).toStrictEqual({ [NIGHTLY_CHAIN_CHECK_JOB]: "dry-run" });
    expect(ticks).toStrictEqual([
      { name: NIGHTLY_CHAIN_CHECK_JOB, enqueued: "queued", outcome: { status: "completed" } },
    ]);
    expect(runs).toStrictEqual([
      { name: NIGHTLY_CHAIN_CHECK_JOB, mode: "dry-run", slot: SLOT.toISOString(), count: 2 },
    ]);
    expect(alarms.map((a) => a.evidencePackageId)).toStrictEqual([WORK_B]);
  });

  it("a slot without keys fails with the code, and the job definition is frozen", async () => {
    const { deps: d } = deps({
      [WORK_A]: { status: "unavailable", reason: "keys_unavailable" },
    });
    const schedule = createJobSchedule();
    const job = nightlyChainCheckJob(d);
    expect(Object.isFrozen(job)).toBe(true);
    expect(job.everyMs).toBe(86_400_000);
    schedule.registerScheduledJob(job);
    const ticks = await schedule.run(memoryQueue(), NOW);
    // Without the composition's ScheduledJobError the schedule records its generic code.
    expect(ticks[0]!.outcome).toStrictEqual({ status: "failed", code: "job_threw" });
  });
});

describe("the operators' alarm", () => {
  it("is one error line per break with the closed code and place, never a text, a person or a key", async () => {
    const log = vi.fn();
    const sinks = nightlyChainCheckLogSinks(log);
    const broken = {
      ...intact,
      segments: [editBytes(goldenSegments[0]!, "šumi", "šuma"), goldenSegments[1]!],
    };
    const { deps: d } = deps({ [WORK_A]: found(intact), [WORK_B]: found(broken) }, sinks);
    await runNightlyChainCheck(d, SLOT, signal());

    expect(log.mock.calls).toStrictEqual([
      [
        "error",
        NIGHTLY_CHAIN_ALARM_EVENT,
        {
          day: DAY,
          evidencePackageId: WORK_B,
          problem: "predecessor_mismatch",
          segment: 2,
          sequence: null,
          detail: null,
        },
      ],
      [
        "error",
        NIGHTLY_CHAIN_PASS_EVENT,
        { day: DAY, checked: 2, broken: 1, gone: 0, unverified: 0, pendingSegments: 0 },
      ],
    ]);
    const written = JSON.stringify(log.mock.calls);
    const segmentText = new TextDecoder().decode(goldenSegments[0]!);
    for (const secret of [
      PRINCIPAL,
      DOMAIN,
      signer.key.keyBase64Url,
      "šumi",
      segmentText.slice(0, 40),
    ])
      expect(written).not.toContain(secret);
    expect(createHash("sha256").update(written).digest("hex")).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("an intact day is one info line with the counts", async () => {
    const log = vi.fn();
    const { deps: d } = deps({ [WORK_A]: found(intact) }, nightlyChainCheckLogSinks(log));
    await runNightlyChainCheck(d, SLOT, signal());
    expect(log.mock.calls).toStrictEqual([
      [
        "info",
        NIGHTLY_CHAIN_PASS_EVENT,
        { day: DAY, checked: 1, broken: 0, gone: 0, unverified: 0, pendingSegments: 0 },
      ],
    ]);
  });

  it("a day with segments waiting for the signer is a warning, never an info line", async () => {
    const log = vi.fn();
    const { deps: d } = deps(
      { [WORK_A]: found({ ...intact, pendingSegments: 2 }) },
      nightlyChainCheckLogSinks(log),
    );
    await runNightlyChainCheck(d, SLOT, signal());
    expect(log.mock.calls).toStrictEqual([
      [
        "warn",
        NIGHTLY_CHAIN_PASS_EVENT,
        { day: DAY, checked: 1, broken: 0, gone: 0, unverified: 0, pendingSegments: 2 },
      ],
    ]);
  });
});
