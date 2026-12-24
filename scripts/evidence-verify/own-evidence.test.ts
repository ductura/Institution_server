// NF-S-IZVOZ-SVE-SRV: the offline check of evidencija.json. A segment of
// another member and a receipt not signed yet are said, never a fault; a
// changed hash, receipt or order is. Every record here is invented.
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeSigner,
  signedRecord,
  type SignedRecord,
} from "../../test-support/evidence-export/index.ts";

import { OWN_EVIDENCE_USAGE, runOwnEvidenceVerify } from "./index.ts";

type Entry = Record<string, unknown>;

let record: SignedRecord;
beforeAll(async () => {
  record = await signedRecord();
});

const own = (index: number): Entry => ({
  segmentHash: record.segmentHashes[index],
  receipt: {
    payload: record.receipts[index]!.payload,
    signature: record.receipts[index]!.signature,
  },
});
const other = (index: number): Entry => ({
  segmentHash: record.segmentHashes[index],
  otherMember: true,
});
const pending = (index: number): Entry => ({
  segmentHash: record.segmentHashes[index],
  receipt: null,
});
const all = (entry: (index: number) => Entry) => record.segmentHashes.map((_, i) => entry(i));

const evidenceOf = (segments: Entry[], change: Entry = {}) => ({
  documentId: record.documentId,
  evidencePackageId: record.evidencePackageId,
  evidenceDomainId: record.keys[0]!.evidenceDomainId,
  segments,
  ...change,
});

/** The keys as kljucevi-potvrda.json lists them. */
const keysOf = (keys = record.keys) => ({
  keys: keys.map(({ keyId, keyVersion, evidenceDomainId, keyBase64Url, ...rest }) => ({
    keyId,
    keyVersion,
    evidenceDomainId,
    keyBase64Url,
    validFrom: rest.validFrom,
    validTo: rest.validTo,
    revokedAt: rest.revokedAt,
  })),
});

const ARGS = ["--own-evidence", "evidencija.json", "--keys", "kljucevi-potvrda.json"];
const run = (evidence: unknown, keys: unknown = keysOf(), argv = ARGS) =>
  runOwnEvidenceVerify(argv, (path) =>
    Promise.resolve(
      new TextEncoder().encode(JSON.stringify(path === "evidencija.json" ? evidence : keys)),
    ),
  );

describe("the check of one's own evidence file", () => {
  it("has a record of at least three segments to check", () => {
    expect(record.segmentHashes.length).toBeGreaterThanOrEqual(3);
  });

  it("confirms every receipt of individual work", async () => {
    const outcome = await run(evidenceOf(all(own)));
    expect(outcome).toMatchObject({ exitCode: 0, problem: null });
    expect(outcome.line).toContain(`provjerenih potvrda ${record.segmentHashes.length},`);
    expect(outcome.line).toContain("bez provjere potvrde) 0, bez potvrde 0");
  });

  it.each([0, 1, 2])("says, and does not fault, another member's segment %i", async (index) => {
    const outcome = await run(evidenceOf(all((i) => (i === index ? other(i) : own(i)))));
    expect(outcome).toMatchObject({ exitCode: 0, problem: null });
    expect(outcome.line).toContain("bez provjere potvrde) 1, bez potvrde 0");
  });

  it("says, and does not fault, a receipt that is not signed yet", async () => {
    const outcome = await run(evidenceOf(all((i) => (i === 1 ? pending(i) : own(i)))));
    expect(outcome).toMatchObject({ exitCode: 0, problem: null });
    expect(outcome.line).toContain("bez provjere potvrde) 0, bez potvrde 1");
  });

  it("finds a changed hash of another member's segment before an own one", async () => {
    const segments = all((i) => (i === 0 ? { ...other(0), segmentHash: "0".repeat(64) } : own(i)));
    expect((await run(evidenceOf(segments))).problem).toBe("chain_broken");
  });

  it("finds a segment that was dropped, also behind another member's", async () => {
    expect((await run(evidenceOf(all(own).slice(1)))).problem).toBe("chain_broken");
    expect((await run(evidenceOf([other(0), own(2)]))).problem).toBe("chain_broken");
  });

  it("finds a receipt under another segment's hash", async () => {
    const swapped = { ...own(0), segmentHash: record.segmentHashes[1] };
    expect((await run(evidenceOf([swapped]))).problem).toBe("receipt_not_for_segment");
  });

  it("finds a receipt of another package", async () => {
    const outcome = await run(evidenceOf(all(own), { evidencePackageId: "paket-drugi" }));
    expect(outcome.problem).toBe("receipt_not_for_segment");
  });

  it("finds a changed receipt, an unknown key and another work's receipt", async () => {
    const changed = own(0) as { receipt: { payload: object } };
    const receipt = {
      ...changed.receipt,
      payload: { ...changed.receipt.payload, acceptedAt: "2026-10-12T09:59:00.000Z" },
    };
    expect((await run(evidenceOf([{ ...changed, receipt }]))).problem).toBe("receipt_invalid");
    const foreignKeys = keysOf([makeSigner().key]);
    expect((await run(evidenceOf(all(own)), foreignKeys)).problem).toBe("receipt_invalid");
    const otherWork = evidenceOf(all(own), { documentId: "rad-drugi" });
    expect((await run(otherWork)).problem).toBe("receipt_invalid");
  });

  it("refuses another member's segment that carries more than its hash", async () => {
    const { receipt } = own(0);
    for (const extra of [{ receipt }, { receipt: null }, { sessionId: "x" }, { eventCount: 3 }]) {
      const outcome = await run(evidenceOf([{ ...other(0), ...extra }]));
      expect(outcome.problem).toBe("evidence_malformed");
    }
    const notTrue = await run(evidenceOf([{ ...other(0), otherMember: false }]));
    expect(notTrue.problem).toBe("evidence_malformed");
  });

  it("refuses malformed files and arguments without repeating their content", async () => {
    expect((await run({ marker: "OZNAKA" })).line).toBe("NEISPRAVNO: evidence_malformed");
    expect((await run(evidenceOf([]), { marker: "OZNAKA" })).problem).toBe("keys_malformed");
    expect((await run(evidenceOf([]), keysOf(), ["--own-evidence"])).line).toBe(OWN_EVIDENCE_USAGE);
    const missing = await runOwnEvidenceVerify(ARGS, () => Promise.resolve(null));
    expect(missing.problem).toBe("file_unreadable");
    const large = await runOwnEvidenceVerify(ARGS, () => Promise.resolve("too_large" as const));
    expect(large.problem).toBe("file_too_large");
  });
});
