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
  NIGHTLY_CHAIN_CHECK_JOB,
  NIGHTLY_CHAIN_PASS_EVENT,
  NightlyChainCheckError,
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

describe("the nightly chain check (SRV-DNEVNIK-NOCNA-PROVJERA)", () => {
  it("checks every work changed on the day before the slot and raises no alarm for intact ones", async () => {
    const {
      deps: d,
      db,
      alarms,
      reports,
    } = deps({ [WORK_A]: found(intact), [WORK_B]: found(intactB) });
    const summary = await runNightlyChainCheck(d, SLOT, signal());
    expect(summary).toStrictEqual({ day: DAY, checked: 2, broken: 0, gone: 0, pendingSegments: 0 });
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

  it("a mismatch the reader found is the work's alarm; a malformed one fails the slot", async () => {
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
      const { deps: d } = deps({
        [WORK_A]: found({ ...intact, receiptMismatch } as unknown as NightlyChain),
      });
      await expect(runNightlyChainCheck(d, SLOT, signal())).rejects.toMatchObject({
        code: "chain_unavailable",
      });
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

  it("an unread work is never counted as checked: the slot fails with a closed code", async () => {
    const cases: Record<string, NightlyChainRead | (() => never)>[] = [
      { [WORK_A]: { status: "unavailable", reason: "storage_unavailable" } },
      {
        [WORK_A]: {
          status: "found",
          chain: { ...intact, segments: "x" } as unknown as NightlyChain,
        },
      },
      { [WORK_A]: { status: "found", chain: { ...intact, pendingSegments: -1 } } },
      { [WORK_A]: { status: "something" } as unknown as NightlyChainRead },
    ];
    for (const works of cases) {
      const { deps: d, reports } = deps(works as Record<string, NightlyChainRead>);
      await expect(runNightlyChainCheck(d, SLOT, signal())).rejects.toMatchObject({
        code: "chain_unavailable",
      });
      expect(reports).toStrictEqual([]);
    }
    const throwing = deps(
      {},
      { readChain: async () => Promise.reject(new Error("pg: secret text")) },
    );
    throwing.db.listWorks.mockResolvedValueOnce([WORK_A]);
    const error = await runNightlyChainCheck(throwing.deps, SLOT, signal()).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(NightlyChainCheckError);
    expect((error as Error).message).toBe("chain_unavailable");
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

  it("a slot whose chain cannot be read fails with the code, and the job definition is frozen", async () => {
    const { deps: d } = deps({ [WORK_A]: { status: "unavailable", reason: "x" } });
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
        { day: DAY, checked: 2, broken: 1, gone: 0, pendingSegments: 0 },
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
        { day: DAY, checked: 1, broken: 0, gone: 0, pendingSegments: 0 },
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
        { day: DAY, checked: 1, broken: 0, gone: 0, pendingSegments: 2 },
      ],
    ]);
  });
});
