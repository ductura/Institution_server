import { expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { renderWorkDocx } from "./index.ts";

it.each([4, 5])("writes marked v%s text with both kinds of hyphen", (schemaVersion) => {
  const text = "\u00adPo\u00adkušaj A\u2011B\u00a0& <C>\u2011\u00ad";
  const children = [{ type: "text", text, marks: ["bold", "italic", "underline"] }];
  const nodes = [{ type: "paragraph", id: "00000000-0000-4000-8000-000000000001", children }];
  const rendered = renderWorkDocx({
    body: JSON.stringify({ schemaVersion, nodes, sources: [] }),
    revision: 1,
    savedAt: "2026-12-20T21:14:00.000Z",
    labels: merlinHr.exportLabels,
    citations: { kind: "legacy" },
  });
  if (rendered.status !== "rendered") throw new Error(rendered.reason);
  const xml = Buffer.from(rendered.bytes).toString("utf8");
  expect(xml).toContain("<w:noBreakHyphen/><w:softHyphen/></w:r>");
  expect(xml).not.toContain("<w:autoHyphenation");
  expect(xml).toContain(
    '<w:b/><w:i/><w:u w:val="single"/></w:rPr><w:softHyphen/>' +
      '<w:t xml:space="preserve">Po</w:t><w:softHyphen/>' +
      '<w:t xml:space="preserve">kušaj A</w:t><w:noBreakHyphen/>' +
      '<w:t xml:space="preserve">B\u00a0&amp; &lt;C&gt;</w:t>',
  );
});
