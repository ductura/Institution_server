// EVID-DNEVNI-ZIG: the worker's read of the evidence log. The rows are those
// of app.worker_evidence_log_entries (db/main/tests/320-worker-evidence-log.sql
// checks the function itself); here the reader cuts the signing time to the
// millisecond, refuses any other shape whole and keeps driver text out. Every
// id and digest is invented.
import { describe, expect, it } from "vitest";

import {
  createWorkerEvidenceLogSource,
  dailyRootJob,
  EvidenceLogSourceError,
  type WorkerEvidenceLogQuery,
} from "./index.ts";
import { createFakeSigner, createFakeStore, ORIGIN } from "./daily-root.fixture.ts";

const DOMAIN = "00000000-0000-4000-8000-00000000d0d0";
const INSTITUTION = "00000000-0000-4000-8000-0000000000e1";
const RECEIPT = "00000000-0000-4000-8000-000000000001";
const DIGEST = "a".repeat(64);
const FROM = new Date(0);
const TO = new Date("2026-11-21T00:00:00.000Z");

function source(answer: (text: string, values: readonly unknown[]) => unknown, domain = DOMAIN) {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const query: WorkerEvidenceLogQuery = async (text, values) => {
    calls.push({ text, values });
    return answer(text, values) as { rows: readonly unknown[] };
  };
  return { source: createWorkerEvidenceLogSource({ query, evidenceDomainId: domain }), calls };
}

const row = (overrides: Record<string, unknown> = {}) => ({
  receiptId: RECEIPT,
  acceptedAt: "2026-11-20T23:59:59.999999Z",
  digest: DIGEST,
  ...overrides,
});

describe("worker evidence log source", () => {
  it("reads the entries of the domain in [from, to) and cuts the time to the millisecond", async () => {
    const t = source(() => ({ rows: [row()] }));
    await expect(t.source.readEntries(FROM, TO, AbortSignal.timeout(1000))).resolves.toEqual([
      { receiptId: RECEIPT, acceptedAt: "2026-11-20T23:59:59.999Z", digest: DIGEST },
    ]);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.text).toContain("app.worker_evidence_log_entries");
    expect(t.calls[0]!.values).toEqual([DOMAIN, FROM.toISOString(), TO.toISOString()]);
  });

  it.each([
    ["an extra column", row({ extra: 1 })],
    ["a missing column", { receiptId: RECEIPT, acceptedAt: row().acceptedAt }],
    ["a receipt id that is not a uuid", row({ receiptId: "receipt-1" })],
    ["a time to the millisecond only", row({ acceptedAt: "2026-11-20T10:00:00.000Z" })],
    ["a time with an offset", row({ acceptedAt: "2026-11-20T10:00:00.000000+01:00" })],
    ["an upper-case digest", row({ digest: "A".repeat(64) })],
    ["a short digest", row({ digest: "a".repeat(63) })],
    ["null", null],
  ])("refuses the whole answer for %s", async (_name, bad) => {
    const t = source(() => ({ rows: [row(), bad] }));
    await expect(t.source.readEntries(FROM, TO, AbortSignal.timeout(1000))).rejects.toMatchObject({
      code: "log_row_invalid",
    });
  });

  it("names a failed query by its code, never by the driver's text", async () => {
    const t = source(() => {
      throw new Error("password authentication failed for user demo-worker");
    });
    const thrown = await t.source.readEntries(FROM, TO, AbortSignal.timeout(1000)).catch((e) => e);
    expect(thrown).toBeInstanceOf(EvidenceLogSourceError);
    expect((thrown as Error).message).toBe("log_unavailable");
  });

  it("asks nothing for a bad range or a domain that is not an evidence domain id", async () => {
    const t = source(() => ({ rows: [] }));
    for (const [from, to] of [
      [TO, FROM],
      [TO, TO],
      [new Date(Number.NaN), TO],
    ] as const) {
      await expect(t.source.readEntries(from, to, AbortSignal.timeout(1000))).rejects.toMatchObject(
        {
          code: "log_request_invalid",
        },
      );
    }
    const other = source(() => ({ rows: [] }), "not-a-domain");
    await expect(
      other.source.readEntries(FROM, TO, AbortSignal.timeout(1000)),
    ).rejects.toMatchObject({
      code: "log_request_invalid",
    });
    expect(t.calls).toHaveLength(0);
    expect(other.calls).toHaveLength(0);
  });

  it("gives the institution of the domain, none for an unknown one", async () => {
    const found = source(() => ({ rows: [{ institutionId: INSTITUTION }] }));
    await expect(found.source.institution()).resolves.toEqual({
      status: "found",
      institutionId: INSTITUTION,
    });
    expect(found.calls[0]!.text).toContain("app.worker_evidence_domain_institution");
    expect(found.calls[0]!.values).toEqual([DOMAIN]);
    await expect(
      source(() => ({ rows: [{ institutionId: null }] })).source.institution(),
    ).resolves.toEqual({
      status: "none",
    });
  });

  it.each([
    ["no row", { rows: [] }],
    ["two rows", { rows: [{ institutionId: INSTITUTION }, { institutionId: INSTITUTION }] }],
    ["not a uuid", { rows: [{ institutionId: "inst-1" }] }],
    ["no rows array", {}],
  ])("is unavailable for %s", async (_name, answer) => {
    await expect(source(() => answer).source.institution()).resolves.toMatchObject({
      status: "unavailable",
    });
  });

  it("feeds the daily checkpoint job, which stores the tree of the rows it read", async () => {
    const t = source(() => ({
      rows: [
        row({
          receiptId: "00000000-0000-4000-8000-000000000002",
          acceptedAt: "2026-11-20T08:00:00.000001Z",
        }),
        row(),
      ],
    }));
    const store = createFakeStore();
    const job = dailyRootJob({
      institutionId: INSTITUTION,
      origin: ORIGIN,
      readEntries: t.source.readEntries,
      signer: createFakeSigner(),
      store,
    });
    await expect(job.execute(TO, AbortSignal.timeout(1000))).resolves.toBe(2);
  });
});
