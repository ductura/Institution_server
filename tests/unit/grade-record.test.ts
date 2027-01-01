// OC-83: the files of the grade record are deterministic, listed with their SHA-256 and checked
// offline; what is missing is said in words. Every course, title and text below is invented.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { messagesHr } from "../../locales/index.ts";

import {
  buildGradeRecordFiles,
  GRADE_RECORD_FILES,
  verifyGradeRecord,
  type GradeRecordInput,
} from "../../server/domain/export-snapshot/index.ts";

const LABELS = messagesHr.evidenceExport.gradeRecord;
const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const TEXT = '{"izmišljeni":"tekst"}';
const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const grade = (n: number, change: Partial<GradeRecordInput["grades"][number]> = {}) => ({
  id: ID(n),
  grade: "4" as const,
  previousGrade: null,
  reason: null,
  justificationId: ID(8),
  publishedAt: "2026-12-10T10:00:00.000Z",
  points: { value: 17.5, max: 20 },
  previousPoints: null,
  rubricVersion: 0,
  justificationRubricVersion: 0,
  ...change,
});
const comment = (change: Partial<GradeRecordInput["comments"][number]> = {}) => ({
  threadId: ID(7),
  position: 1,
  authorRole: "teacher" as const,
  body: "Izmišljeni komentar.",
  createdAt: "2026-12-09T09:05:00.000Z",
  deletedAt: null,
  state: "open" as const,
  confirmed: false,
  revision: 1,
  kind: "must" as const,
  anchor: { type: "node", nodeId: ID(6), quote: "izmišljeni odlomak" },
  also: null,
  place: null,
  suggestion: { text: "Novi tekst.", state: "offered" },
  ...change,
});
const INPUT: GradeRecordInput = {
  documentId: "rad-1",
  work: {
    courseName: "Izmišljeni kolegij",
    academicYear: "2026/2027",
    assignmentTitle: "Izmišljeni {course} esej",
    workKind: "text",
  },
  grades: [grade(1)],
  justification: {
    id: ID(8),
    rubricVersion: 0,
    criteria: null,
    selectedLevels: [{ criterionId: "sources", level: 1 }],
    feedback: "Izmišljeno obrazloženje.",
    publishedAt: "2026-12-10T09:00:00.000Z",
  },
  submission: {
    revision: 3,
    requestedAt: "2026-12-08T08:00:00.123456Z",
    text: TEXT,
    receipt: {
      submissionId: ID(5),
      signedAt: "2026-12-08T08:01:00.000000Z",
      artifactSha256: sha256(TEXT),
      digestSha256: "f".repeat(64),
    },
  },
  comments: [comment()],
  declaration: {
    formText: "Izmišljeni obrazac.",
    payload: {
      confirmedAt: "2026-12-08T07:59:00.000000Z",
      humanHelp: { entries: [{ text: "Izmišljena pomoć." }] },
      ai: { use: "used", declaredTools: [{ toolLabel: "Izmišljeni alat" }] },
    },
    sha256: "e".repeat(64),
    questionAnswer: { questionText: "Izmišljeno pitanje?", text: "Izmišljeni odgovor." },
    mismatchExplanation: "Izmišljeno objašnjenje.",
    reflection: "Izmišljeni osvrt.",
  },
};

function build(change: Partial<GradeRecordInput> = {}) {
  const built = buildGradeRecordFiles({ ...INPUT, ...change }, LABELS);
  if (built.status !== "built") throw new Error(built.reason);
  const files = new Map(built.files.map((file) => [file.name, file.data]));
  const text = (name: string) => new TextDecoder().decode(files.get(name));
  return {
    files,
    text,
    json: (name: string) => JSON.parse(text(name)) as Record<string, unknown>,
    readable: text(GRADE_RECORD_FILES.readable),
  };
}

describe("buildGradeRecordFiles", () => {
  it("lists every other file with its size and hash, manifest first, and holds offline", () => {
    const { files, json } = build();
    expect([...files.keys()]).toEqual([
      "manifest.json",
      "zapis-ocjene.txt",
      "ocjena.json",
      "rubrika.json",
      "komentari.json",
      "izjava.json",
      "rad.json",
      "procitaj-me.txt",
    ]);
    expect(json("manifest.json")).toEqual({
      format: "ductura.grade-record.v1",
      documentId: "rad-1",
      gradeId: ID(1),
      rubricVersion: 0,
      files: [...files]
        .slice(1)
        .map(([name, data]) => ({ name, size: data.byteLength, sha256: sha256(data) })),
    });
    expect(verifyGradeRecord(files)).toBeNull();
    expect([...build().files]).toEqual([...files]);
  });

  it("says the grade, rubric, comments and declaration in words, with no placeholder left", () => {
    const { readable } = build();
    for (const line of [
      // A placeholder in the teacher's own text is text, never filled in.
      "Zapis ocjene: Izmišljeni {course} esej",
      "Ocjena: vrlo dobar (4) · 17,5 od 20 bodova",
      "Objavljena: 2026-12-10 10:00 UTC",
      "Službena ocjena je ona u ISVU-u.",
      `Predana verzija: 3, 2026-12-08 08:00 UTC, otisak teksta (SHA-256) ${sha256(TEXT)}`,
      "Izvori i citiranje: dobro",
      "Jezik i stil: nije označeno",
      "Izmišljeno obrazloženje.",
      "2026-12-09 09:05 UTC, nastavnik, otvoreno: [mora se popraviti] Izmišljeni komentar.",
      "  uz tekst: „izmišljeni odlomak”",
      "  prijedlog teksta: Novi tekst.",
      "AI alat: korišten",
      "Navedeni alat: Izmišljeni alat",
      "Navedena pomoć: Izmišljena pomoć.",
      "Pitanje nastavnika: Izmišljeno pitanje?",
      "Odgovor: Izmišljeni odgovor.",
      "Objašnjenje razlike: Izmišljeno objašnjenje.",
      "Osvrt: Izmišljeni osvrt.",
    ]) {
      expect(readable.split("\n")).toContain(line);
    }
    expect(readable.replace("{course}", "")).not.toMatch(/\{[a-zA-Z0-9]+\}/u);
  });

  it("writes what is missing as missing, without an empty rad.json", () => {
    const { files, json, readable } = build({
      submission: null,
      comments: [],
      declaration: null,
      justification: { ...INPUT.justification, feedback: null },
    });
    expect(files.has("rad.json")).toBe(false);
    expect(json("izjava.json")).toEqual({ declaration: null });
    expect(json("ocjena.json").submission).toBeNull();
    for (const line of [
      "Rad sada nema važeću predaju.",
      "Nema komentara.",
      "Uz predaju nema izjave.",
      "Nastavnik nije napisao obrazloženje.",
    ]) {
      expect(readable.split("\n")).toContain(line);
    }
    expect(verifyGradeRecord(files)).toBeNull();
  });

  it("names a later submission, justification and another rubric version", () => {
    const { json, readable } = build({
      grades: [
        grade(1, { publishedAt: "2026-12-01T10:00:00.000Z", grade: "3", points: null }),
        grade(2, {
          previousGrade: "3",
          reason: "Izmišljeni razlog.",
          publishedAt: "2026-12-08T07:00:00.000Z",
          rubricVersion: 1,
        }),
      ],
      justification: {
        id: ID(9),
        rubricVersion: 2,
        criteria: [
          {
            id: "k1",
            title: "Izmišljeni kriterij",
            levels: [
              { label: "nisko", descriptor: "" },
              { label: "srednje", descriptor: "" },
              { label: "visoko", descriptor: "izmišljeni opis" },
            ],
          },
        ],
        selectedLevels: [{ criterionId: "k1", level: 2 }],
        feedback: null,
        publishedAt: "2026-12-09T09:00:00.000Z",
      },
      submission: { ...INPUT.submission!, receipt: null },
      comments: [comment({ body: null, deletedAt: "2026-12-09T09:10:00.000Z", kind: null })],
    });
    for (const line of [
      "Razlog promjene: Izmišljeni razlog.",
      "2026-12-01 10:00 UTC: dobar (3)",
      "RUBRIKA (verzija 2)",
      "Izmišljeni kriterij: visoko (izmišljeni opis)",
      "Ocjena je dana po verziji rubrike 1.",
      "Obrazloženje je objavljeno nakon ove ocjene.",
      "Potvrda predaje još nije izdana.",
      "Ova je predaja novija od ocjene, pa se ocjena možda ne odnosi na nju.",
      "2026-12-09 09:05 UTC, nastavnik, otvoreno: komentar je izbrisan",
    ]) {
      expect(readable.split("\n")).toContain(line);
    }
    expect(json("ocjena.json")).toMatchObject({
      official: false,
      grade: { id: ID(2) },
      submission: { submittedAfterGrade: true, receipt: null, artifactSha256: sha256(TEXT) },
    });
    expect(json("rubrika.json")).toMatchObject({ justifiesGrade: false, builtIn: false });
  });

  it("refuses a record without a grade and a text that is not the signed one", () => {
    expect(buildGradeRecordFiles({ ...INPUT, grades: [] }, LABELS)).toEqual({
      status: "refused",
      reason: "no_grade",
    });
    const submission = { ...INPUT.submission!, text: `${TEXT} ` };
    expect(buildGradeRecordFiles({ ...INPUT, submission }, LABELS)).toEqual({
      status: "refused",
      reason: "text_mismatch",
    });
  });

  it("finds a changed, missing and added file and a broken table of contents", () => {
    const changed = (change: (files: Map<string, Uint8Array>) => void) => {
      const files = new Map(build().files);
      change(files);
      return verifyGradeRecord(files);
    };
    const bytes = new TextEncoder().encode("x");
    expect(changed((f) => f.set("ocjena.json", bytes))).toBe("file_mismatch");
    expect(changed((f) => f.delete("komentari.json"))).toBe("file_missing");
    expect(changed((f) => f.set("dodatak.txt", bytes))).toBe("file_unlisted");
    expect(changed((f) => f.set("manifest.json", bytes))).toBe("manifest_malformed");
    expect(changed((f) => f.delete("manifest.json"))).toBe("manifest_missing");
  });
});
