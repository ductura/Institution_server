import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { canonicalizeJcs } from "../../domain/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { v5ReleaseDocument } from "../../../test-support/v5-release/index.ts";
import { renderWorkDocx, renderWorkOdt } from "./index.ts";

const doc = v5ReleaseDocument(false);
const node = {
  type: "table",
  id: "11111111-1111-4111-8111-0000000000e1",
  rows: [
    ["Godina 2024", "Iznos"],
    ["2024", "1234.5"],
  ],
  header: true,
  stripes: false,
  landscape: false,
};
const exported = (extra: object, render: typeof renderWorkDocx, name: string) => {
  const result = render({
    body: canonicalizeJcs({ ...doc, nodes: [{ ...node, ...extra }], sources: [] }),
    revision: 1,
    savedAt: "2026-12-25T10:00:00.000Z",
    citations: { kind: "styled", style: "fpzg" },
    labels: merlinHr.exportLabels,
  });
  if (result.status !== "rendered") throw new Error("export refused");
  return Buffer.from(unzipStored(result.bytes).get(name)!).toString("utf8");
};
const word = (extra: object) => exported(extra, renderWorkDocx, "word/document.xml");

describe("number formats and slanted headings in the export (ED-POB-138)", () => {
  it("writes the numbers of a column in its form, and the heading as typed", () => {
    for (const text of [
      word({ columnFormats: ["", "eur"] }),
      exported({ columnFormats: ["", "eur"] }, renderWorkOdt, "content.xml"),
    ]) {
      expect(text).toContain("1.234,50 €");
      expect(text).toContain("2024");
      expect(text).toContain("Iznos");
    }
    expect(word({})).toContain("1234.5");
  });

  it("stands the heading cells upright in Word and gives their row the height", () => {
    const made = word({ slantedHeaders: true });
    expect(made.match(/<w:textDirection w:val="btLr"\/>/g)).toHaveLength(2);
    // "Godina 2024": 11 characters of 6 points and 8 more, in twentieths.
    expect(made).toContain('<w:trHeight w:val="1480" w:hRule="atLeast"/>');
    expect(word({})).not.toContain("w:textDirection");
  });
});
