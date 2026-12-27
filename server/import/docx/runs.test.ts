// The runs of one paragraph become text nodes in one pass. Counted, not timed.
import { describe, expect, it, vi } from "vitest";

import { convertDocument, W_NS } from "./convert.ts";
import { readXml, type XmlElement } from "./xml.ts";

const xml = (text: string): XmlElement => {
  const read = readXml(new TextEncoder().encode(text), { maxDepth: 128, maxAttributes: 2000 });
  if (!read.ok) throw new Error(read.code);
  return read.root;
};
const partsOf = (body: string) => ({
  document: xml(`<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`),
  styles: null,
  comments: null,
});

describe("runs of one paragraph", () => {
  /** The characters normalized while `read` runs. */
  function normalized(read: () => unknown): number {
    const spy = vi.spyOn(String.prototype, "normalize");
    read();
    const total = spy.mock.contexts.reduce<number>((sum, text) => sum + String(text).length, 0);
    spy.mockRestore();
    return total;
  }

  it("are joined in one pass by the v2 reader", () => {
    const docx = partsOf(`<w:p>${"<w:r><w:t>ab</w:t></w:r>".repeat(200)}</w:p>`);
    // Once as each run is cleaned and once as the node is joined.
    expect(normalized(() => convertDocument(docx))).toBe(800);
  });

  it("are one normalized node per stretch of the same marks", () => {
    const run = (text: string, bold = false) =>
      `<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t>${text}</w:t></w:r>`;
    const { nodes } = convertDocument(
      partsOf(`<w:p>${run("c")}${run("&#x30C;")}${run("")}${run("a", true)}${run("b")}</w:p>`),
    )!;
    expect(nodes[0]).toMatchObject({
      children: [
        { text: "č", marks: [] },
        { text: "a", marks: ["bold"] },
        { text: "b", marks: [] },
      ],
    });
  });
});
