// What text an import takes: the bound itself, and that the readers keep to it (PDF: ../pdf/read-pdf.test.ts). Invented text only.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";
import { enc } from "../../../test-support/text-import/index.ts";
import { readDocx, readDocxV4 } from "../docx/index.ts";
import { readMarkdown } from "../markdown/index.ts";
import { readOdt } from "../odt/index.ts";
import { readTex } from "../tex/index.ts";

import { bounded, MAX_COMBINING_MARKS, nfcOf, TextOutOfBounds } from "./index.ts";

const ACUTE = "\u0301";
const MOST = ACUTE.repeat(MAX_COMBINING_MARKS);
const limits = IMPORT_READ_LIMITS;
const TOO_LARGE = { ok: false, code: "CONTENT_TOO_LARGE" };

describe("bounded text", () => {
  it("is given back as it was written", () => {
    for (const text of ["", "Šuma", "S\u030cuma", `x${MOST}`, `${MOST}x${MOST}`]) {
      expect(bounded(text)).toBe(text);
      expect(nfcOf(text)).toBe(text.normalize("NFC"));
    }
  });

  it("is refused one mark above the bound, before it is normalized", () => {
    const spy = vi.spyOn(String.prototype, "normalize");
    expect(() => nfcOf(`x${MOST}${ACUTE}y`)).toThrow(TextOutOfBounds);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("counts marks, not UTF-16 units", () => {
    const wide = "\u{1d165}";
    expect(bounded(wide.repeat(MAX_COMBINING_MARKS))).toHaveLength(2 * MAX_COMBINING_MARKS);
    expect(() => bounded(wide.repeat(MAX_COMBINING_MARKS + 1))).toThrow(TextOutOfBounds);
  });

  it.each([
    ["one letter", "\u{16d68}"],
    ["two letters in turn", "\u1161\u{16d68}"],
  ])("counts letters that join the one before them (%s)", (_name, letters) => {
    const most = letters.repeat(MAX_COMBINING_MARKS / [...letters].length);
    expect(bounded(`x${most}`)).toBe(`x${most}`);
    expect(() => bounded(`x${most}\u{16d68}`)).toThrow(TextOutOfBounds);
  });

  it("takes ordinary Korean text written in parts", () => {
    const text = "\ud55c\uad6d\uc5b4 \ubb38\uc7a5. ".repeat(MAX_COMBINING_MARKS);
    expect(nfcOf(text.normalize("NFD"))).toBe(text);
  });
});

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (type: string, target: string) =>
  strToU8(
    `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="r1" Type="${OFFICE}/${type}" Target="${target}"/></Relationships>`,
  );
const docx = (body: string, note = "") =>
  zipSync({
    "[Content_Types].xml": strToU8(
      `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": rels("officeDocument", "word/document.xml"),
    "word/document.xml": strToU8(
      `<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`,
    ),
    "word/_rels/document.xml.rels": rels("footnotes", "footnotes.xml"),
    "word/footnotes.xml": strToU8(
      `<w:footnotes xmlns:w="${W_NS}"><w:footnote w:id="1">${note}</w:footnote></w:footnotes>`,
    ),
  });
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const ODF = "urn:oasis:names:tc:opendocument:xmlns";
const odt = (body: string) =>
  zipSync({
    mimetype: [strToU8("application/vnd.oasis.opendocument.text"), { level: 0 }],
    "content.xml": strToU8(
      `<o:document-content xmlns:o="${ODF}:office:1.0" xmlns:t="${ODF}:text:1.0"><o:body><o:text>${body}</o:text></o:body></o:document-content>`,
    ),
    "META-INF/manifest.xml": strToU8(`<m:manifest xmlns:m="${ODF}:manifest:1.0"/>`),
  });

describe("every reader", () => {
  const p = (inner: string) => `<w:p>${inner}</w:p>`;
  const cell = (inner: string) => `<w:tbl><w:tr><w:tc>${p(inner)}</w:tc></w:tr></w:tbl>`;
  // The bound in one run and one mark more in the next: one text once they are joined.
  const over = `${run(`x${MOST}`)}${run(ACUTE)}`;
  const within = run(`x${MOST}`);
  const reference = p('<w:r><w:footnoteReference w:id="1"/></w:r>');

  it.each([
    ["a DOCX paragraph (v2)", (inner: string) => readDocx(docx(p(inner)), limits)],
    ["a DOCX paragraph (v4)", (inner: string) => readDocxV4(docx(p(inner)), limits)],
    ["a DOCX table cell", (inner: string) => readDocxV4(docx(cell(inner)), limits)],
    ["a DOCX footnote", (inner: string) => readDocxV4(docx(reference, p(inner)), limits)],
  ])("takes the bound and refuses more in %s", (_name, read) => {
    expect(read(within).ok).toBe(true);
    expect(read(over)).toEqual(TOO_LARGE);
  });

  it("takes the bound and refuses more in an ODT", () => {
    expect(readOdt(odt(`<t:p>x${MOST}</t:p>`), limits).ok).toBe(true);
    expect(readOdt(odt(`<t:p>x${MOST}<t:span>${ACUTE}</t:span></t:p>`), limits)).toEqual(TOO_LARGE);
  });

  it("takes the bound and refuses more in Markdown and LaTeX", () => {
    const tex = (text: string) =>
      enc(`\\documentclass{article}\\begin{document}${text}\\end{document}`);
    expect(readMarkdown(enc(`x${MOST}`), limits).ok).toBe(true);
    expect(readMarkdown(enc(`x${MOST}${ACUTE}`), limits)).toEqual(TOO_LARGE);
    expect(readTex(tex(`x${MOST}`), limits).ok).toBe(true);
    expect(readTex(tex(`x${MOST}${ACUTE}`), limits)).toEqual(TOO_LARGE);
    // Two groups with the same marks are one text.
    expect(readTex(tex(`x${MOST}{${ACUTE}}`), limits)).toEqual(TOO_LARGE);
  });
});
