// F4-1.1-4-6-SRV: the worker's read of a package carries the bound
// confirmation code of each signed submission, read in the same statement as
// the submissions (app.worker_student_data_export_confirmation_codes), and
// refuses a row where the receipt and its code do not go together. The
// database answers are faked; every value is invented.
import { describe, expect, it } from "vitest";

import { RECORDED_PRINT_VERSION } from "../../domain/index.ts";

import { createOwnStudentDataExportWorker, createStudentDataExportWorker } from "./index.ts";

const EXPORT_ID = "11111111-1111-4111-8111-111111111111";
const SIGNED = "c4a1e9d2-7b3f-4a65-8e0c-1f2d3b4c5a69";
const WAITING = "0b8a6f3e-2d1c-4e5f-9a7b-6c5d4e3f2a1b";
const ASSIGNMENT = "6f5e4d3c-2b1a-4c9d-8e7f-0a1b2c3d4e5f";
const CODE = "DK7M-4Q9P-X2HT-R8VN";

function row(
  submissionId: string,
  receipt: boolean,
  confirmationCode: unknown,
  elements: unknown = null,
) {
  return {
    submissionId,
    assignmentId: ASSIGNMENT,
    revision: "2",
    requestedAt: new Date("2026-11-20T10:58:00.123Z"),
    body: "Izmisljeni predani tekst.",
    payload: receipt ? '{"izmisljeno":true}' : null,
    digest: receipt ? "a".repeat(64) : null,
    signature: receipt ? { algorithm: "Ed25519" } : null,
    confirmationCode,
    elements,
  };
}

function worker(submissionRows: Record<string, unknown>[]) {
  const asked: string[] = [];
  const port = createStudentDataExportWorker({
    query: async (text: string) => {
      asked.push(text);
      return {
        rows: text.includes("worker_student_data_export_submissions") ? submissionRows : [],
      };
    },
  } as never);
  return { port, asked };
}

describe("createStudentDataExportWorker contents", () => {
  it("carries the code of a signed submission and none while the receipt waits", async () => {
    const { port, asked } = worker([row(SIGNED, true, CODE), row(WAITING, false, null)]);
    const read = await port.contents(EXPORT_ID);
    if (read.status !== "ok") throw new Error("unavailable");
    expect(read.contents.submissions.map((s) => [s.submissionId, s.confirmationCode])).toEqual([
      [SIGNED, CODE],
      [WAITING, null],
    ]);
    // The codes come from the worker's own read, joined by submission in one statement.
    const sql = asked.find((text) => text.includes("worker_student_data_export_submissions"))!;
    expect(sql).toContain("LEFT JOIN app.worker_student_data_export_confirmation_codes($1::uuid)");
    expect(sql).toContain("c.submission_id = s.submission_id");
  });

  it("carries the elements of a submission with a stored list and refuses a malformed one", async () => {
    const element = { kind: "dataset", name: "anketa.csv", version: 1, sha256: "4".repeat(64) };
    const { port, asked } = worker([
      row(SIGNED, true, CODE, [element]),
      row(WAITING, false, null, null),
    ]);
    const read = await port.contents(EXPORT_ID);
    if (read.status !== "ok") throw new Error("unavailable");
    expect(read.contents.submissions.map((s) => s.elements)).toEqual([[element], null]);
    const sql = asked.find((text) => text.includes("worker_student_data_export_submissions"))!;
    expect(sql).toContain(
      "LEFT JOIN app.worker_student_data_export_submission_contents($1::uuid) e",
    );
    expect(sql).toContain("e.submission_id = s.submission_id");
    for (const bad of [
      undefined,
      {},
      [{ ...element, version: 0 }],
      [{ ...element, sha256: "4" }],
    ]) {
      // `undefined` would take the default of row(): the column is then missing.
      const stored = { ...row(SIGNED, true, CODE), elements: bad };
      expect(await worker([stored]).port.contents(EXPORT_ID)).toEqual({ status: "unavailable" });
    }
  });

  it("refuses a receipt without its code, a code without a receipt and a malformed code", async () => {
    for (const bad of [
      row(SIGNED, true, null),
      row(WAITING, false, CODE),
      row(SIGNED, true, "dk7m-4q9p-x2ht-r8vn"),
      row(SIGNED, true, "DK7M-4Q9P-X2HT-R8VU"),
      row(SIGNED, true, undefined),
    ]) {
      expect(await worker([bad]).port.contents(EXPORT_ID)).toEqual({ status: "unavailable" });
    }
  });
});

// NF-S-IZVOZ-SVE-SRV with a team's shared document: whose segment a row is, and
// what the person is to the document, are the database's own words. A row that
// does not fit refuses the whole read instead of passing for the person's own.
describe("createOwnStudentDataExportWorker reads of a shared document", () => {
  const work = (workId: string) => ({
    workId,
    workKind: "text",
    assignmentId: ASSIGNMENT,
    assignmentTitle: "Izmisljeni zadatak",
    courseName: "Izmisljeni kolegij",
    academicYear: "2026/2027",
    latestRevision: null,
    latestBody: null,
    latestSavedAt: null,
  });
  const team = (over: Record<string, unknown> = {}) => ({
    documentId: "rad-tima",
    holder: false,
    submissionLeftOut: true,
    ...over,
  });
  const segment = (over: Record<string, unknown> = {}) => ({
    documentId: "rad-tima",
    packageId: "paket-tima",
    domainId: SIGNED,
    segmentHash: "a".repeat(64),
    payload: '{"izmisljeno":true}',
    signature: { algorithm: "Ed25519" },
    own: true,
    ...over,
  });
  const foreign = (over: Record<string, unknown> = {}) =>
    segment({ segmentHash: "b".repeat(64), payload: null, signature: null, own: false, ...over });

  const style = (over: Record<string, unknown> = {}) => ({
    documentId: "rad-tima",
    submissionId: null,
    citationStyle: "ieee",
    printVersion: null,
    ...over,
  });
  const STYLES = [style({ documentId: "rad-sam", citationStyle: "apa", printVersion: 1 }), style()];
  const reads = (
    teams: Record<string, unknown>[],
    evidence: Record<string, unknown>[],
    styles: Record<string, unknown>[] = STYLES,
    submissions: Record<string, unknown>[] = [],
  ) =>
    createOwnStudentDataExportWorker({
      query: async (text: string) => ({
        rows: text.includes("worker_own_student_data_export_works(")
          ? [work("rad-sam"), work("rad-tima")]
          : text.includes("worker_own_student_data_export_team_works(")
            ? teams
            : text.includes("worker_own_student_data_export_evidence(")
              ? evidence
              : text.includes("worker_own_student_data_export_citation_styles(")
                ? styles
                : text.includes("worker_own_student_data_export_submission_documents(")
                  ? submissions
                  : [],
      }),
    } as never).ownReads(EXPORT_ID);

  it("marks the shared document and tells the person's segments from the others'", async () => {
    const read = await reads([team()], [segment(), foreign()]);
    if (read.status !== "ok") throw new Error("unavailable");
    expect(read.reads.works.map((w) => [w.workId, w.team])).toEqual([
      ["rad-sam", null],
      ["rad-tima", { holder: false, submissionLeftOut: true }],
    ]);
    expect(read.reads.works[1]!.evidence!.segments).toEqual([
      {
        segmentHash: "a".repeat(64),
        own: true,
        receipt: { payload: '{"izmisljeno":true}', signature: { algorithm: "Ed25519" } },
      },
      { segmentHash: "b".repeat(64), own: false, receipt: null },
    ]);
  });

  it.each([
    ["a shared document that is not among the works", [team({ documentId: "rad-drugi" })], []],
    ["a shared document listed twice", [team(), team()], []],
    ["no word on who holds it", [team({ holder: null })], []],
    ["no word on a submission left out", [team({ submissionLeftOut: undefined })], []],
    ["no word on whose segment it is", [team()], [segment({ own: null })]],
    ["another member's receipt", [team()], [foreign({ payload: "{}", signature: {} })]],
    ["another member's segment in an individual work", [], [foreign({ documentId: "rad-sam" })]],
  ])("refuses %s", async (_what, teams, evidence) => {
    expect(await reads(teams, evidence)).toEqual({ status: "unavailable" });
  });

  // NOVO-7 (DAN-1679): the package prints a text only under the style the database gives for it.
  const SUBMISSION = "00000000-0000-4000-8000-0000000005e1";
  const submission = {
    submissionId: SUBMISSION,
    documentId: "rad-sam",
    artifactSha256: "a".repeat(64),
  };
  const ofSubmission = (over: Record<string, unknown> = {}) =>
    style({ documentId: "rad-sam", submissionId: SUBMISSION, printVersion: 1, ...over });

  it("gives every work and submission its style and print version", async () => {
    const read = await reads(
      [],
      [],
      [...STYLES, ofSubmission({ citationStyle: "stil-koji-dolazi", printVersion: 0 })],
      [submission],
    );
    if (read.status !== "ok") throw new Error("unavailable");
    expect(read.reads.works.map((w) => w.print)).toEqual([
      { citationStyle: "apa", printVersion: 1 },
      // Nothing holds: as of now.
      { citationStyle: "ieee", printVersion: RECORDED_PRINT_VERSION },
    ]);
    // A style this code does not know yet is printed as in the work's own export.
    expect(read.reads.submissionDocuments.map((d) => d.print)).toEqual([
      { citationStyle: "fpzg", printVersion: null },
    ]);
  });

  it.each([
    ["a work without a style", [STYLES[0]!, ofSubmission()]],
    ["a submission without a style", STYLES],
    [
      "the style of a submission of another work",
      [...STYLES, ofSubmission({ documentId: "rad-tima" })],
    ],
    [
      "the style of a work that is not listed",
      [...STYLES, ofSubmission(), style({ documentId: "x" })],
    ],
    ["a style twice", [...STYLES, ofSubmission(), style()]],
    ["a submission with no style in its row", [...STYLES, ofSubmission({ citationStyle: null })]],
    ["a submission with no print version", [...STYLES, ofSubmission({ printVersion: null })]],
    ["a print version that is no number", [...STYLES, ofSubmission({ printVersion: "1" })]],
  ])("refuses %s", async (_what, styles) => {
    expect(await reads([], [], styles, [submission])).toEqual({ status: "unavailable" });
  });
});
