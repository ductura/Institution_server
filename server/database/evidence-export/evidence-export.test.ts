// NF-S-EVID-IZVOZ-SRV: the reader over a fake withActor that answers as RLS
// does. No session is unauthenticated; no package (another's work, a
// teacher's request, an unknown work) is not_found; a pending receipt is a
// row without one; a receipt that is not the segment's, its package's or its
// document's makes the read unavailable. Every id and value is invented.
import { describe, expect, it } from "vitest";

import { canonicalizeJcs } from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createEvidenceExportReader } from "./evidence-export.ts";

const TOKEN = "izmisljeni-token-studentice-a-0000000000001";
const DOCUMENT = "rad-demo-izvoz-0001";
const PACKAGE = "paket-demo-izvoz-0001";
const INSTITUTION = "9d4f1a2b-6c3e-4b57-8a90-1e2f3c4d5b6a";
const DOMAIN = "5e2b7c91-3f4a-4d68-9b1e-7a2c4f6d8e10";
const HASH_1 = "1".repeat(64);
const HASH_2 = "2".repeat(64);

const payload = (segmentHash: string, over: Record<string, unknown> = {}) => ({
  receiptSchema: "ductus-evidence-receipt-v2",
  receiptId: "potvrda-izmisljena-1",
  evidenceDomainId: DOMAIN,
  evidencePackageId: PACKAGE,
  documentId: DOCUMENT,
  revision: 1,
  clientTransactionId: "tx-izmisljena-1",
  principalId: "2a7e9c41-8b5d-4f36-a1c2-3d4e5f6a7b8c",
  sessionId: "sesija-izmisljena-1",
  segmentId: "odsjecak-izmisljen-1",
  segmentHash,
  predecessorSegmentHash: null,
  previousReceiptId: null,
  evidenceSchema: "ductus-evidence-segment-v2",
  evidenceProfileId: "profil-izmisljen",
  sequenceFrom: 1,
  sequenceTo: 1,
  eventCount: 1,
  payloadBytes: 100,
  acceptedAt: "2026-12-09T09:15:00.000Z",
  ...over,
});
const SIGNATURE = {
  algorithm: "Ed25519",
  keyId: "kljuc-izmisljen",
  keyVersion: "1",
  signatureEncoding: "raw",
  signatureBase64Url: "AAAA",
};

type Answers = {
  userId?: unknown;
  packages?: unknown[];
  segments?: unknown[];
  marks?: unknown[];
};

function fake(answers: Answers): WithActor {
  return (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(sql) {
        let rows: unknown[] = [];
        if (sql.includes("current_user_id"))
          rows = [{ userId: "userId" in answers ? answers.userId : "u" }];
        else if (sql.includes("FROM evidence.package")) rows = answers.packages ?? [];
        else if (sql.includes("FROM evidence.segment")) rows = answers.segments ?? [];
        else if (sql.includes("read_work_grade_marks")) rows = answers.marks ?? [];
        return { rows: rows as never[], rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
}

const PACKAGE_ROW = { packageId: PACKAGE, institutionId: INSTITUTION, domainId: DOMAIN };

describe("createEvidenceExportReader", () => {
  it("is unauthenticated without a person behind the session", async () => {
    const read = createEvidenceExportReader(fake({ userId: null }));
    expect(await read(TOKEN, DOCUMENT)).toEqual({ status: "unauthenticated" });
  });

  it("is not_found when RLS shows no package, and for a malformed id without a query", async () => {
    expect(await createEvidenceExportReader(fake({}))(TOKEN, DOCUMENT)).toEqual({
      status: "not_found",
    });
    let asked = false;
    const read = createEvidenceExportReader((async () => {
      asked = true;
    }) as unknown as WithActor);
    for (const id of ["", " rad", "rad\u0000", "r".repeat(257)]) {
      expect(await read(TOKEN, id)).toEqual({ status: "not_found" });
    }
    expect(asked).toBe(false);
  });

  it("lists segments in order, a pending one without a receipt", async () => {
    const read = createEvidenceExportReader(
      fake({
        packages: [PACKAGE_ROW],
        segments: [
          {
            segmentHash: HASH_1,
            payload: canonicalizeJcs(payload(HASH_1) as never),
            signature: SIGNATURE,
          },
          { segmentHash: HASH_2, payload: null, signature: null },
        ],
      }),
    );
    const answer = await read(TOKEN, DOCUMENT);
    expect(answer).toMatchObject({
      status: "found",
      source: {
        institutionId: INSTITUTION,
        evidencePackageId: PACKAGE,
        segments: [
          { segmentHash: HASH_1, receipt: { signature: SIGNATURE } },
          { segmentHash: HASH_2, receipt: null },
        ],
        keys: [],
      },
    });
  });

  const MARK_ROW = {
    gradeId: "00000000-0000-4000-8000-00000000a241",
    publishedAt: new Date("2026-12-10T08:00:00.000Z"),
    evidencePackageId: PACKAGE,
    segmentHash: HASH_1,
    segmentCount: 1,
  };

  it("gives the marks of the published grades (OC-241)", async () => {
    const read = createEvidenceExportReader(fake({ packages: [PACKAGE_ROW], marks: [MARK_ROW] }));
    expect(await read(TOKEN, DOCUMENT)).toMatchObject({
      status: "found",
      source: { gradeMarks: [{ ...MARK_ROW, publishedAt: "2026-12-10T08:00:00.000Z" }] },
    });
  });

  it.each([{ segmentHash: "x" }, { segmentCount: 0 }, { publishedAt: null }, { gradeId: "1" }])(
    "is unavailable for a malformed mark %o",
    async (over) => {
      const read = createEvidenceExportReader(
        fake({ packages: [PACKAGE_ROW], marks: [{ ...MARK_ROW, ...over }] }),
      );
      expect(await read(TOKEN, DOCUMENT)).toEqual({
        status: "unavailable",
        reason: "grade_mark_malformed",
      });
    },
  );

  it.each([
    ["another segment's receipt", payload(HASH_2)],
    ["another package's receipt", payload(HASH_1, { evidencePackageId: "paket-drugi" })],
    ["another document's receipt", payload(HASH_1, { documentId: "rad-drugi" })],
  ])("is unavailable for %s", async (_name, receipt) => {
    const read = createEvidenceExportReader(
      fake({
        packages: [PACKAGE_ROW],
        segments: [
          { segmentHash: HASH_1, payload: canonicalizeJcs(receipt as never), signature: SIGNATURE },
        ],
      }),
    );
    expect(await read(TOKEN, DOCUMENT)).toEqual({
      status: "unavailable",
      reason: "receipt_malformed",
    });
  });

  it("is unavailable for a receipt not stored as its own JCS", async () => {
    const read = createEvidenceExportReader(
      fake({
        packages: [PACKAGE_ROW],
        segments: [
          {
            segmentHash: HASH_1,
            payload: JSON.stringify(payload(HASH_1), null, 1),
            signature: SIGNATURE,
          },
        ],
      }),
    );
    expect(await read(TOKEN, DOCUMENT)).toEqual({
      status: "unavailable",
      reason: "receipt_malformed",
    });
  });
});
