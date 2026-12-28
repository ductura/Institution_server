// The kind a paragraph takes from its style: by name, by outline level and along the basedOn
// chain, with every style name normalized once.
import { afterEach, describe, expect, it, vi } from "vitest";

import { convertDocument, W_NS } from "./convert.ts";
import { readXml, type XmlElement } from "./xml.ts";

const xml = (text: string): XmlElement => {
  const read = readXml(new TextEncoder().encode(text), { maxDepth: 32, maxAttributes: 32 });
  if (!read.ok) throw new Error(read.code);
  return read.root;
};
const style = (id: string, name: string | null, inside = "") =>
  `<w:style w:type="paragraph" w:styleId="${id}">${
    name === null ? "" : `<w:name w:val="${name}"/>`
  }${inside}</w:style>`;
const basedOn = (id: string) => `<w:basedOn w:val="${id}"/>`;

/** The kinds of one paragraph per style id, headings with their level. */
function kinds(styles: string, ids: readonly string[]): string[] {
  const body = ids
    .map((id) => `<w:p><w:pPr><w:pStyle w:val="${id}"/></w:pPr><w:r><w:t>a</w:t></w:r></w:p>`)
    .join("");
  const converted = convertDocument({
    document: xml(`<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`),
    styles: xml(`<w:styles xmlns:w="${W_NS}">${styles}</w:styles>`),
    comments: null,
  });
  return converted!.nodes.map((node) =>
    node.type === "heading" ? `heading ${node.level}` : node.type,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("the kind of a paragraph style", () => {
  it("comes from the name, or from the id of a style the file does not define", () => {
    const styles = style("A", "Heading 2") + style("B", "CITAT") + style("Heading1", null);
    expect(kinds(styles, ["A", "B", "Heading1", "Heading3", "Quote", "Other"])).toEqual([
      "heading 2",
      "quote",
      "paragraph", // defined without a name: its id says nothing
      "heading 3",
      "quote",
      "paragraph",
    ]);
  });

  it("follows basedOn to an earlier, a later and an undefined style, and ends on a cycle", () => {
    const styles =
      style("Early", "Naslov 1") +
      style("A", "a", basedOn("Early")) +
      style("B", "b", basedOn("Late")) +
      style("C", "c", basedOn("Heading2")) +
      style("D", "d", basedOn("E")) +
      style("E", "Quote", basedOn("D")) +
      style("Late", "Heading 3");
    expect(kinds(styles, ["A", "B", "C", "D"])).toEqual([
      "heading 1",
      "heading 3",
      "heading 2",
      "quote",
    ]);
  });

  it("takes the nearest outline level and, in one style, the name before the level", () => {
    const outline = (level: number) => `<w:pPr><w:outlineLvl w:val="${level}"/></w:pPr>`;
    const styles = style("A", "Heading 1", outline(2)) + style("B", "b", basedOn("A") + outline(1));
    expect(kinds(styles, ["A", "B"])).toEqual(["heading 1", "heading 2"]);
  });

  it("follows at most 20 styles of a chain", () => {
    const chain = Array.from({ length: 20 }, (_, i) => style(`S${i}`, "s", basedOn(`S${i + 1}`)));
    const styles = chain.join("") + style("S20", "Quote");
    expect(kinds(styles, ["S1", "S0"])).toEqual(["quote", "paragraph"]);
  });

  it("normalizes each name once, however many paragraphs and styles lead to it", () => {
    const styles =
      style("A", "NameA", basedOn("Shared")) +
      style("B", "NameB", basedOn("Shared")) +
      style("Shared", "NameShared", basedOn("NameMissing"));
    const lower = vi.spyOn(String.prototype, "toLowerCase");
    kinds(
      styles,
      Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? "A" : "B")),
    );
    const names = lower.mock.contexts.map(String).filter((text) => text.startsWith("Name"));
    expect(names.sort()).toEqual(["NameA", "NameB", "NameMissing", "NameShared"]);
  });
});
