// Open fields: which text is an instruction, without a search per piece of text. Counted, not timed.
import { afterEach, describe, expect, it, vi } from "vitest";

import { convertDocument, W_NS } from "./convert.ts";
import { convertDocumentV4 } from "./convert-v4.ts";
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
const v4PartsOf = (body: string) => ({
  ...partsOf(body),
  numbering: null,
  footnotes: null,
  headersFooters: 0,
  image: () => null,
});
const field = (type: string) => `<w:fldChar w:fldCharType="${type}"/>`;
const textOf = (nodes: readonly object[]) =>
  nodes.map((node) =>
    "children" in node ? (node.children as { text: string }[]).map((c) => c.text).join("|") : "",
  );

afterEach(() => vi.restoreAllMocks());

describe("open fields", () => {
  it("are not searched for each piece of text", () => {
    const body = `<w:p><w:r>${(field("begin") + field("separate")).repeat(100)}${"<w:t>a</w:t>".repeat(100)}</w:r></w:p>`;
    const parts = partsOf(body);
    const includes = vi.spyOn(Array.prototype, "includes");
    const converted = convertDocument(parts)!;
    const looked = includes.mock.contexts.filter((list) => Array.isArray(list) && list.length > 50);
    expect(looked).toHaveLength(0);
    expect(textOf(converted.nodes)).toEqual(["a".repeat(100)]);
  });

  it("hide the text of an instruction, also of a field inside one", () => {
    const t = (text: string) => `<w:t>${text}</w:t>`;
    const body = `<w:p><w:r>${t("a")}${field("begin")}${t("x")}${field("begin")}${field("separate")}${t("y")}${field("end")}${t("z")}${field("separate")}${t("b")}${field("begin")}${t("w")}${field("separate")}${t("c")}${field("end")}${field("end")}${t("d")}${field("end")}${field("separate")}${t("e")}</w:r></w:p>`;
    expect(textOf(convertDocument(partsOf(body))!.nodes)).toEqual(["abcde"]);
  });

  it("are put back when a table is read again as paragraphs", () => {
    // The cell opens a field and is then too long for a table, so it is read a second time.
    const cell = `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>${"a".repeat(20_000)}</w:t>${field("begin")}</w:r></w:p></w:tc></w:tr></w:tbl>`;
    const after = `<w:p><w:r>${field("end")}<w:t>b</w:t></w:r></w:p>`;
    const converted = convertDocumentV4(v4PartsOf(cell + after));
    if (converted === null || converted === "CONTENT_TOO_LARGE") throw new Error("not read");
    expect(textOf(converted.nodes)).toEqual(["a".repeat(20_000), "b"]);
  });
});
