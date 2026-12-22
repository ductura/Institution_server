// SRV-1109: the Merlin roster, its CSV and the read behind both routes. All
// names, texts and ids are invented.
import { describe, expect, it } from "vitest";

import {
  canonicalizeJcs,
  newNodeId,
  paragraphNode,
  textNode,
  type CanonicalDocument,
} from "../../../domain/index.ts";
import { merlinHr } from "../../../../locales/index.ts";
import type { SubmittedWorkSource } from "../../../database/index.ts";
import { renderNoticeFiles, sha256Hex } from "../files/index.ts";

import { isPassingFault } from "./fault.ts";
import {
  buildMerlinRoster,
  createMerlinRosterReader,
  merlinRosterCsv,
  type MerlinLabels,
  type MerlinRosterDeps,
  type RosterSubmission,
} from "./index.ts";

const LABELS: MerlinLabels = { ...merlinHr };
const quiet = () => {};
const MERLIN_CSV_HEADER = LABELS.csvHeader;
const A = "00000000-0000-4000-8000-0000000000a1";
const sid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const body = (text: string): string => {
  const doc: CanonicalDocument = {
    schemaVersion: 1,
    nodes: [
      paragraphNode(
        newNodeId(() => "00000000-0000-4000-8000-000000000001"),
        [textNode(text)],
      ),
    ],
  };
  return canonicalizeJcs(doc);
};

function student(
  n: number,
  familyName: string | null,
  givenName: string | null,
  revision: number | null,
): SubmittedWorkSource {
  return {
    studentId: sid(n),
    familyName,
    givenName,
    work:
      revision === null
        ? null
        : { documentId: `rad-${n}`, submitted: true, revision, body: body(`Izmišljeni rad ${n}`) },
  };
}
const submitted = (
  n: number,
  revision: number,
  afterDeadline = false,
): RosterSubmission & { documentId: string | null } => ({
  studentId: sid(n),
  documentId: `rad-${n}`,
  submitted: true,
  revision,
  requestedMinute: "2026-12-20T21:14:00.000Z",
  afterDeadline,
});
const open = (n: number): RosterSubmission & { documentId: string | null } => ({
  studentId: sid(n),
  documentId: null,
  submitted: false,
  revision: null,
  requestedMinute: null,
  afterDeadline: null,
});

const STUDENTS = [
  student(1, "Šimić", "Ana", 4),
  student(2, "Cvitan", "Iva", null),
  student(3, null, null, 2),
  student(4, "Čulić", "Ema", 3),
  student(5, "Sarić", "Bruno", 5),
  student(6, "Čulić", "Ante", null),
];
const SUBMISSIONS = [
  submitted(1, 4),
  open(2),
  submitted(3, 2, true),
  submitted(4, 3),
  submitted(5, 5),
  open(6),
];

describe("buildMerlinRoster", () => {
  it("orders by surname in the Croatian alphabet, then given name; no name pair last", async () => {
    const { rows } = await buildMerlinRoster(SUBMISSIONS, STUDENTS, LABELS, quiet);
    expect(rows.map((r) => [r.familyName, r.givenName])).toEqual([
      ["Cvitan", "Iva"],
      ["Čulić", "Ante"],
      ["Čulić", "Ema"],
      ["Sarić", "Bruno"],
      ["Šimić", "Ana"],
      [null, null],
    ]);
  });

  it("gives a student without a submission empty names and fingerprints", async () => {
    const { rows } = await buildMerlinRoster(SUBMISSIONS, STUDENTS, LABELS, quiet);
    expect(rows[0]).toEqual({
      familyName: "Cvitan",
      givenName: "Iva",
      submitted: false,
      submittedMinute: null,
      afterDeadline: null,
      pdfName: null,
      pdfSha256: null,
      docxName: null,
      docxSha256: null,
    });
  });

  it("names each file of the package and its fingerprint is of its bytes", async () => {
    const { rows, files } = await buildMerlinRoster(SUBMISSIONS, STUDENTS, LABELS, quiet);
    const byName = new Map(files.map((f) => [f.name, f.bytes]));
    const named = rows.filter((r) => r.submitted);
    expect(files).toHaveLength(named.length * 2);
    for (const row of named) {
      expect(sha256Hex(byName.get(row.pdfName!)!)).toBe(row.pdfSha256);
      expect(sha256Hex(byName.get(row.docxName!)!)).toBe(row.docxSha256);
    }
    expect(rows.find((r) => r.familyName === "Šimić")).toMatchObject({
      pdfName: "simic-ana-00000000.pdf",
      docxName: "simic-ana-00000000.docx",
      submittedMinute: "2026-12-20T21:14:00.000Z",
      afterDeadline: false,
    });
    expect(rows.at(-1)).toMatchObject({ pdfName: "student-00000000.pdf", afterDeadline: true });
    // Distinct documents, distinct fingerprints.
    expect(new Set(named.map((r) => r.pdfSha256)).size).toBe(named.length);
  });

  it("gives two students who would share a file name the whole id, so a name names one file", async () => {
    const twins = [
      student(1, null, null, 1),
      student(2, null, null, 1),
      student(3, "Anić", "Demo", 1),
    ];
    const { rows, files } = await buildMerlinRoster(
      [submitted(1, 1), submitted(2, 1), submitted(3, 1)],
      twins,
      LABELS,
      quiet,
    );
    expect(rows.map((r) => r.pdfName)).toEqual([
      "anic-demo-00000000.pdf",
      "student-00000000000040008000000000000001.pdf",
      "student-00000000000040008000000000000002.pdf",
    ]);
    expect(new Set(files.map((f) => f.name)).size).toBe(files.length);
  });

  it("has only the columns of D-286 and the files: no summary, reason or criterion", async () => {
    const { rows } = await buildMerlinRoster(SUBMISSIONS, STUDENTS, LABELS, quiet);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(
        [
          "afterDeadline",
          "docxName",
          "docxSha256",
          "familyName",
          "givenName",
          "pdfName",
          "pdfSha256",
          "submitted",
          "submittedMinute",
        ].sort(),
      );
    }
  });

  it.each([
    ["a student missing from the documents", SUBMISSIONS, STUDENTS.slice(1)],
    ["a student missing from the submissions", SUBMISSIONS.slice(1), STUDENTS],
    ["another submitted revision", [submitted(1, 5), ...SUBMISSIONS.slice(1)], STUDENTS],
    ["a submission without its document", [...SUBMISSIONS.slice(0, 5), submitted(6, 1)], STUDENTS],
  ])("throws on %s, never a partial roster", async (_, submissions, students) => {
    await expect(buildMerlinRoster(submissions, students, LABELS, quiet)).rejects.toThrow();
  });
});

const withCode = (code: string) => Object.assign(new Error("izmišljeni kvar"), { code });
const PASSING: [string, unknown][] = [
  ["a lost database connection", withCode("08006")],
  ["a reset connection", withCode("ECONNRESET")],
  ["a timeout", new DOMException("isteklo", "TimeoutError")],
  ["an aborted read", new DOMException("prekinuto", "AbortError")],
  ["a fault wrapped in another error", new Error("izrada", { cause: withCode("ETIMEDOUT") })],
];

describe("a submitted work without a PDF and DOCX", () => {
  const textV5 = canonicalizeJcs({
    ...JSON.parse(body("Izmišljeni rad")),
    schemaVersion: 5,
    sources: [],
  });
  const withBodies = (bodies: Record<number, string>) =>
    STUDENTS.map((s, i) =>
      bodies[i] === undefined ? s : { ...s, work: { ...s.work!, body: bodies[i] } },
    );

  it.each([
    ["slides", '{"documentKind":"slides","schemaVersion":1,"slides":[]}', "slides", []],
    ["a sheet", '{"kind":"spreadsheet","schemaVersion":1}', "sheet", []],
    ["a text of schema 5", textV5, "notMade", ["unsupported_version"]],
    ["an invalid snapshot", '{"schemaVersion":1}', "notMade", ["unreadable_document"]],
    ["a body that is not JSON", "nije zapis", "notMade", ["unreadable_document"]],
    ["a JSON body that is not an object", "null", "notMade", ["unreadable_document"]],
  ] as const)("%s keeps its row, with a notice as its files", async (_, stored, kind, reasons) => {
    const told: string[] = [];
    const { rows, files } = await buildMerlinRoster(
      SUBMISSIONS,
      withBodies({ 0: stored }),
      LABELS,
      (reason) => told.push(reason),
    );
    expect(told).toEqual(reasons);
    const row = rows.find((r) => r.familyName === "Šimić")!;
    expect(row).toMatchObject({
      submitted: true,
      submittedMinute: "2026-12-20T21:14:00.000Z",
      pdfName: "nema-datoteke-simic-ana-00000000.pdf",
      docxName: "nema-datoteke-simic-ana-00000000.docx",
    });
    const notice = await renderNoticeFiles(kind, LABELS.notice);
    const bytesOf = (name: string | null) => files.find((f) => f.name === name)!.bytes;
    expect(Buffer.from(bytesOf(row.pdfName)).equals(Buffer.from(notice.pdf))).toBe(true);
    expect(sha256Hex(bytesOf(row.pdfName))).toBe(row.pdfSha256);
    expect(sha256Hex(bytesOf(row.docxName))).toBe(row.docxSha256);
    // The DOCX parts are stored, so the text of the notice is readable in its bytes.
    const text = Buffer.from(bytesOf(row.docxName)).toString("utf8");
    const { notTheWork, kinds, notMade, whereToRead } = LABELS.notice;
    const said = [notTheWork, ...(kind === "notMade" ? [notMade] : [kinds[kind], whereToRead])];
    const places = said.map((sentence) => text.indexOf(sentence));
    expect(places[0]).toBeGreaterThan(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(text).not.toMatch(/Šimić|Ana/u);
    // Only slides and a sheet are named as a kind of work.
    expect(text.includes("Vrsta rada")).toBe(kind !== "notMade");
  });

  it("leaves every other row and file byte for byte the same", async () => {
    const before = await buildMerlinRoster(SUBMISSIONS, STUDENTS, LABELS, quiet);
    const mixed = await buildMerlinRoster(
      SUBMISSIONS,
      withBodies({ 0: '{"documentKind":"slides"}', 4: '{"kind":"spreadsheet"}' }),
      LABELS,
      quiet,
    );
    expect(mixed.studentIds).toEqual(before.studentIds);
    const changed = new Set(["Šimić", "Sarić"]);
    const others = (rows: typeof before.rows) => rows.filter((r) => !changed.has(r.familyName!));
    expect(others(mixed.rows)).toEqual(others(before.rows));
    expect(mixed.rows).toHaveLength(before.rows.length);
    const lines = (rows: typeof before.rows) =>
      merlinRosterCsv(rows, LABELS)
        .split("\r\n")
        .filter((line) => !/^(?:Šimić|Sarić),/u.test(line));
    expect(lines(mixed.rows)).toEqual(lines(before.rows));
    const kept = mixed.files.filter((f) => !f.name.startsWith("nema-datoteke-"));
    expect(kept).toHaveLength(4);
    for (const file of kept) {
      const same = before.files.find((f) => f.name === file.name)!;
      expect(Buffer.from(file.bytes).equals(Buffer.from(same.bytes))).toBe(true);
    }
  });

  const failingWith = (error: unknown) => ({
    ...LABELS,
    get exportLabels(): MerlinLabels["exportLabels"] {
      throw error;
    },
  });

  it("gives the could-not-be-made notice for a text the export fails to write", async () => {
    const told: string[] = [];
    const { rows, files } = await buildMerlinRoster(
      SUBMISSIONS,
      STUDENTS,
      failingWith(new TypeError("export failed")),
      (reason) => told.push(reason),
    );
    const names = rows.flatMap((r) => (r.pdfName === null ? [] : [r.pdfName]));
    expect(names).toHaveLength(4);
    expect(names.every((name) => name.startsWith("nema-datoteke-"))).toBe(true);
    expect(told).toEqual(Array(4).fill("render_failed"));
    const notice = await renderNoticeFiles("notMade", LABELS.notice);
    for (const file of files.filter((f) => f.name.endsWith(".docx"))) {
      expect(Buffer.from(file.bytes).equals(Buffer.from(notice.docx))).toBe(true);
    }
  });

  it.each(PASSING)("throws %s on, never a notice and never a report", async (_, error) => {
    const told: string[] = [];
    const built = buildMerlinRoster(SUBMISSIONS, STUDENTS, failingWith(error), (reason) =>
      told.push(reason),
    );
    await expect(built).rejects.toBe(error);
    expect(told).toEqual([]);
  });
});

describe("isPassingFault", () => {
  it.each(PASSING)("is true for %s", (_, error) => {
    expect(isPassingFault(error)).toBe(true);
  });

  const endless = new Error("krug");
  endless.cause = endless;
  it.each([
    ["an error of the export", new TypeError("export failed")],
    ["a refused argument", withCode("ERR_INVALID_ARG_TYPE")],
    ["compressed data that is not valid", withCode("Z_DATA_ERROR")],
    ["an error that is its own cause", endless],
    ["a thrown word", "greska"],
    ["nothing", undefined],
  ])("is false for %s", (_, error) => {
    expect(isPassingFault(error)).toBe(false);
  });
});

describe("merlinRosterCsv", () => {
  it("has the same rows and columns as the JSON, with a Croatian header", async () => {
    const { rows } = await buildMerlinRoster(SUBMISSIONS, STUDENTS, LABELS, quiet);
    const csv = merlinRosterCsv(rows, LABELS);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    const lines = csv.slice(1, -2).split("\r\n");
    expect(lines[0]).toBe(MERLIN_CSV_HEADER.join(","));
    expect(lines).toHaveLength(rows.length + 1);
    expect(lines[1]).toBe("Cvitan,Iva,ne,,,,,,");
    const simic = rows.find((r) => r.familyName === "Šimić")!;
    expect(lines[5]).toBe(
      [
        "Šimić",
        "Ana",
        "da",
        "2026-12-20T21:14:00.000Z",
        "ne",
        simic.pdfName,
        simic.pdfSha256,
        simic.docxName,
        simic.docxSha256,
      ].join(","),
    );
  });

  it("quotes a separator and neutralises a formula", () => {
    const row = {
      familyName: "=HYPERLINK(1)",
      givenName: 'Ana, "Mala"',
      submitted: false,
      submittedMinute: null,
      afterDeadline: null,
      pdfName: null,
      pdfSha256: null,
      docxName: null,
      docxSha256: null,
    };
    expect(merlinRosterCsv([row], LABELS).split("\r\n")[1]).toBe(
      `'=HYPERLINK(1),"Ana, ""Mala""",ne,,,,,,`,
    );
  });
});

describe("createMerlinRosterReader", () => {
  const extension = (reasonId: string | null, studentId: string | null) => ({
    id: "00000000-0000-4000-8000-0000000000f1",
    scope: studentId === null ? "all" : "one",
    studentId,
    previousDueAt: "2026-12-20T23:00:00.000Z",
    dueAt: "2026-12-27T23:00:00.000Z",
    reasonId,
    createdBy: "00000000-0000-4000-8000-0000000000c1",
    createdAt: "2026-11-21T09:15:00.000Z",
  });

  function deps(over: Partial<MerlinRosterDeps> = {}) {
    const calls: string[] = [];
    const base: Omit<MerlinRosterDeps, "labels"> = {
      extensions: async () => (
        calls.push("extensions"),
        {
          status: "read",
          extensions: [extension("justified", sid(1)), extension(null, null)],
        } as never
      ),
      submissions: async () => (
        calls.push("submissions"),
        { status: "ok", submissions: new Map([[A, SUBMISSIONS]]) }
      ),
      works: async () => (calls.push("works"), { status: "read", students: STUDENTS }),
    };
    return { calls, read: createMerlinRosterReader({ ...base, labels: LABELS, ...over }) };
  }

  it("answers the rows and only the caller's own extension reasons", async () => {
    const { read } = deps();
    const result = await read("izmisljeni-token", A, quiet);
    if (result.status !== "read") throw new Error(result.status);
    expect(result.roster.rows).toHaveLength(6);
    expect(result.extensionReasons).toEqual([
      { studentId: sid(1), dueAt: "2026-12-27T23:00:00.000Z", reasonId: "justified" },
    ]);
  });

  it("is not_found for another course, before it reads a submission or a text", async () => {
    const { read, calls } = deps({
      extensions: async () => ({ status: "not_found" }),
    });
    expect(await read("izmisljeni-token", A, quiet)).toEqual({ status: "not_found" });
    const second = deps({ extensions: async () => ({ status: "unauthorized" }) });
    expect(await second.read("izmisljeni-token", A, quiet)).toEqual({ status: "unauthorized" });
    expect(calls).toEqual([]);
    expect(second.calls).toEqual([]);
  });

  it("throws when the submissions cannot be read", async () => {
    const { read } = deps({
      submissions: async () => ({ status: "unavailable", reason: "rows_malformed" }),
    });
    await expect(read("izmisljeni-token", A, quiet)).rejects.toThrow();
  });
});
