// R-203: no state of the record of origin refuses a submission. The text the
// database keeps is recorded first; the record decides only about the receipt,
// and about a submission whose saved text is not there. The database, the
// reconstruction and the receipt are scripted; ids and hashes are invented.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WithActor } from "../database/index.ts";

import type { EvidenceReconstructionOutcome } from "./evidence-reconstruction.ts";
import { submitWork, type SubmissionDependencies } from "./submission.ts";

const SUBMISSION = "00000000-0000-4000-8000-0000000000b2";
const ARTIFACT = "1".repeat(64);
const FOREIGN = "9".repeat(64);
const HEAD = { segmentHash: "3".repeat(64), segmentCount: 2 };
const AT = "2026-12-04T10:00:00.000000Z";

const issue = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());
vi.mock("./submission-record.ts", () => ({ reconstructSubmissionRecord: read }));
vi.mock("./submission-receipt.ts", () => ({ issueSubmissionReceiptV2: issue }));

const PROOF = {
  institutionId: "00000000-0000-4000-8000-0000000000a1",
  revision: 3,
  evidenceDomainId: "domain-demo",
  principalId: "principal-demo",
  documentId: "doc-demo",
  evidencePackageId: "package-demo",
};
const reconstructed = (outcome: unknown) => ({ status: "reconstructed", outcome, record: PROOF });
const row = (entries: [string, unknown][]) => ({ rows: [Object.fromEntries(entries)] });

/** The database: what app.record_requested_submission and app.record_submission answer. */
function database(saved: string, proven = "artifact_mismatch") {
  const calls: { kind: "saved" | "proven" | "stored"; values: unknown[] }[] = [];
  const withActor = (async (_token: string, run: (tx: unknown) => unknown) =>
    run({
      query: async (sql: string, values: unknown[] = []) => {
        if (sql.includes("current_user_id")) return row([["user_id", "user-demo"]]);
        if (sql.includes("request_submission"))
          return row([
            ["outcome", "requested"],
            ["submission_request_id", "req-demo"],
            ["revision", 3],
          ]);
        const kind = sql.includes("record_requested_submission")
          ? "saved"
          : sql.includes("record_submission")
            ? "proven"
            : sql.includes("recorded_submission_for_receipt")
              ? "stored"
              : "other";
        if (kind === "other") return { rows: [] };
        calls.push({ kind, values });
        if (kind !== "stored")
          return row([
            ["outcome", kind === "saved" ? saved : proven],
            ["submission_id", SUBMISSION],
          ]);
        return row([
          ["id", SUBMISSION],
          ["assignment_id", "assignment-demo"],
          ["assignment_version", 1],
          ["revision", "3"],
          ["artifact_hash", ARTIFACT],
          ["requested_at", AT],
          ["due_at", AT],
          ["after_deadline", false],
        ]);
      },
    })) as unknown as WithActor;
  const submit = () =>
    submitWork(
      {
        withActor,
        payloads: {} as SubmissionDependencies["payloads"],
        signer: {} as SubmissionDependencies["signer"],
        timeStamping: undefined,
      },
      "token",
      { documentId: "doc-demo", revision: 3 },
    );
  return { submit, calls };
}

beforeEach(() => {
  read.mockReset();
  issue.mockReset();
  issue.mockResolvedValue({
    status: "signed",
    receipt: { payload: {}, payloadDigestSha256: "2".repeat(64), signature: {} },
  });
});

const ONE_BREAK = { index: 1 } as never;
const STATES: [string, unknown, string][] = [
  [
    "path 2: segments that do not continue one another",
    { status: "discontinuity", discontinuity: ONE_BREAK },
    "record_discontinuous",
  ],
  [
    "path 2: breaks the text goes across",
    { status: "match_across_gaps", documentSha256: ARTIFACT, head: HEAD, breaks: [ONE_BREAK] },
    "record_discontinuous",
  ],
  [
    "path 3: a segment whose receipt is not signed yet",
    { status: "mismatch", reason: "receipt_missing", index: 1 },
    "segment_unsigned",
  ],
  [
    "path 4: a record that gives another text",
    { status: "mismatch", reason: "target_mismatch", index: 1 },
    "record_mismatch",
  ],
  [
    "path 4: a receipt of another work or author",
    { status: "mismatch", reason: "receipt_mismatch", index: 1 },
    "record_mismatch",
  ],
  ["a record without a single segment", { status: "no_evidence" }, "no_evidence"],
];

describe("submitWork records the saved text whatever the state of the record (R-203)", () => {
  it.each(STATES)("%s: recorded, the receipt waits", async (_name, outcome, code) => {
    read.mockResolvedValue(reconstructed(outcome as EvidenceReconstructionOutcome));
    const { submit, calls } = database("recorded");
    expect(await submit()).toEqual({ status: "unavailable", stage: "signing", code });
    expect(calls).toEqual([
      { kind: "saved", values: ["req-demo"] },
      { kind: "stored", values: ["req-demo", SUBMISSION] },
    ]);
    expect(issue).not.toHaveBeenCalled();
  });

  it("path 5: a record that cannot be read: recorded, the receipt waits", async () => {
    read.mockResolvedValue({ status: "unavailable", stage: "record", code: "record_failed" });
    const { submit, calls } = database("recorded");
    expect(await submit()).toMatchObject({ status: "unavailable", stage: "signing" });
    expect(calls.map((call) => call.kind)).toEqual(["saved", "stored"]);
    expect(issue).not.toHaveBeenCalled();
  });

  it("path 5: storage out of reach while the record is read: recorded before that", async () => {
    const { submit, calls } = database("recorded");
    read.mockImplementation(async () => {
      expect(calls.map((call) => call.kind)).toEqual(["saved", "stored"]);
      return reconstructed({ status: "unavailable", stage: "payload", reason: "x" });
    });
    expect(await submit()).toMatchObject({ status: "unavailable", stage: "signing" });
    expect(issue).not.toHaveBeenCalled();
  });

  it("path 6: a receipt that cannot be signed leaves the submission recorded, and the next click signs it", async () => {
    read.mockResolvedValue(
      reconstructed({ status: "match", documentSha256: ARTIFACT, head: HEAD }),
    );
    issue.mockResolvedValueOnce({ status: "unavailable", code: "signing" });
    const first = database("recorded");
    expect(await first.submit()).toEqual({
      status: "unavailable",
      stage: "signing",
      code: "signing",
    });
    expect(await database("existing").submit()).toMatchObject({ status: "submitted" });
  });

  it("a record that gives another text than the recorded one never gets a receipt", async () => {
    read.mockResolvedValue(reconstructed({ status: "match", documentSha256: FOREIGN, head: HEAD }));
    const { submit, calls } = database("recorded");
    expect(await submit()).toMatchObject({ status: "unavailable" });
    expect(calls.flatMap((call) => call.values)).not.toContain(FOREIGN);
    expect(issue).not.toHaveBeenCalled();
  });
});

describe("without the saved text the record is all there is (R-203)", () => {
  it.each(STATES)("%s: refused as before, nothing recorded", async (_name, outcome, reason) => {
    read.mockResolvedValue(reconstructed(outcome));
    const { submit, calls } = database("text_unavailable");
    expect(await submit()).toEqual({ status: "blocked", reason });
    expect(calls.map((call) => call.kind)).toEqual(["saved"]);
  });

  it("a record that gives the pinned text is recorded from it", async () => {
    read.mockResolvedValue(
      reconstructed({ status: "match", documentSha256: ARTIFACT, head: HEAD }),
    );
    const { submit, calls } = database("text_unavailable", "recorded");
    expect(await submit()).toMatchObject({ status: "submitted" });
    expect(calls[1]).toEqual({ kind: "proven", values: ["req-demo", ARTIFACT] });
  });

  it("a wrong hash is still refused by the database", async () => {
    read.mockResolvedValue(reconstructed({ status: "match", documentSha256: FOREIGN, head: HEAD }));
    const { submit } = database("text_unavailable");
    expect(await submit()).toEqual({ status: "blocked", reason: "record_mismatch" });
    expect(issue).not.toHaveBeenCalled();
  });
});

describe("what still stops a submission (R-203)", () => {
  it.each([
    ["unauthorized", { status: "not_found" }],
    ["another_outcome", { status: "unavailable", stage: "submission" }],
  ])("%s from the database is never a success and reads no record", async (outcome, expected) => {
    const { submit } = database(outcome);
    expect(await submit()).toMatchObject(expected);
    expect(read).not.toHaveBeenCalled();
  });
});
