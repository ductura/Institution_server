import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { NodeId } from "../../domain/index.ts";
import { renderWorkDocx } from "./work-docx.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` as NodeId;
const heading = (n: number, level: 1 | 2 | 3, value: string) => ({
  type: "heading",
  id: id(n),
  level,
  children: [{ type: "text", text: value, marks: [] }],
});

/** One file of the deterministic (uncompressed) ZIP. */
function part(bytes: Uint8Array, name: string): string {
  const zip = Buffer.from(bytes);
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + zip.readUInt16LE(at + 28);
    if (zip.toString("utf8", at + 30, at + 30 + nameLength) === name)
      return zip.toString("utf8", start, start + size);
    at = start + size;
  }
  throw new Error(`no ${name}`);
}

/** The paragraphs of the whole Word file, as their text; a page break is "\f". */
function paragraphs(nodes: readonly object[], title?: string): string[] {
  const out = renderWorkDocx({
    body: JSON.stringify({ schemaVersion: 5, sources: [], nodes }),
    revision: 1,
    savedAt: "2027-01-01T10:00:00.000Z",
    citations: { kind: "legacy" },
    labels: merlinHr.exportLabels,
    ...(title === undefined ? {} : { fields: { title, mentor: null } }),
  });
  if (out.status !== "rendered") throw new Error(out.status);
  const body = part(out.bytes, "word/document.xml").split("<w:body>")[1]!;
  return [...body.matchAll(/<w:p[ >].*?<\/w:p>/gu)].map(([p]) =>
    p.includes('w:type="page"') ? "\f" : p.split(/<[^>]+>/u).join(""),
  );
}

// A new work starts from a template whose chapters are level 2.
const template = [heading(1, 2, "Uvod"), heading(2, 3, "Cilj"), heading(3, 2, "Metoda")];

describe("a work without a level 1 heading", () => {
  it("is numbered from its chapters, as in the editor", () => {
    const text = paragraphs(template, "Izmišljeni rad").join("\n");
    expect(text).toContain("1 Uvod");
    expect(text).toContain("1.1 Cilj");
    expect(text).toContain("2 Metoda");
    expect(text).not.toContain("0.1");
  });

  it("has the title of the work on its cover, not an empty first page", () => {
    const all = paragraphs(template, "Izmišljeni rad");
    const cover = all.slice(0, all.indexOf("\f"));
    expect(cover.filter(Boolean)).toEqual(["Izmišljeni rad"]);
    expect(all[all.indexOf("\f") + 1]).toBe("1 Uvod");
  });

  it("does not take the name of an appendix for the title on the cover", () => {
    const appendix = { ...heading(2, 1, "Prvi"), appendix: true };
    const all = paragraphs([heading(1, 2, "Uvod"), appendix], "Izmišljeni rad");
    expect(all.slice(0, all.indexOf("\f")).filter(Boolean)).toEqual(["Izmišljeni rad"]);
  });

  it("leaves a chapter without a number out of the levels and off the cover", () => {
    const unnumbered = { ...heading(2, 1, "Literatura"), unnumbered: true };
    const all = paragraphs([heading(1, 2, "Uvod"), unnumbered], "Izmišljeni rad");
    expect(all.slice(0, all.indexOf("\f")).filter(Boolean)).toEqual(["Izmišljeni rad"]);
    expect(all).toContain("1 Uvod");
    expect(all.join("\n")).not.toContain("0.1");
  });

  it("keeps the numbering of a work with level 1 headings", () => {
    const text = paragraphs([heading(1, 1, "Uvod"), heading(2, 2, "Cilj")], "Naslov").join("\n");
    expect(text).toContain("1 Uvod");
    expect(text).toContain("1.1 Cilj");
  });
});
