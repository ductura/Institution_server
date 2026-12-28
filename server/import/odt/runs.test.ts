// The runs of one paragraph become text nodes in one pass, as in a DOCX. Counted, not timed.
import { describe, expect, it, vi } from "vitest";

import { readXml, type XmlElement } from "../docx/index.ts";
import { convertContent, OFFICE_NS, TEXT_NS } from "./convert.ts";

const xml = (text: string): XmlElement => {
  const read = readXml(new TextEncoder().encode(text), { maxDepth: 128, maxAttributes: 2000 });
  if (!read.ok) throw new Error(read.code);
  return read.root;
};

describe("runs of one paragraph", () => {
  /** The characters normalized while `read` runs. */
  function normalized(read: () => unknown): number {
    const spy = vi.spyOn(String.prototype, "normalize");
    read();
    const total = spy.mock.contexts.reduce<number>((sum, text) => sum + String(text).length, 0);
    spy.mockRestore();
    return total;
  }

  it("are joined in one pass", () => {
    const odt = xml(
      `<o:document-content xmlns:o="${OFFICE_NS}" xmlns:t="${TEXT_NS}"><o:body><o:text><t:p>${"<t:span>ab</t:span>".repeat(200)}</t:p></o:text></o:body></o:document-content>`,
    );
    // Once as each run is cleaned and once as the node is joined.
    expect(normalized(() => convertContent(odt))).toBe(800);
  });
});
