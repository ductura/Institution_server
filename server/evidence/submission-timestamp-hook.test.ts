// EVID-ZIG-PREDAJE: submitWork hands the signed receipt's digest to the time
// stamping and answers the same whatever the stamping does. The database,
// the reconstruction and the receipt are scripted; ids and hashes are invented.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WithActor } from "../database/index.ts";

import { submitWork, type SubmissionDependencies } from "./submission.ts";

const INSTITUTION = "00000000-0000-4000-8000-0000000000a1";
const SUBMISSION = "00000000-0000-4000-8000-0000000000b2";
const ARTIFACT = "11".repeat(32);
const RECEIPT_DIGEST = "22".repeat(32);
const RECEIPT = { payload: {}, payloadDigestSha256: RECEIPT_DIGEST, signature: {} };

const issue = vi.hoisted(() => vi.fn());
vi.mock("./submission-record.ts", () => ({
  reconstructSubmissionRecord: async () => ({
    status: "reconstructed",
    outcome: {},
    record: {
      institutionId: "00000000-0000-4000-8000-0000000000a1",
      revision: 3,
      evidenceDomainId: "domain-demo",
      principalId: "principal-demo",
      documentId: "doc-demo",
      evidencePackageId: "package-demo",
    },
  }),
}));
vi.mock("./submission-decision.ts", () => ({
  decideSubmission: () => ({
    decision: "submit",
    artifactSha256: "11".repeat(32),
    evidenceHeadSegmentHash: "33".repeat(32),
    evidenceRecord: "complete",
  }),
}));
vi.mock("./submission-receipt.ts", () => ({ issueSubmissionReceiptV2: issue }));

const AT = "2026-12-04T10:00:00.000000Z";
/** A database row: column names as the database gives them (snake_case stays in strings). */
const row = (entries: [string, unknown][]) => ({ rows: [Object.fromEntries(entries)] });
const withActor = (async (_token: string, run: (tx: unknown) => unknown) =>
  run({
    query: async (sql: string) => {
      if (sql.includes("current_user_id")) return row([["user_id", "user-demo"]]);
      if (sql.includes("request_submission"))
        return row([
          ["outcome", "requested"],
          ["submission_request_id", "req-demo"],
          ["revision", 3],
        ]);
      if (sql.includes("record_submission"))
        return row([
          ["outcome", "recorded"],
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

const deps = (timeStamping?: SubmissionDependencies["timeStamping"]): SubmissionDependencies => ({
  withActor,
  payloads: {} as SubmissionDependencies["payloads"],
  signer: {} as SubmissionDependencies["signer"],
  timeStamping,
});

beforeEach(() => {
  issue.mockReset();
  issue.mockResolvedValue({ status: "signed", receipt: RECEIPT });
});

describe("submitWork and the receipt time stamp", () => {
  it("schedules the stamp of the signed receipt's digest for its submission and institution", async () => {
    const schedule = vi.fn();
    const outcome = await submitWork(deps({ schedule }), "token", {
      documentId: "doc-demo",
      revision: 3,
    });
    expect(outcome).toEqual({ status: "submitted", receipt: RECEIPT });
    expect(schedule).toHaveBeenCalledExactlyOnceWith({
      institutionId: INSTITUTION,
      submissionId: SUBMISSION,
      receiptSha256: RECEIPT_DIGEST,
    });
  });

  it("a stamping that throws never fails the submission", async () => {
    const schedule = vi.fn(() => {
      throw new Error("stamping down");
    });
    const outcome = await submitWork(deps({ schedule }), "token", {
      documentId: "doc-demo",
      revision: 3,
    });
    expect(outcome).toEqual({ status: "submitted", receipt: RECEIPT });
  });

  it("without a stamping the submission is as before", async () => {
    const outcome = await submitWork(deps(), "token", { documentId: "doc-demo", revision: 3 });
    expect(outcome).toEqual({ status: "submitted", receipt: RECEIPT });
  });

  it("schedules nothing when the receipt is not signed", async () => {
    issue.mockResolvedValue({ status: "unavailable", code: "signing" });
    const schedule = vi.fn();
    const outcome = await submitWork(deps({ schedule }), "token", {
      documentId: "doc-demo",
      revision: 3,
    });
    expect(outcome).toEqual({ status: "unavailable", stage: "signing", code: "signing" });
    expect(schedule).not.toHaveBeenCalled();
  });
});
