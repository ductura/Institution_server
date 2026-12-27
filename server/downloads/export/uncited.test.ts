// ED-POB-106: the literature with the uncited sources the student lists, in Word and PDF, and the
// same bytes as before when there are none. Every value is invented.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  PRINTED_STYLE_IDS,
  printedReferences,
  uncitedSourceIds,
  type PrintedStyleId,
  type RichDocument,
  type UncitedSources,
} from "../../domain/index.ts";
import { createSnapshotPdf, freezePdfSource } from "./pdf/index.ts";
import { hasListedSources, styledCitations, uncitedOf } from "./uncited.ts";
import { renderWorkDocx } from "./work-docx.ts";

const { cases } = JSON.parse(
  readFileSync(new URL("../../domain/citation/examples.json", import.meta.url), "utf8"),
) as { cases: { name: string; document: RichDocument }[] };
const example = (name: string) => structuredClone(cases.find((c) => c.name === name)!.document);
const labels = merlinHr.exportLabels;

const UNCITED = "0000000a-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SECOND = "0000000b-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const book = (id: string, family: string, title: string) => ({
  id,
  type: "book",
  authors: [{ kind: "person", family, given: "Iva" }],
  year: 2021,
  title,
  place: "Zagreb",
  publisher: "Ogledna naklada",
});
/** A work with citations and two more sources that nothing cites, the first in front of the rest. */
function work(): RichDocument {
  const document = example("dodirni navodi, tri zaredom");
  return {
    ...document,
    sources: [
      book(UNCITED, "Abramović", "Nenavedena knjiga"),
      ...document.sources,
      book(SECOND, "Žagar", "Druga nenavedena knjiga"),
    ],
  } as RichDocument;
}

function word(document: RichDocument, style: PrintedStyleId, uncited?: UncitedSources) {
  const docx = renderWorkDocx({
    body: JSON.stringify(document),
    revision: 1,
    savedAt: "2026-12-01T10:00:00.000Z",
    labels,
    citations: styledCitations(style, uncited),
  });
  if (docx.status !== "rendered") throw new Error(docx.reason);
  return docx;
}
const listed = (bytes: Uint8Array) => {
  // The entries of the ZIP are stored, so the text stands in the file as it is.
  const xml = Buffer.from(bytes).toString("utf8");
  const paragraphs = [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gsu)].map(([p]) =>
    [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/gu)].map(([, t]) => t).join(""),
  );
  return paragraphs.slice(paragraphs.lastIndexOf("Literatura") + 1);
};
const has = (lines: string[], title: string) => lines.some((line) => line.includes(title));

describe.each(PRINTED_STYLE_IDS)("%s", (style) => {
  it("lists every uncited source, or only the picked one", () => {
    const before = listed(word(work(), style).bytes);
    expect(has(before, "Nenavedena knjiga")).toBe(false);
    const all = listed(word(work(), style, "all").bytes);
    expect(all).toHaveLength(before.length + 2);
    const one = listed(word(work(), style, [SECOND]).bytes);
    expect(one).toHaveLength(before.length + 1);
    expect([has(one, "Druga nenavedena"), has(one, "Nenavedena knjiga")]).toEqual([true, false]);
  });

  it("keeps the citations in the text, and puts the source where the style does", () => {
    const [plain, more] = [[], [UNCITED, SECOND]].map((ids) =>
      printedReferences(work(), style, labels.citations, ids),
    );
    expect(more!.citations).toEqual(plain!.citations);
    const at = more!.entries.findIndex((entry) => entry.includes("Nenavedena knjiga"));
    // A number follows the cited ones, so no citation changes its own; a name is sorted in.
    expect(at).toBe(style === "ieee" || style === "vancouver" ? plain!.entries.length : 0);
    expect(more!.entries.at(-1)).toContain("Druga nenavedena knjiga");
  });

  it("gives a work without a citation its literature", () => {
    const document = example("rad bez navoda");
    expect(has(listed(word(document, style, "all").bytes), "Ogledna knjiga")).toBe(true);
  });

  it("gives the same bytes and fingerprint when the choice adds nothing", () => {
    const cited = example("dodirni navodi, tri zaredom");
    expect(uncitedSourceIds(cited)).toEqual([]);
    const plain = word(cited, style);
    for (const uncited of ["all", [String(cited.sources[0]!.id)]] as const)
      expect(word(cited, style, uncited)).toEqual(plain);
  });
});

it("makes the PDF from the same literature", async () => {
  let docx: Uint8Array = new Uint8Array();
  const freeze = (uncited?: UncitedSources) =>
    freezePdfSource({
      body: JSON.stringify(work()),
      kind: "saved",
      cover: { institution: "", unit: "", workType: "", student: "", mentor: "" },
      expiresAt: "2026-12-02T10:00:00.000Z",
      citations: styledCitations("apa", uncited),
    });
  const snapshot = (await freeze([SECOND]))!;
  expect(snapshot.uncitedSources).toEqual([SECOND]);
  await createSnapshotPdf(snapshot, labels, async (bytes) => {
    docx = bytes;
    return Buffer.from("%PDF-1.7\n%%EOF");
  });
  expect(has(listed(docx), "Druga nenavedena knjiga")).toBe(true);
  const plain = (await freeze())!;
  expect(Object.keys(plain)).not.toContain("uncitedSources");
  expect(snapshot.sha256).not.toBe(plain.sha256);
});

it("orders and dedupes the picked sources as the work has them", async () => {
  expect(word(work(), "apa", [SECOND, UNCITED, SECOND])).toEqual(word(work(), "apa", "all"));
});

it("leaves a v1 text, which has no sources, as it is", () => {
  const v1 = {
    schemaVersion: 1,
    nodes: [
      {
        type: "paragraph",
        id: "00000000-0000-4000-8000-000000000001",
        children: [{ type: "text", text: "Izmišljeni odlomak.", marks: [] }],
      },
    ],
  } as unknown as RichDocument;
  expect(word(v1, "apa", "all")).toEqual(word(v1, "apa"));
  expect(hasListedSources(JSON.stringify(v1), "all")).toBe(true);
  expect(hasListedSources(JSON.stringify(v1), [UNCITED])).toBe(false);
});

describe("the query", () => {
  const read = (search: string) => uncitedOf(new URLSearchParams(search));

  it("is all or up to 100 ids", () => {
    expect(read("uncited=all")).toBe("all");
    expect(read(`uncited=${UNCITED},${SECOND}`)).toEqual([UNCITED, SECOND]);
    expect(read(`uncited=${Array(100).fill(UNCITED).join(",")}`)).toHaveLength(100);
    expect(read(`uncited=${Array(101).fill(UNCITED).join(",")}`)).toBe("invalid");
  });

  it.each([
    "",
    "uncited=",
    "uncited=none",
    "uncited=all&uncited=all",
    `uncited=all,${UNCITED}`,
    `uncited=${UNCITED},`,
    `uncited=${UNCITED.toUpperCase()}`,
    `uncited=${UNCITED}%0A`,
  ])("refuses %j", (search) => {
    expect(read(search)).toBe("invalid");
  });

  it("names only sources the work has; an unreadable text is left to the export", () => {
    const body = JSON.stringify(work());
    expect(hasListedSources(body, [UNCITED, SECOND])).toBe(true);
    expect(hasListedSources(body, [UNCITED, "0000000c-bbbb-4bbb-8bbb-bbbbbbbbbbbb"])).toBe(false);
    expect(hasListedSources("nije JSON", [UNCITED])).toBe(true);
    expect(hasListedSources("{}", [UNCITED])).toBe(true);
  });
});
