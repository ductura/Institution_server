// SRV-DNEVNIK-WORKER-PRAVA over the migrated PostgreSQL: the nightly chain
// check reads through the two new functions under the ductus_worker role. A
// receipt committed by the evidence RPC and signed by the real signing worker
// comes back with its digest; the work of the day is listed for the worker's
// domain only; and a work whose segment object the storage does not hold is
// one alarm with its place, not a failed night; so is a stored receipt that
// names another package of the same domain, however well it is signed
// (SRV-DNEVNIK-WORKER-PRAVA). The key is only the fake
// port's ephemeral key; every person, document and key is invented
// (db/main/tests/fixtures).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import {
  createPendingReceiptObjectSource,
  createPendingReceiptQueue,
  createPendingReceiptStore,
  createWorkerNightlyChainSource,
  readReceiptKeys,
} from "../../database/index.ts";
import {
  createSignPendingReceipt,
  nightlyChainCheckJob,
  type ChainStepReplayers,
  type NightlyChainAlarm,
  type NightlyChainCheckSummary,
} from "../../evidence/index.ts";
import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { testSigner } from "../../../test-support/pending-receipt/index.ts";
import { createReceiptSigningWorker } from "../signing/index.ts";

import { createNightlyChainReader } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const DOMAIN = "00000000-0000-4000-8000-0000000000d1";
const OTHER_DOMAIN = "00000000-0000-4000-8000-0000000000d2";
const KEY_ID = "kljuc-nocne-provjere-izmisljeni";
const DAY_MS = 86_400_000;

/** The fixture of the evidence RPC tests, with its `\ir` of the institution inlined. */
function evidenceFixture(): string {
  const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
  const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8");
  return evidence.replace(/^\\ir institution\.inc$/mu, () => institution);
}

/** The worker's login: every statement runs as ductus_worker, as in its own pool. */
function asWorker(db: TestDatabase) {
  return {
    async query(text: string, values?: unknown[]) {
      await db.exec("SET LOCAL ROLE ductus_worker");
      try {
        return await db.query(text, values);
      } finally {
        await db.exec("RESET ROLE");
      }
    },
  };
}

it("reads the signed chain of the day's work through the worker's functions and alarms a missing segment", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(evidenceFixture());
    const port = testSigner(KEY_ID);
    await db.exec("SET LOCAL ROLE ductus_evidence");
    await db.query(
      `INSERT INTO evidence.signing_key (key_id, key_version, evidence_domain_id, institution_id,
         purpose, algorithm, key_base64url, valid_from, valid_to, revoked_at)
       VALUES ($1, '1', $2, pg_temp.id('fak_a'), 'receipt', 'Ed25519', $3,
         date_trunc('minute', now()) - interval '1 day', NULL, NULL)`,
      [KEY_ID, DOMAIN, port.key().keyBase64Url],
    );
    await db.exec("RESET ROLE");
    const committed = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
         repeat('a', 64), repeat('d', 64), repeat('b', 64)) AS outcome`,
    );
    expect(committed.rows[0]?.outcome).toBe("reserved");
    const worker = asWorker(db);

    // Pending: the chain comes back without a receipt.
    const source = createWorkerNightlyChainSource({
      db: worker as never,
      evidenceDomainId: DOMAIN,
    });
    const pending = await source.readSignedChain("pkg-a");
    expect(pending.status === "found" && pending.chain.segments).toEqual([
      { segmentHash: "b".repeat(64), receipt: null, receiptMismatch: null },
    ]);

    // The real signing worker signs it.
    const signing = createReceiptSigningWorker({
      queue: createPendingReceiptQueue(worker as never),
      store: createPendingReceiptStore(worker as never),
      objects: createPendingReceiptObjectSource(worker as never),
      locator: {
        storageRefFor: async () => ({ status: "ok", storageRef: "synthetic://pkg-a/request-1" }),
      },
      presence: { headImmutable: async () => ({ status: "present" }) },
      signer: port.provider,
      log: () => undefined,
      config: { signTimeoutMs: 5_000 },
    });
    expect((await signing.runPass())?.summary.receipts.signed).toBe(1);

    const institution = (await db.query<{ id: string }>("SELECT pg_temp.id('fak_a')::text AS id"))
      .rows[0]!.id;
    const signed = await source.readSignedChain("pkg-a");
    expect(signed.status).toBe("found");
    if (signed.status !== "found") return;
    expect(signed.chain).toMatchObject({
      institutionId: institution,
      headSegmentHash: "b".repeat(64),
      initialDocument: null,
    });
    expect(signed.chain.segments[0]?.receipt).toMatchObject({
      payload: {
        evidencePackageId: "pkg-a",
        segmentHash: "b".repeat(64),
        evidenceDomainId: DOMAIN,
      },
      payloadDigestSha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
      signature: { keyId: KEY_ID, algorithm: "Ed25519" },
    });
    expect(await source.readSignedChain("pkg-b")).toEqual({ status: "none" });

    // The day of acceptance lists pkg-a for its domain only.
    const accepted = (
      await db.query<{ at: Date }>(
        "SELECT accepted_at AS at FROM evidence.segment WHERE evidence_package_id = 'pkg-a'",
      )
    ).rows[0]!.at;
    const from = new Date(Math.floor(accepted.getTime() / DAY_MS) * DAY_MS);
    const slot = new Date(from.getTime() + DAY_MS);
    expect(await source.listChanged(from, slot, null, 500)).toEqual({
      status: "found",
      ids: ["pkg-a"],
    });
    expect(await source.listChanged(slot, new Date(slot.getTime() + DAY_MS), null, 500)).toEqual({
      status: "found",
      ids: [],
    });
    const other = createWorkerNightlyChainSource({
      db: worker as never,
      evidenceDomainId: OTHER_DOMAIN,
    });
    expect(await other.listChanged(from, slot, null, 500)).toEqual({ status: "found", ids: [] });
    expect(await other.readSignedChain("pkg-a")).toEqual({ status: "none" });

    // The check of that night: the synthetic segment has no object in storage, so one alarm.
    const reads = createNightlyChainReader({
      evidenceDomainId: DOMAIN,
      source,
      readKeys: async () => {
        const read = await readReceiptKeys(worker as never, DOMAIN);
        return read.status === "ok"
          ? { status: "ok", keys: read.keys }
          : { status: "unavailable", reason: read.reason };
      },
      payloads: { readImmutable: async () => ({ status: "not_found" }) },
    });
    const alarms: NightlyChainAlarm[] = [];
    const reports: NightlyChainCheckSummary[] = [];
    const job = nightlyChainCheckJob({
      evidenceDomainId: DOMAIN,
      ...reads,
      // Never reached: the check stops at the missing segment.
      replayers: {} as ChainStepReplayers,
      alarm: (event) => alarms.push(event),
      report: (summary) => reports.push(summary),
    });
    expect(await job.candidates(slot, new AbortController().signal)).toBe(1);
    expect(reports[0]).toMatchObject({
      checked: 1,
      broken: 1,
      gone: 0,
      unverified: 0,
      pendingSegments: 0,
    });
    expect(alarms).toEqual([
      {
        day: from.toISOString().slice(0, 10),
        evidencePackageId: "pkg-a",
        problem: "invalid_segment",
        at: { segment: 1, sequence: null, detail: null },
      },
    ]);
  } finally {
    await db.close();
  }
});

it("alarms a signed receipt stored for a segment that names another package of the same domain", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(evidenceFixture());
    const port = testSigner(KEY_ID);
    await db.exec("SET LOCAL ROLE ductus_evidence");
    await db.query(
      `INSERT INTO evidence.signing_key (key_id, key_version, evidence_domain_id, institution_id,
         purpose, algorithm, key_base64url, valid_from, valid_to, revoked_at)
       VALUES ($1, '1', $2, pg_temp.id('fak_a'), 'receipt', 'Ed25519', $3,
         date_trunc('minute', now()) - interval '1 day', NULL, NULL)`,
      [KEY_ID, DOMAIN, port.key().keyBase64Url],
    );
    await db.exec("RESET ROLE");
    const committed = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
         repeat('a', 64), repeat('d', 64), repeat('b', 64)) AS outcome`,
    );
    expect(committed.rows[0]?.outcome).toBe("reserved");

    // A second receipt of the same segment, stored first, whose text names another (invented)
    // package of the same domain, signed under the domain's key.
    const stored = (
      await db.query<{ text: string }>(
        "SELECT receipt_payload AS text FROM evidence.receipt WHERE evidence_package_id = 'pkg-a'",
      )
    ).rows[0]!.text;
    // The same canonical text with the package and the receipt id changed in place (the keys keep
    // their JCS order).
    const foreignId = randomUUID();
    const { receiptId } = JSON.parse(stored) as { receiptId: string };
    const foreign = stored
      .replace('"evidencePackageId":"pkg-a"', '"evidencePackageId":"pkg-tudi"')
      .replace(`"receiptId":"${receiptId}"`, `"receiptId":"${foreignId}"`);
    expect(foreign).not.toContain("pkg-a");
    expect(foreign).toContain(foreignId);
    await db.exec("SET LOCAL ROLE ductus_evidence");
    await db.query(
      `INSERT INTO evidence.receipt (id, evidence_package_id, institution_id, evidence_domain_id,
         segment_id, principal_id, client_request_id, previous_receipt_id, payload_sha256,
         descriptor, receipt_payload, status, created_at)
       SELECT $2::uuid, r.evidence_package_id, r.institution_id, r.evidence_domain_id,
              r.segment_id, r.principal_id, 'request-tudi', r.previous_receipt_id, r.payload_sha256,
              r.descriptor, $1, 'pending_signature', r.created_at - interval '1 second'
         FROM evidence.receipt r WHERE r.evidence_package_id = 'pkg-a'`,
      [foreign, foreignId],
    );
    await db.exec("RESET ROLE");

    const worker = asWorker(db);
    const signing = createReceiptSigningWorker({
      queue: createPendingReceiptQueue(worker as never),
      store: createPendingReceiptStore(worker as never),
      objects: createPendingReceiptObjectSource(worker as never),
      locator: {
        storageRefFor: async () => ({ status: "ok", storageRef: "synthetic://pkg-a/request-1" }),
      },
      presence: { headImmutable: async () => ({ status: "present" }) },
      signer: port.provider,
      log: () => undefined,
      config: { signTimeoutMs: 5_000 },
    });
    // The signing worker signs the work's own receipt and holds the other one: no segment object
    // is found for the package it names ...
    expect((await signing.runPass())?.summary.receipts).toMatchObject({ signed: 1, held: 1 });
    // ... so it is signed here by the area's own signing step over the worker's store and the
    // domain's key, with an object check that answers present, as a signer that erred would.
    const signForeign = createSignPendingReceipt({
      signer: port.provider,
      store: createPendingReceiptStore(worker as never),
      checkObject: async () => ({ status: "present" }),
      signTimeoutMs: 5_000,
    });
    expect(await signForeign({ receiptId: foreignId, receiptPayloadText: foreign })).toMatchObject({
      status: "signed",
    });

    const source = createWorkerNightlyChainSource({
      db: worker as never,
      evidenceDomainId: DOMAIN,
    });
    const read = await source.readSignedChain("pkg-a");
    expect(read.status === "found" && read.chain.segments[0]).toMatchObject({
      receipt: { payload: { evidencePackageId: "pkg-tudi", evidenceDomainId: DOMAIN } },
      receiptMismatch: "evidencePackageId",
    });

    const accepted = (
      await db.query<{ at: Date }>(
        "SELECT accepted_at AS at FROM evidence.segment WHERE evidence_package_id = 'pkg-a'",
      )
    ).rows[0]!.at;
    const from = new Date(Math.floor(accepted.getTime() / DAY_MS) * DAY_MS);
    const slot = new Date(from.getTime() + DAY_MS);
    const reads = createNightlyChainReader({
      evidenceDomainId: DOMAIN,
      source,
      readKeys: async () => {
        const keys = await readReceiptKeys(worker as never, DOMAIN);
        return keys.status === "ok"
          ? { status: "ok", keys: keys.keys }
          : { status: "unavailable", reason: keys.reason };
      },
      payloads: { readImmutable: async () => ({ status: "not_found" }) },
    });
    const alarms: NightlyChainAlarm[] = [];
    const job = nightlyChainCheckJob({
      evidenceDomainId: DOMAIN,
      ...reads,
      // Never reached: the receipt of another package is the alarm.
      replayers: {} as ChainStepReplayers,
      alarm: (event) => alarms.push(event),
    });
    // One alarm for that work, not a failed night.
    expect(await job.candidates(slot, new AbortController().signal)).toBe(1);
    expect(alarms).toEqual([
      {
        day: from.toISOString().slice(0, 10),
        evidencePackageId: "pkg-a",
        problem: "receipt_segment_mismatch",
        at: { segment: 1, sequence: null, detail: "evidencePackageId" },
      },
    ]);
  } finally {
    await db.close();
  }
});
