// SRV-DNEVNIK-WORKER-PRAVA: the worker's reads for the nightly chain check
// over a scripted query. Every id, hash and text here is invented.
import { describe, expect, it, vi } from "vitest";

import {
  canonicalizeJcs,
  digestEvidenceReceiptPayloadV2,
  type EvidenceReceiptPayloadV2,
} from "../../domain/index.ts";

import {
  createWorkerNightlyChainSource,
  MAX_SIGNED_CHAIN_SEGMENTS,
  type WorkerSignedChain,
} from "./worker-nightly-chain.ts";

const DOMAIN = "3f9b2c71-8d4e-4a65-b0c3-7e1d5a9f2b84";
const INSTITUTION = "c7a1e5d3-2b9f-4c86-a4e0-6d3b8f1c9e27";
const FROM = new Date("2026-12-12T00:00:00.000Z");
const TO = new Date("2026-12-13T00:00:00.000Z");
const H = (letter: string) => letter.repeat(64);

function source(rows: unknown, fail = false) {
  const query = vi.fn(async (_text: string, _values: unknown[]) => {
    if (fail) throw new Error("connection to 10.0.0.9 refused for pkg-tajni");
    return { rows };
  });
  return {
    query,
    reads: createWorkerNightlyChainSource({ db: { query } as never, evidenceDomainId: DOMAIN }),
  };
}

const PAYLOAD: EvidenceReceiptPayloadV2 = {
  receiptSchema: "ductus-evidence-receipt-v2",
  receiptId: "potvrda-izmisljena-1",
  evidenceDomainId: DOMAIN,
  evidencePackageId: "pkg-a",
  documentId: "doc-izmisljeni",
  revision: 1,
  clientTransactionId: "tx-izmisljeni-1",
  principalId: "0b6e3a91-5c2d-4f78-9e14-a8d7c3f5b260",
  sessionId: "sesija-izmisljena",
  segmentId: "odsjecak-1",
  segmentHash: H("b"),
  predecessorSegmentHash: null,
  previousReceiptId: null,
  evidenceSchema: "ductus-evidence-segment-v2",
  evidenceProfileId: "standard-v1",
  sequenceFrom: 1,
  sequenceTo: 1,
  eventCount: 1,
  payloadBytes: 123,
  acceptedAt: "2026-12-12T08:00:00.000Z",
} as EvidenceReceiptPayloadV2;
const SIGNATURE = {
  algorithm: "Ed25519",
  keyId: "kljuc-izmisljeni",
  keyVersion: "1",
  signatureEncoding: "raw",
  signatureBase64Url: "A".repeat(86),
};

function row(position: number, over: Record<string, unknown> = {}) {
  return {
    position: String(position),
    institutionId: INSTITUTION,
    segmentHash: H(position === 1 ? "b" : "c"),
    headSegmentHash: H("c"),
    receiptPayload: canonicalizeJcs(PAYLOAD),
    receiptSignature: SIGNATURE,
    initialDocument: position === 1 ? '{"type":"doc"}' : null,
    ...over,
  };
}

describe("listChanged", () => {
  it("asks for the worker's domain and the window in ISO and returns the ids in order", async () => {
    const { reads, query } = source([
      { evidencePackageId: "pkg-a" },
      { evidencePackageId: "pkg-b" },
    ]);
    expect(await reads.listChanged(FROM, TO, null, 500)).toEqual({
      status: "found",
      ids: ["pkg-a", "pkg-b"],
    });
    expect(query.mock.calls[0]?.[0]).toContain("app.worker_packages_with_segments_between");
    expect(query.mock.calls[0]?.[1]).toEqual([
      DOMAIN,
      "2026-12-12T00:00:00.000Z",
      "2026-12-13T00:00:00.000Z",
      null,
      500,
    ]);
  });

  it("refuses a request it would not send, without asking the database", async () => {
    const bad: [Date, Date, string | null, number][] = [
      [TO, FROM, null, 10],
      [FROM, FROM, null, 10],
      [new Date(FROM.getTime() - 86_400_000), new Date(TO.getTime() + 1), null, 10],
      [new Date(Number.NaN), TO, null, 10],
      [FROM, TO, null, 0],
      [FROM, TO, null, 501],
      [FROM, TO, null, 1.5],
      [FROM, TO, "Pkg-A", 10],
      [FROM, TO, "pkg/../a", 10],
    ];
    for (const [from, to, after, limit] of bad) {
      const { reads, query } = source([]);
      expect(await reads.listChanged(from, to, after, limit)).toEqual({
        status: "unavailable",
        reason: "invalid_request",
      });
      expect(query).not.toHaveBeenCalled();
    }
    const query = vi.fn();
    const foreign = createWorkerNightlyChainSource({
      db: { query } as never,
      evidenceDomainId: "nije-uuid",
    });
    expect((await foreign.listChanged(FROM, TO, null, 10)).status).toBe("unavailable");
    expect(query).not.toHaveBeenCalled();
  });

  it("takes no answer that is not a forward page of ids", async () => {
    const answers: unknown[] = [
      [{ evidencePackageId: "pkg-b" }, { evidencePackageId: "pkg-a" }],
      [{ evidencePackageId: "pkg-a" }, { evidencePackageId: "pkg-a" }],
      [{ evidencePackageId: "pkg-a", institutionId: INSTITUTION }],
      [{ evidencePackageId: "PKG-A" }],
      [{ evidencePackageId: 7 }],
      [null],
      "not rows",
      [
        { evidencePackageId: "pkg-a" },
        { evidencePackageId: "pkg-b" },
        { evidencePackageId: "pkg-c" },
      ],
    ];
    for (const rows of answers) {
      const { reads } = source(rows);
      expect(await reads.listChanged(FROM, TO, null, 2)).toEqual({
        status: "unavailable",
        reason: "invalid_row",
      });
    }
    // An id at or before the cursor is not this page.
    const { reads } = source([{ evidencePackageId: "pkg-a" }]);
    expect((await reads.listChanged(FROM, TO, "pkg-a", 10)).status).toBe("unavailable");
  });

  it("compares ids by bytes, as the job does: pkg_ comes after pkg-z", async () => {
    const { reads } = source([{ evidencePackageId: "pkg-z" }, { evidencePackageId: "pkg_a" }]);
    expect(await reads.listChanged(FROM, TO, null, 10)).toEqual({
      status: "found",
      ids: ["pkg-z", "pkg_a"],
    });
  });

  it("gives a failed query as source_failed, without the driver's text", async () => {
    const { reads } = source([], true);
    const read = await reads.listChanged(FROM, TO, null, 10);
    expect(read).toEqual({ status: "unavailable", reason: "source_failed" });
    expect(JSON.stringify(read)).not.toContain("10.0.0.9");
  });
});

describe("readSignedChain", () => {
  it("reads the chain with the institution, the head, the starting text and each signed receipt with its digest", async () => {
    const { reads, query } = source([
      row(1),
      row(2, { receiptPayload: null, receiptSignature: null }),
    ]);
    const read = await reads.readSignedChain("pkg-a");
    expect(query.mock.calls[0]?.[0]).toContain("app.worker_package_signed_chain");
    expect(query.mock.calls[0]?.[1]).toEqual([DOMAIN, "pkg-a"]);
    expect(read.status).toBe("found");
    const chain = (read as { chain: WorkerSignedChain }).chain;
    expect(chain).toMatchObject({
      institutionId: INSTITUTION,
      headSegmentHash: H("c"),
      initialDocument: '{"type":"doc"}',
    });
    expect(chain.segments).toEqual([
      {
        segmentHash: H("b"),
        receipt: {
          payload: PAYLOAD,
          payloadDigestSha256: (await digestEvidenceReceiptPayloadV2(PAYLOAD)).sha256,
          signature: SIGNATURE,
        },
        receiptMismatch: null,
      },
      { segmentHash: H("c"), receipt: null, receiptMismatch: null },
    ]);
  });

  it("names the field of a signed receipt of another package or domain, passing the receipt on (SRV-DNEVNIK-WORKER-PRAVA)", async () => {
    const otherPackage = { ...PAYLOAD, evidencePackageId: "pkg-z" };
    const otherDomain = { ...PAYLOAD, evidenceDomainId: "7e2b9c40-1d5f-4a83-b6c9-0f4e8d3a2b71" };
    const { reads } = source([
      row(1, { receiptPayload: canonicalizeJcs(otherPackage) }),
      row(2, { receiptPayload: canonicalizeJcs(otherDomain) }),
    ]);
    const read = await reads.readSignedChain("pkg-a");
    expect(read.status).toBe("found");
    const { segments } = (read as { chain: WorkerSignedChain }).chain;
    expect(segments.map((segment) => segment.receiptMismatch)).toEqual([
      "evidencePackageId",
      "evidenceDomainId",
    ]);
    expect(segments[0]?.receipt).toMatchObject({ payload: otherPackage });
    // The receipt of pkg-a, read as pkg-b's, is not pkg-b's.
    const asOther = await source([row(1, { headSegmentHash: H("b") })]).reads.readSignedChain(
      "pkg-b",
    );
    expect((asOther as { chain: WorkerSignedChain }).chain.segments[0]?.receiptMismatch).toBe(
      "evidencePackageId",
    );
  });

  it("passes a receipt text that is not a canonical v2 payload on as stored, so the check names it", async () => {
    for (const text of ["{nije json", JSON.stringify(PAYLOAD, null, 2), '{"receiptSchema":"v1"}']) {
      const { reads } = source([row(1, { receiptPayload: text, headSegmentHash: H("b") })]);
      const read = await reads.readSignedChain("pkg-a");
      expect(read.status).toBe("found");
      expect((read as { chain: WorkerSignedChain }).chain.segments[0]).toEqual({
        segmentHash: H("b"),
        receipt: { payload: text, signature: SIGNATURE },
        receiptMismatch: null,
      });
    }
  });

  it("reads an unknown package, one of another domain and an empty chain alike as none", async () => {
    const { reads } = source([]);
    expect(await reads.readSignedChain("pkg-nema")).toEqual({ status: "none" });
  });

  it("refuses a package id it would not send", async () => {
    for (const id of ["", "Pkg-a", "pkg/../b", "a".repeat(129)]) {
      const { reads, query } = source([row(1)]);
      expect(await reads.readSignedChain(id)).toEqual({
        status: "unavailable",
        reason: "invalid_request",
      });
      expect(query).not.toHaveBeenCalled();
    }
  });

  it("takes no answer of another shape, out of order or from two snapshots", async () => {
    const answers: unknown[][] = [
      [row(2)],
      [row(1), row(3)],
      [{ ...row(1), extra: 1 }],
      [row(1, { institutionId: "nije-uuid" })],
      [row(1, { segmentHash: "B".repeat(64) })],
      [row(1, { headSegmentHash: null })],
      [row(1, { initialDocument: 5 })],
      [row(1, { receiptPayload: 5 })],
      [row(1, { receiptSignature: null })],
      [row(1, { receiptPayload: null })],
      [row(1), row(2, { headSegmentHash: H("d") })],
      [row(1), row(2, { institutionId: "1d7c5e93-4b2a-4f68-8c0e-3a9b7d1f5e42" })],
      [row(1), row(2, { initialDocument: '{"type":"doc"}' })],
    ];
    for (const rows of answers) {
      const { reads } = source(rows);
      expect(await reads.readSignedChain("pkg-a")).toEqual({
        status: "unavailable",
        reason: "invalid_row",
      });
    }
  });

  it("does not read a chain longer than the bound whole", async () => {
    const rows = Array.from({ length: MAX_SIGNED_CHAIN_SEGMENTS + 1 }, (_, i) => row(i + 1));
    const { reads } = source(rows);
    expect(await reads.readSignedChain("pkg-a")).toEqual({
      status: "unavailable",
      reason: "invalid_row",
    });
  });

  it("gives a failed query as source_failed", async () => {
    const { reads } = source([], true);
    expect(await reads.readSignedChain("pkg-a")).toEqual({
      status: "unavailable",
      reason: "source_failed",
    });
  });
});
