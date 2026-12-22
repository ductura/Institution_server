// NF-PORTFELJ: the source of the process portfolio reads only the caller's own
// works, in one transaction, and never gives a shorter portfolio than asked.
// Two invented students and a teacher: the owner gets both records; the other
// student and the teacher of the work get the same not_found as an unknown
// assignment (C-23). Every token, id and text below is invented.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { PAYLOAD, sourceOf, TEXT } from "../../../test-support/portable-record/index.ts";
import type { SubmissionReceiptPayloadV2 } from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createPortfolioReader, MAX_PORTFOLIO_WORKS, portfolioSelectionOf } from "./portfolio.ts";

const OWNER = "izmisljeni-token-studentice-a-000000000000001";
const OTHER = "izmisljeni-token-studenta-b-0000000000000002";
const TEACHER = "izmisljeni-token-nastavnika-a-00000000000001";

const SECOND_TEXT = TEXT.replace("composting", "gardening");
const SECOND: SubmissionReceiptPayloadV2 = {
  ...PAYLOAD,
  submissionId: "0e9d8c7b-6a5f-4e3d-9c2b-1a0f9e8d7c6b",
  assignmentId: "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2910",
  documentId: "rad-izmisljeni-2",
  revision: 3,
  artifactSha256: createHash("sha256").update(SECOND_TEXT, "utf8").digest("hex"),
};

type Row = Record<string, unknown>;

const archiveRow = (payload: SubmissionReceiptPayloadV2, year: string, course: string): Row => ({
  assignmentId: payload.assignmentId,
  workId: payload.documentId,
  workKind: "text",
  assignmentTitle: `Izmišljeni zadatak ${payload.revision}`,
  courseName: course,
  academicYear: year,
});

async function database(change: { archive?: Row[]; state?: Row; zd401?: boolean } = {}) {
  const first = await sourceOf();
  const second = await sourceOf(SECOND, SECOND_TEXT);
  const byAssignment = new Map([
    [PAYLOAD.assignmentId, { payload: PAYLOAD, source: first, text: TEXT }],
    [SECOND.assignmentId, { payload: SECOND, source: second, text: SECOND_TEXT }],
  ]);
  const bySubmission = new Map([...byAssignment.values()].map((v) => [v.payload.submissionId, v]));
  // The database's archive order: newest academic year first.
  const archive = change.archive ?? [
    archiveRow(SECOND, "2026/2027", "Izmišljeni kolegij B"),
    archiveRow(PAYLOAD, "2025/2026", "Izmišljeni kolegij A"),
  ];
  const seen: string[] = [];
  let transactions = 0;
  const withActor = (async (token, fn) => {
    transactions += 1;
    if (change.zd401) throw Object.assign(new Error("not authenticated"), { code: "ZD401" });
    const own = token === OWNER;
    const tx: ActorTransaction = {
      async query(sql, values) {
        seen.push(sql.includes("student_archive") ? "archive" : String(values?.[0]));
        let rows: Row[];
        if (sql.includes("institution.student_archive")) {
          // As the function: only the caller's own works.
          rows = own ? archive : [];
        } else if (sql.includes("app.my_submission_state")) {
          const work = own ? byAssignment.get(String(values?.[0])) : undefined;
          rows = [
            change.state ??
              (work === undefined
                ? { state: "not_found", payload: null }
                : { state: "potvrdeno", payload: work.source.receiptPayload }),
          ];
        } else if (sql.includes("app.read_submission_receipt")) {
          const work = own ? bySubmission.get(String(values?.[0])) : undefined;
          rows = [
            work === undefined
              ? { outcome: "not_found" }
              : {
                  outcome: "found",
                  payload: work.source.receiptPayload,
                  digest: work.source.payloadDigestSha256,
                  signature: work.source.signature,
                },
          ];
        } else if (sql.includes("app.read_work_export")) {
          const work = [...byAssignment.values()].find((v) => v.payload.documentId === values?.[0]);
          rows = [{ outcome: "found", revision: String(values?.[1]), body: work!.text }];
        } else {
          rows = [
            {
              outcome: "match",
              keyBase64Url: (first.key as { keyBase64Url: string }).keyBase64Url,
              domain: PAYLOAD.evidenceDomainId,
              purpose: "receipt",
              validFrom: "2026-11-19T00:00:00.000Z",
              validTo: null,
              revokedAt: null,
            },
          ];
        }
        return { rows: rows as never[], rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { read: createPortfolioReader(withActor), seen, transactions: () => transactions };
}

const BOTH = [PAYLOAD.assignmentId, SECOND.assignmentId];

describe("createPortfolioReader", () => {
  it("gives the owner every named work in the archive's order, in one transaction", async () => {
    const db = await database();
    const read = await db.read(OWNER, BOTH);
    expect(read.status).toBe("found");
    if (read.status !== "found") return;
    expect(
      read.items.map((item) => [item.submissionId, item.academicYear, item.courseName]),
    ).toEqual([
      [SECOND.submissionId, "2026/2027", "Izmišljeni kolegij B"],
      [PAYLOAD.submissionId, "2025/2026", "Izmišljeni kolegij A"],
    ]);
    expect(read.items[1]!.record.text).toBe(TEXT);
    expect(read.items[0]!.record.text).toBe(SECOND_TEXT);
    expect(read.items[1]!.workId).toBe(PAYLOAD.documentId);
    expect(db.transactions()).toBe(1);
  });

  it("puts in only the works the student named", async () => {
    const db = await database();
    const read = await db.read(OWNER, [PAYLOAD.assignmentId]);
    expect(read.status === "found" && read.items.map((item) => item.submissionId)).toEqual([
      PAYLOAD.submissionId,
    ]);
    expect(db.seen).not.toContain(SECOND.assignmentId);
  });

  it.each([
    ["another student", OTHER],
    ["the teacher of the work", TEACHER],
  ])("answers %s not_found, as for an unknown assignment", async (_who, token) => {
    const db = await database();
    expect(await db.read(token, [PAYLOAD.assignmentId])).toEqual({ status: "not_found" });
    expect(await db.read(OWNER, ["11111111-2222-4333-8444-555555555555"])).toEqual({
      status: "not_found",
    });
  });

  it("never gives a shorter portfolio: one work that is not the caller's refuses the whole", async () => {
    const db = await database();
    expect(await db.read(OWNER, [...BOTH, "11111111-2222-4333-8444-555555555555"])).toEqual({
      status: "not_found",
    });
    // Nothing of a record is read before the selection is known to be the caller's.
    expect(db.seen).toEqual(["archive"]);
  });

  it.each([
    ["never submitted", { state: "none", payload: null }],
    ["waiting for its receipt", { state: "ceka", payload: null }],
    ["no longer a student of it", { state: "not_found", payload: null }],
  ])("refuses a work %s as not_found", async (_case, state) => {
    const db = await database({ state });
    expect(await db.read(OWNER, [PAYLOAD.assignmentId])).toEqual({ status: "not_found" });
  });

  it.each([
    ["an unknown state", { state: "drugo", payload: null }],
    ["a receipt that is not JSON", { state: "potvrdeno", payload: "{" }],
    ["a receipt without a submission id", { state: "potvrdeno", payload: "{}" }],
    ["a receipt that is an array", { state: "potvrdeno", payload: "[]" }],
  ])("is unavailable for %s", async (_case, state) => {
    const db = await database({ state });
    expect(await db.read(OWNER, [PAYLOAD.assignmentId])).toEqual({
      status: "unavailable",
      reason: "state_malformed",
    });
  });

  it("refuses a state whose receipt names a submission that is not the caller's", async () => {
    // The state names a submission the receipt read does not give the caller.
    const second = await sourceOf(SECOND, SECOND_TEXT);
    const db = await database({
      state: {
        state: "potvrdeno",
        payload: second.receiptPayload.replace(
          SECOND.submissionId,
          "0".repeat(8) + "-0000-4000-8000-000000000000",
        ),
      },
    });
    expect(await db.read(OWNER, [PAYLOAD.assignmentId])).toEqual({ status: "not_found" });
  });

  it.each([
    ["an assignment id that is not a UUID", { assignmentId: "x" }],
    ["an empty title", { assignmentTitle: "" }],
    ["an unknown kind of work", { workKind: "audio" }],
    ["an academic year of another form", { academicYear: "2026." }],
  ])("is unavailable for an archive row with %s", async (_case, column) => {
    const db = await database({
      archive: [{ ...archiveRow(PAYLOAD, "2025/2026", "Izmišljeni kolegij A"), ...column }],
    });
    expect(await db.read(OWNER, [PAYLOAD.assignmentId])).toEqual({
      status: "unavailable",
      reason: "archive_malformed",
    });
  });

  it("is unavailable when the archive lists an assignment twice", async () => {
    const row = archiveRow(PAYLOAD, "2025/2026", "Izmišljeni kolegij A");
    const db = await database({ archive: [row, { ...row, workId: "rad-izmisljeni-9" }] });
    expect(await db.read(OWNER, [PAYLOAD.assignmentId])).toEqual({
      status: "unavailable",
      reason: "archive_malformed",
    });
  });

  it("answers unauthenticated without a live session", async () => {
    const db = await database({ zd401: true });
    expect(await db.read(OWNER, [PAYLOAD.assignmentId])).toEqual({ status: "unauthenticated" });
  });

  it("refuses a selection outside its form before any transaction", async () => {
    const db = await database();
    const many = Array.from(
      { length: MAX_PORTFOLIO_WORKS + 1 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    for (const ids of [
      [],
      [PAYLOAD.assignmentId, PAYLOAD.assignmentId],
      [PAYLOAD.assignmentId.toUpperCase()],
      many,
    ]) {
      expect(await db.read(OWNER, ids)).toEqual({ status: "invalid" });
    }
    expect(db.transactions()).toBe(0);
    expect(portfolioSelectionOf(many.slice(0, MAX_PORTFOLIO_WORKS))).toHaveLength(
      MAX_PORTFOLIO_WORKS,
    );
  });
});
