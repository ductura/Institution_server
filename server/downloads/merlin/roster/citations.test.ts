// IZVOZ-PROVJERE (DAN-1678): the files of a class carry the citations in the style of each
// student's own submission. The text is read back from the files. Every value is invented.
import { readFileSync } from "node:fs";

import { extractText } from "unpdf";
import { expect, it } from "vitest";

import { merlinHr } from "../../../../locales/index.ts";
import type { SubmittedWorkSource } from "../../../database/index.ts";
import { canonicalizeJcs, type PrintedStyleId } from "../../../domain/index.ts";

import { buildMerlinRoster } from "./index.ts";

const { cases } = JSON.parse(
  readFileSync(new URL("../../../domain/citation/examples.json", import.meta.url), "utf8"),
) as { cases: { document: { schemaVersion: number } }[] };
const BODY = canonicalizeJcs(cases.find(({ document }) => document.schemaVersion === 4)!.document);
const MINUTE = "2026-12-20T21:14:00.000Z";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const student = (n: number, familyName: string, citationStyle: PrintedStyleId) =>
  ({
    studentId: id(n),
    shownId: id(n),
    familyName,
    givenName: "Demo",
    work: {
      documentId: `rad-${n}`,
      submitted: true,
      revision: 1,
      body: BODY,
      submission: {
        requestedMinute: MINUTE,
        citationStyle,
        printVersion: 1,
        fields: { title: "Demo", mentor: null },
      },
    },
  }) satisfies SubmittedWorkSource;

/** What tells the three styles apart: a numbered source, and notes with the citations. */
async function shapeOf(pdf: Uint8Array, docx: Uint8Array) {
  const { text } = await extractText(Uint8Array.from(pdf), { mergePages: true });
  // The parts of the DOCX are stored, so its text stands in the file as it is.
  const word = Buffer.from(docx).toString("utf8");
  return {
    numbered: [text.includes("[1]"), word.includes("[1]")],
    noteOfCitation: [
      text.includes(merlinHr.exportLabels.notes),
      word.split('<w:footnote w:id="').length > 3,
    ],
  };
}

it("prints every work of the class in the style of its own submission", async () => {
  const students = [
    student(1, "Anić", "ieee"),
    student(2, "Babić", "apa"),
    student(3, "Cvitan", "fusnote"),
  ];
  const { rows, files } = await buildMerlinRoster(
    students.map(({ studentId }) => ({
      studentId,
      submitted: true,
      revision: 1,
      requestedMinute: MINUTE,
      afterDeadline: false,
    })),
    students,
    merlinHr.exportLabels,
    false,
  );
  const bytesOf = (name: string | null) => files.find((file) => file.name === name)!.bytes;
  const [ieee, apa, notes] = await Promise.all(
    rows.map((row) => shapeOf(bytesOf(row.pdfName), bytesOf(row.docxName))),
  );
  expect(ieee!.numbered).toEqual([true, true]);
  expect(apa!.numbered).toEqual([false, false]);
  expect(notes!.numbered).toEqual([false, false]);
  expect([ieee, apa, notes].map((shape) => shape!.noteOfCitation)).toEqual([
    [false, false],
    [false, false],
    [true, true],
  ]);
});
