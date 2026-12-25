// SRV-DNEVNIK-WORKER-PRAVA acceptance: the nightly chain check as the worker
// process mounts it. The rows of the two worker functions (scripted here, in
// the exact shape app.worker_packages_with_segments_between and
// app.worker_package_signed_chain return) go through the real database
// adapter, the worker's chain reader over a storage of the golden segments,
// the job registered by its own area and the worker's runner. An intact work
// passes without an alarm; a missing segment object, a receipt text changed
// in the database and a recorded head that is not the chain's each raise one
// alarm for their work only, and so do receipts of another package of the
// same domain (SRV-DNEVNIK-WORKER-PRAVA). Invented data only: the golden vectors' invented
// segments, an ephemeral key made here, made-up ids.
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { createWorkerNightlyChainSource } from "../../../server/database/index.ts";
import {
  canonicalizeJcs,
  digestEvidenceReceiptPayloadV2,
  REVISION_ZERO_V4_JCS,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
} from "../../../server/domain/index.ts";
import {
  fromHex,
  loadGoldenVectors,
} from "../../../server/domain/forensics/golden-vectors/index.ts";
import {
  NIGHTLY_CHAIN_ALARM_EVENT,
  NIGHTLY_CHAIN_CHECK_JOB,
  NIGHTLY_CHAIN_PASS_EVENT,
  nightlyChainCheckLogSinks,
  registerNightlyChainCheck,
  type NightlyChainCheckDeps,
} from "../../../server/evidence/index.ts";
import { runNightlyChainCheck } from "../../../server/evidence/nightly-check/index.ts";
import type { LogLevel } from "../../../server/log/index.ts";
import {
  createNightlyChainCheckWorker,
  createNightlyChainReader,
  NIGHTLY_CHAIN_CHECK_RUN_EVENT,
  type RetentionJob,
} from "../../../server/worker/index.ts";
import { SERVER_CHAIN_REPLAYERS } from "../../../scripts/evidence-verify/index.ts";

const { chain } = loadGoldenVectors();

// Random version 4 UUIDs drawn for this test; they name no institution and no person.
const DOMAIN = "8b2e6f14-3c9a-4d57-a1e8-5f0c7b3d9a26";
const INSTITUTION = "e4c1a7f3-9d2b-4e86-b5a0-2c8f6d1e3b97";
const PRINCIPAL = "6a3d9e21-7f5c-4b08-9c4e-1b8a5d2f7c63";
const KEY_ID = "nocna-radnik-test-key";
const SLOT = new Date("2026-12-13T00:00:00.000Z");
const NOW = new Date("2026-12-13T03:10:00.000Z");

const WORK_INTACT = "paket-izmisljeni-a";
const WORK_PENDING = "paket-izmisljeni-b";
const WORK_NO_OBJECT = "paket-izmisljeni-c";
const WORK_RECEIPT_EDITED = "paket-izmisljeni-d";
const WORK_HEAD = "paket-izmisljeni-e";
const WORK_FOREIGN_RECEIPTS = "paket-izmisljeni-f";
const WORKS = [
  WORK_INTACT,
  WORK_PENDING,
  WORK_NO_OBJECT,
  WORK_RECEIPT_EDITED,
  WORK_HEAD,
  WORK_FOREIGN_RECEIPTS,
];

type Row = Record<string, unknown>;

const segments = chain.segments.map((s) => fromHex(s.canonicalUtf8Hex));
const revisionZero = canonicalizeJcs(chain.documentStates[0]!.value);
const hashes: string[] = [];
/** The stored receipt texts and signatures of each work: receipts of its own package. */
const signedOf = new Map<string, { texts: string[]; signatures: Row[] }>();
let key: EvidenceDomainKey;

function makeKey(): { privateKey: KeyObject; key: EvidenceDomainKey } {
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

/** The golden chain's receipts for package `packageId`, signed and stored as the server stores them. */
async function signChain(packageId: string, privateKey: KeyObject) {
  const texts: string[] = [];
  const signatures: Row[] = [];
  let previous: { hash: string; receiptId: string } | null = null;
  for (const [index, bytes] of segments.entries()) {
    const verified = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!verified.ok) throw new Error("test segment is not canonical");
    const segment = verified.segment;
    const payload: EvidenceReceiptPayloadV2 = {
      receiptSchema: "ductus-evidence-receipt-v2",
      receiptId: `nocna-radnik-potvrda-${index + 1}`,
      evidenceDomainId: DOMAIN,
      evidencePackageId: packageId,
      documentId: segment.documentId,
      revision: index + 1,
      clientTransactionId: `nocna-radnik-tx-${index + 1}`,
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
      acceptedAt: new Date(Date.parse("2026-12-12T09:00:00.000Z") + index * 60_000).toISOString(),
    };
    const digest = await digestEvidenceReceiptPayloadV2(payload);
    // The database stores the receipt as its own JCS text.
    texts.push(digest.canonical);
    signatures.push({
      algorithm: "Ed25519",
      keyId: KEY_ID,
      keyVersion: "1",
      signatureEncoding: "raw",
      signatureBase64Url: sign(null, digest.signingInput, privateKey).toString("base64url"),
    });
    previous = { hash: verified.sha256, receiptId: payload.receiptId };
  }
  return { texts, signatures };
}

beforeAll(async () => {
  const signer = makeKey();
  key = signer.key;
  for (const bytes of segments) {
    const verified = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!verified.ok) throw new Error("test segment is not canonical");
    hashes.push(verified.sha256);
  }
  for (const work of WORKS) signedOf.set(work, await signChain(work, signer.privateKey));
});

/** The rows of app.worker_package_signed_chain for one work of the golden chain. */
function chainRows(
  work: string,
  change: {
    pendingFrom?: number;
    receipt?: (index: number, text: string) => string;
    head?: string;
    initialDocument?: string;
    /** Store the receipts of this other package instead of the work's own. */
    receiptsOf?: string;
  } = {},
): Row[] {
  const { texts: receiptTexts, signatures } = signedOf.get(change.receiptsOf ?? work)!;
  return hashes.map((hash, index) => {
    const pending = change.pendingFrom !== undefined && index >= change.pendingFrom;
    return {
      position: String(index + 1),
      institutionId: INSTITUTION,
      segmentHash: hash,
      headSegmentHash: change.head ?? hashes.at(-1),
      receiptPayload: pending
        ? null
        : (change.receipt?.(index, receiptTexts[index]!) ?? receiptTexts[index]),
      receiptSignature: pending ? null : signatures[index],
      initialDocument: index === 0 ? (change.initialDocument ?? revisionZero) : null,
    };
  });
}

/** The worker's pool, answering the two functions with scripted rows. */
function workerPool(works: Record<string, Row[]>) {
  const ids = Object.keys(works).sort();
  return {
    query: vi.fn(async (text: string, values: unknown[]) => {
      if (text.includes("app.worker_packages_with_segments_between")) {
        const [domain, , , after, limit] = values as [
          string,
          string,
          string,
          string | null,
          number,
        ];
        if (domain !== DOMAIN) return { rows: [] };
        return {
          rows: ids
            .filter((id) => after === null || id > after)
            .slice(0, limit)
            .map((evidencePackageId) => ({ evidencePackageId })),
        };
      }
      if (text.includes("app.worker_package_signed_chain")) {
        const [domain, id] = values as [string, string];
        return { rows: domain === DOMAIN ? (works[id] ?? []) : [] };
      }
      throw new Error("unexpected statement");
    }),
  };
}

/** The institutions' storage: the golden segment bytes under their hash, minus `missing`. */
function storage(missing: { work: string; segment: number } | null = null): Storage {
  return {
    readImmutable: vi.fn(
      async (input: { institutionId: string; evidencePackageId: string; segmentHash: string }) => {
        if (input.institutionId !== INSTITUTION) return { status: "not_found" as const };
        const index = hashes.indexOf(input.segmentHash);
        if (
          index < 0 ||
          (missing !== null &&
            missing.work === input.evidencePackageId &&
            missing.segment === index)
        )
          return { status: "not_found" as const };
        return { status: "found" as const, bytes: segments[index]! };
      },
    ),
  };
}

type Storage = {
  readImmutable: ReturnType<
    typeof vi.fn<
      (input: {
        institutionId: string;
        evidencePackageId: string;
        segmentHash: string;
      }) => Promise<
        | { status: "found"; bytes: Uint8Array }
        | { status: "not_found" }
        | { status: "unavailable"; reason: string }
      >
    >
  >;
};

function mounted(
  works: Record<string, Row[]>,
  payloads: Storage = storage(),
  now: () => Date = () => NOW,
) {
  const lines: { level: LogLevel; event: string; fields: Record<string, unknown> | undefined }[] =
    [];
  const log = (level: LogLevel, event: string, fields?: Record<string, unknown>) =>
    lines.push({ level, event, fields });
  const reads = createNightlyChainReader({
    evidenceDomainId: DOMAIN,
    source: createWorkerNightlyChainSource({
      db: workerPool(works) as never,
      evidenceDomainId: DOMAIN,
    }),
    readKeys: async () => ({ status: "ok", keys: [key] }),
    payloads,
    now: () => now().getTime(),
  });
  const deps: NightlyChainCheckDeps = {
    evidenceDomainId: DOMAIN,
    ...reads,
    replayers: SERVER_CHAIN_REPLAYERS,
    ...nightlyChainCheckLogSinks(log),
    pageSize: 2,
  };
  const jobs: RetentionJob[] = [];
  registerNightlyChainCheck((job) => jobs.push(job), deps);
  const worker = createNightlyChainCheckWorker({ job: jobs[0]!, log, now });
  return { worker, lines, deps, payloads };
}

const alarms = (lines: ReturnType<typeof mounted>["lines"]) =>
  lines.filter((line) => line.event === NIGHTLY_CHAIN_ALARM_EVENT).map((line) => line.fields);

describe("the nightly chain check in the worker process (SRV-DNEVNIK-WORKER-PRAVA)", () => {
  it("checks every work changed on the day through the worker's reads and alarms only the broken ones", async () => {
    const { worker, lines, payloads } = mounted(
      {
        [WORK_INTACT]: chainRows(WORK_INTACT),
        [WORK_PENDING]: chainRows(WORK_PENDING, { pendingFrom: hashes.length - 1 }),
        [WORK_NO_OBJECT]: chainRows(WORK_NO_OBJECT),
        [WORK_RECEIPT_EDITED]: chainRows(WORK_RECEIPT_EDITED, {
          // A changed revision in a stored receipt: still canonical JCS, no longer what was signed.
          receipt: (index, text) =>
            index === 1 ? text.replace('"revision":2', '"revision":3') : text,
        }),
        [WORK_HEAD]: chainRows(WORK_HEAD, { head: hashes[0]! }),
        // Signed under the domain's key and bound to every segment, but receipts of WORK_INTACT.
        [WORK_FOREIGN_RECEIPTS]: chainRows(WORK_FOREIGN_RECEIPTS, { receiptsOf: WORK_INTACT }),
      },
      storage({ work: WORK_NO_OBJECT, segment: 1 }),
    );
    expect(worker.jobs).toEqual([NIGHTLY_CHAIN_CHECK_JOB]);

    const runs = await worker.runPass();
    expect(runs).toEqual([
      {
        job: NIGHTLY_CHAIN_CHECK_JOB,
        mode: "dry-run",
        slot: SLOT.toISOString(),
        count: 6,
        code: null,
      },
    ]);
    expect(alarms(lines)).toEqual([
      {
        day: "2026-12-12",
        evidencePackageId: WORK_NO_OBJECT,
        problem: "invalid_segment",
        segment: 2,
        sequence: null,
        detail: null,
      },
      {
        day: "2026-12-12",
        evidencePackageId: WORK_RECEIPT_EDITED,
        problem: "receipt_refused",
        segment: 2,
        sequence: null,
        detail: expect.any(String),
      },
      {
        day: "2026-12-12",
        evidencePackageId: WORK_HEAD,
        problem: "head_mismatch",
        segment: null,
        sequence: null,
        detail: null,
      },
      {
        day: "2026-12-12",
        evidencePackageId: WORK_FOREIGN_RECEIPTS,
        problem: "receipt_segment_mismatch",
        segment: 1,
        sequence: null,
        detail: "evidencePackageId",
      },
    ]);
    expect(lines.find((line) => line.event === NIGHTLY_CHAIN_PASS_EVENT)).toEqual({
      level: "error",
      event: NIGHTLY_CHAIN_PASS_EVENT,
      fields: {
        day: "2026-12-12",
        checked: 6,
        broken: 4,
        gone: 0,
        unverified: 0,
        pendingSegments: 1,
      },
    });
    expect(
      lines.find((line) => line.event === NIGHTLY_CHAIN_CHECK_RUN_EVENT)?.fields,
    ).toMatchObject({
      count: 6,
    });
    // Every segment is read from the institution's storage under its recorded hash, none twice per work.
    expect(
      payloads.readImmutable.mock.calls.every(([input]) => input.institutionId === INSTITUTION),
    ).toBe(true);
    // The alarm lines carry no text, key or person.
    const written = JSON.stringify(lines);
    expect(written).not.toContain(PRINCIPAL);
    expect(written).not.toContain(key.keyBase64Url);
    expect(written).not.toContain(revisionZero.slice(0, 40));
    // The slot is done: a second wake in it runs nothing.
    expect(await worker.runPass()).toEqual([]);
  });

  it("raises no alarm for an intact work and reads only up to the last confirmed segment", async () => {
    const { deps, payloads } = mounted({
      [WORK_PENDING]: chainRows(WORK_PENDING, { pendingFrom: 1 }),
    });
    const summary = await runNightlyChainCheck(deps, SLOT, new AbortController().signal);
    expect(summary).toEqual({
      day: "2026-12-12",
      checked: 1,
      broken: 0,
      gone: 0,
      unverified: 0,
      pendingSegments: hashes.length - 1,
    });
    expect(payloads.readImmutable).toHaveBeenCalledTimes(1);
  });

  it("raises no alarm for a work of document v4 whose first receipt still waits (Codex #1612)", async () => {
    const { deps, lines } = mounted({
      [WORK_PENDING]: chainRows(WORK_PENDING, {
        pendingFrom: 0,
        initialDocument: REVISION_ZERO_V4_JCS,
      }),
    });
    const summary = await runNightlyChainCheck(deps, SLOT, new AbortController().signal);
    expect(summary).toEqual({
      day: "2026-12-12",
      checked: 1,
      broken: 0,
      gone: 0,
      unverified: 0,
      pendingSegments: hashes.length,
    });
    expect(alarms(lines)).toEqual([]);
  });

  it("fails the slot by its closed code, never counting an unread work, when the storage does not answer", async () => {
    const payloads = {
      readImmutable: vi.fn(async () => ({ status: "unavailable" as const, reason: "timeout" })),
    };
    const { worker, lines } = mounted(
      { [WORK_INTACT]: chainRows(WORK_INTACT), [WORK_PENDING]: chainRows(WORK_PENDING) },
      payloads,
    );
    expect(await worker.runPass()).toEqual([
      expect.objectContaining({ count: null, code: "chain_unavailable" }),
    ]);
    expect(alarms(lines)).toEqual([]);
  });

  it("finishes the slot with an unreadable work as its own outcome, and does not run it again", async () => {
    const { worker, lines } = mounted({
      // A position that is no number: the database port answers invalid_row for this work alone.
      [WORK_INTACT]: chainRows(WORK_INTACT).map((row) => ({ ...row, position: "x" })),
      [WORK_PENDING]: chainRows(WORK_PENDING),
    });
    expect(await worker.runPass()).toEqual([expect.objectContaining({ count: 1, code: null })]);
    expect(alarms(lines)).toEqual([
      expect.objectContaining({
        evidencePackageId: WORK_INTACT,
        problem: "unreadable",
        detail: "database_invalid_row",
      }),
    ]);
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: "error",
        event: NIGHTLY_CHAIN_PASS_EVENT,
        fields: expect.objectContaining({ checked: 1, broken: 0, unverified: 1 }),
      }),
    );
    expect(await worker.runPass()).toEqual([]);
  });

  describe("over several nights, one wake an hour", () => {
    const HOUR = 60 * 60 * 1000;
    const TIMEOUT = { status: "unavailable" as const, reason: "timeout" };

    /** The worker with a clock that moves an hour before each wake, and a storage `fault`. */
    function nights(
      works: Record<string, Row[]>,
      fault: (work: string, hash: string, hour: number) => typeof TIMEOUT | null,
    ) {
      let hour = -1;
      const intact = storage();
      const payloads: Storage = {
        readImmutable: vi.fn(
          async (input) =>
            fault(input.evidencePackageId, input.segmentHash, hour) ??
            (await intact.readImmutable(input)),
        ),
      };
      const run = mounted(works, payloads, () => new Date(NOW.getTime() + hour * HOUR));
      const summaries = () =>
        run.lines
          .filter((line) => line.event === NIGHTLY_CHAIN_PASS_EVENT)
          .map(({ fields }) => ({
            day: fields?.["day"],
            checked: fields?.["checked"],
            unverified: fields?.["unverified"],
          }));
      const wake = async (times: number) => {
        for (let i = 0; i < times; i += 1) {
          hour += 1;
          await run.worker.runPass();
        }
      };
      return { ...run, wake, summaries };
    }

    const isSegment = (hash: string) => hashes.includes(hash);

    it("finishes each night by itself when two works stay unreadable", async () => {
      const { wake, summaries, lines, payloads } = nights(
        {
          [WORK_INTACT]: chainRows(WORK_INTACT),
          [WORK_PENDING]: chainRows(WORK_PENDING),
        },
        (_work, hash) => (isSegment(hash) ? TIMEOUT : null),
      );
      const night = { checked: 0, unverified: 2 };
      await wake(3);
      expect(summaries()).toEqual([{ day: "2026-12-12", ...night }]);
      // Nothing more is read or alarmed until the next midnight.
      const reads = payloads.readImmutable.mock.calls.length;
      await wake(18);
      expect(payloads.readImmutable.mock.calls.length).toBe(reads);
      expect(alarms(lines)).toHaveLength(2);
      await wake(48);
      expect(summaries()).toEqual([
        { day: "2026-12-12", ...night },
        { day: "2026-12-13", ...night },
        { day: "2026-12-14", ...night },
      ]);
      expect(alarms(lines)).toHaveLength(6);
    });

    it.each([1, 2])(
      "keeps the night open through an outage and checks all %i of its works after it",
      async (count) => {
        const { wake, summaries, lines } = nights(
          Object.fromEntries(
            [WORK_INTACT, WORK_PENDING].slice(0, count).map((work) => [work, chainRows(work)]),
          ),
          (_work, _hash, hour) => (hour < 30 ? TIMEOUT : null),
        );
        await wake(30);
        expect(summaries()).toEqual([]);
        await wake(1);
        expect(summaries()).toEqual([
          { day: "2026-12-12", checked: count, unverified: 0 },
          { day: "2026-12-13", checked: count, unverified: 0 },
        ]);
        expect(alarms(lines)).toEqual([]);
      },
    );

    it("reads a work again an hour later when its own object failed for a moment", async () => {
      const { wake, summaries, lines } = nights(
        {
          [WORK_INTACT]: chainRows(WORK_INTACT),
          [WORK_PENDING]: chainRows(WORK_PENDING),
        },
        (work, hash, hour) =>
          hour === 0 && work === WORK_INTACT && isSegment(hash) ? TIMEOUT : null,
      );
      await wake(1);
      expect(summaries()).toEqual([]);
      await wake(1);
      expect(summaries()).toEqual([{ day: "2026-12-12", checked: 2, unverified: 0 }]);
      expect(alarms(lines)).toEqual([]);
    });

    it("does not take a work that is gone as proof that the storage answers", async () => {
      const { wake, summaries, lines } = nights(
        { [WORK_INTACT]: [], [WORK_PENDING]: chainRows(WORK_PENDING) },
        (_work, _hash, hour) => (hour < 5 ? TIMEOUT : null),
      );
      await wake(5);
      expect(summaries()).toEqual([]);
      await wake(1);
      expect(summaries()).toEqual([{ day: "2026-12-12", checked: 1, unverified: 0 }]);
      expect(alarms(lines)).toEqual([]);
    });
  });
});
