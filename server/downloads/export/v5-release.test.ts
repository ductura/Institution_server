import { describe, expect, it } from "vitest";
import { merlinHr } from "../../../locales/index.ts";
import { canonicalizeJcs, validateVersionedDocument } from "../../domain/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import {
  V4_RELEASE_BODY,
  V5_RELEASE_BODY,
  V5_RELEASE_TOKENS,
  v5ReleaseDocument,
  V5_TABLE_LOOK,
} from "../../../test-support/v5-release/index.ts";
import { renderWorkDocx, renderWorkOdt, type WorkDocxInput } from "./index.ts";

const options = (body: string): WorkDocxInput => ({
  body,
  revision: 7,
  savedAt: "2026-12-25T10:00:00.000Z",
  citations: { kind: "styled", style: "fpzg" },
  labels: merlinHr.exportLabels,
});

function xml(body: string) {
  const result = renderWorkDocx(options(body));
  if (result.status !== "rendered") throw new Error("DOCX refused");
  return Buffer.from(unzipStored(result.bytes).get("word/document.xml")!).toString("utf8");
}

describe("v5 release gates", () => {
  it("accepts v4 and v5 independently, rejects v5 features under a v4 label", () => {
    expect(validateVersionedDocument(JSON.parse(V4_RELEASE_BODY)).ok).toBe(true);
    expect(validateVersionedDocument(JSON.parse(V5_RELEASE_BODY)).ok).toBe(true);
    expect(validateVersionedDocument({ ...v5ReleaseDocument(), schemaVersion: 4 }).ok).toBe(false);
  });

  it("DOCX preserves every marker, alignment, indent and strike", () => {
    const doc = xml(V5_RELEASE_BODY);
    for (const token of V5_RELEASE_TOKENS) expect(doc).toContain(token);
    for (const property of [
      'w:jc w:val="left"',
      'w:jc w:val="center"',
      'w:jc w:val="right"',
      'w:jc w:val="both"',
      'w:ind w:left="1800"',
      "<w:strike/>",
    ])
      expect(doc).toContain(property);
  });

  it("keeps a legacy v4 DOCX identical after a v5 export", () => {
    const before = renderWorkDocx(options(V4_RELEASE_BODY));
    expect(before.status).toBe("rendered");
    expect(renderWorkDocx(options(V5_RELEASE_BODY)).status).toBe("rendered");
    expect(renderWorkDocx(options(V4_RELEASE_BODY))).toEqual(before);
  });

  it("ODT renders v5 rather than rejecting or dropping its text", () => {
    const result = renderWorkOdt(options(V5_RELEASE_BODY));
    if (result.status !== "rendered") throw new Error("ODT refused v5");
    const content = Buffer.from(unzipStored(result.bytes).get("content.xml")!).toString("utf8");
    for (const token of V5_RELEASE_TOKENS) expect(content).toContain(token);
  });

  it("writes the table appearance as actual DOCX and ODT layout properties", () => {
    const doc = xml(V5_RELEASE_BODY);
    const table = doc.slice(doc.indexOf("<w:tbl>"), doc.indexOf("</w:tbl>"));
    const baseline = xml(canonicalizeJcs(v5ReleaseDocument(false)));
    const fullWidth = Number(/<w:tblW w:w="(\d+)"/u.exec(baseline)?.[1]);
    const narrowWidth = Number(/<w:tblW w:w="(\d+)"/u.exec(table)?.[1]);
    expect(narrowWidth).toBeCloseTo(fullWidth * 0.6, 0);
    expect(table).toContain('<w:jc w:val="center"/>');
    expect(table).toContain('<w:trHeight w:val="480" w:hRule="atLeast"/>');
    expect(table).toContain('<w:jc w:val="right"/>');

    const odt = renderWorkOdt(options(V5_RELEASE_BODY));
    if (odt.status !== "rendered") throw new Error("ODT refused");
    const content = Buffer.from(unzipStored(odt.bytes).get("content.xml")!).toString("utf8");
    expect(content).toContain('table:align="center"');
    expect(content).toContain('style:min-row-height="24pt"');
    expect(content).toContain('fo:text-align="end"');
    const odtPlain = renderWorkOdt(options(canonicalizeJcs(v5ReleaseDocument(false))));
    if (odtPlain.status !== "rendered") throw new Error("ODT refused");
    const plainContent = Buffer.from(unzipStored(odtPlain.bytes).get("content.xml")!).toString(
      "utf8",
    );
    const odtWidth = (value: string) =>
      Number(/style:table-properties style:width="([0-9.]+)in"/u.exec(value)?.[1]);
    expect(odtWidth(content)).toBeCloseTo(odtWidth(plainContent) * 0.6, 3);
  });

  for (const field of Object.keys(V5_TABLE_LOOK)) {
    it(`DOCX expresses table property ${field}, not just the snapshot hash`, () => {
      const doc = v5ReleaseDocument(false);
      const table = { ...doc.nodes.at(-1)!, ...(field === "align" ? { widthPercent: 60 } : {}) };
      const baseline = { ...doc, nodes: [...doc.nodes.slice(0, -1), table] };
      const decorated = {
        ...doc,
        nodes: [
          ...doc.nodes.slice(0, -1),
          { ...table, [field]: V5_TABLE_LOOK[field as keyof typeof V5_TABLE_LOOK] },
        ],
      };
      expect(validateVersionedDocument(decorated).ok).toBe(true);
      expect(xml(canonicalizeJcs(decorated))).not.toBe(xml(canonicalizeJcs(baseline)));
    });
  }
});
