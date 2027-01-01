// ED-POB-117-SRV: the student's own paragraph styles written by the Word export come back through
// the full preview of an import, with what each paragraph sets over them, and the next export
// writes the same styles. Invented text only.
import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { strFromU8, unzipSync, strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../locales/index.ts";
import { IMPORT_READ_LIMITS, ROUTES } from "../../server/contracts/index.ts";
import {
  validateDocumentV5,
  verifyVersionedDocumentSnapshot,
  type CanonicalDocumentV5,
} from "../../server/domain/index.ts";
import { A4_PAGE, renderWorkDocx } from "../../server/downloads/export/index.ts";
import { prepareDocxImportV4 } from "../../server/import/docx/index.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FULL = ROUTES.find((route) => route.id === "work.imports.review-full.post")!;
const FULL_CONTENT = (FULL.responses[0]!.body as unknown as { properties: { content: TSchema } })
  .properties.content;

const styleId = (n: number) => `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;

const STYLES = [
  {
    id: styleId(1),
    name: "Istaknuto",
    align: "center",
    indent: 1,
    layout: {
      border: { color: "red", sides: ["top", "left"], style: "dashed", width: 8 },
      firstLineIndent: -283,
      keepWithNext: true,
      lineSpacing: 150,
      shading: "gold",
      spaceAfter: 240,
    },
    marks: [
      "bold",
      "italic",
      "underline",
      "smallCaps",
      { type: "textColor", color: "blue" },
      { type: "letterSpacing", twips: 20 },
    ],
  },
  { id: styleId(2), name: "Neupotrijebljeni stil", marks: ["underline"] },
];

const paragraph = (n: number, own: object = {}) => ({
  id: uuid(n),
  type: "paragraph",
  children: [{ type: "text", text: `Izmišljeni odlomak ${n}`, marks: ["imported"] }],
  ...own,
});

const document = (nodes: readonly object[]) => {
  const checked = validateDocumentV5({
    schemaVersion: 5,
    nodes,
    paragraphStyles: STYLES,
    sources: [],
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  return checked.doc;
};

const exported = (doc: CanonicalDocumentV5) => {
  const file = renderWorkDocx({
    body: JSON.stringify(doc),
    revision: 1,
    savedAt: "2026-12-27T10:00:00.000Z",
    labels: merlinHr.exportLabels,
    pageSetup: A4_PAGE,
    citations: { kind: "styled", style: "apa" } as const,
  });
  if (file.status !== "rendered") throw new Error(file.status);
  return file.bytes;
};

const imported = async (bytes: Uint8Array) => {
  let n = 0;
  const prepared = prepareDocxImportV4({
    bytes,
    documentId: uuid(900),
    fileName: null,
    limits: IMPORT_READ_LIMITS,
    importId: uuid(901),
    uuid: () => uuid(1000 + ++n),
    withLists: true,
    full: true,
  });
  if (!prepared.ok) throw new Error(prepared.code);
  const verified = await verifyVersionedDocumentSnapshot(
    Buffer.from(prepared.preview.contentCanonical, "utf8"),
  );
  if (!verified.ok) throw new Error("snapshot");
  const doc = verified.document as CanonicalDocumentV5;
  // What the routes send must be what their contract publishes.
  expect([...Value.Errors(FULL_CONTENT, prepared.preview.content)]).toEqual([]);
  return { doc, formattingOmitted: prepared.preview.formattingOmitted };
};

/** The styles and the paragraphs of the body, with style ids told by name. */
const seen = (doc: CanonicalDocumentV5) => {
  const styles = doc.paragraphStyles ?? [];
  const name = (id: string) => styles.find((style) => style.id === id)?.name;
  return {
    styles: styles.map(({ id: _, ...style }) => style),
    paragraphs: doc.nodes.flatMap((node) =>
      node.type === "paragraph" &&
      node.children.some((run) => "text" in run && run.text.startsWith("Izmišljeni"))
        ? [
            {
              text: node.children.map((run) => ("text" in run ? run.text : "")).join(""),
              style: node.style === undefined ? undefined : name(node.style),
              align: node.align,
              indent: node.indent,
              layout: node.layout,
            },
          ]
        : [],
    ),
  };
};

const styleXml = (bytes: Uint8Array) =>
  strFromU8(unzipSync(bytes)["word/styles.xml"]!).match(
    /<w:style [^>]*w:styleId="OwnStyle\d+".*?<\/w:style>/gu,
  );

describe("the student's paragraph styles through Word and back (ED-POB-117-SRV)", () => {
  const original = document([
    paragraph(1),
    paragraph(2, { style: styleId(1) }),
    paragraph(3, {
      style: styleId(1),
      align: "left",
      indent: 0,
      layout: { keepWithNext: false, spaceAfter: 0 },
    }),
    paragraph(4, { align: "right" }),
  ]);

  it("are the same styles, and the paragraphs keep what they set over them", async () => {
    const { doc, formattingOmitted } = await imported(exported(original));
    const before = seen(original);
    const after = seen(doc);
    expect(after.styles).toEqual(before.styles);
    expect(after.paragraphs).toEqual(before.paragraphs);
    // Nothing a style carries is counted as left out.
    expect(
      formattingOmitted.filter(({ kind }) =>
        ["bold", "italic", "caps", "color", "underline", "underlineStyle"].includes(kind),
      ),
    ).toEqual([]);
    expect(styleXml(exported(doc))).toEqual(styleXml(exported(original)));
  });

  it("takes a custom style of another file only when a paragraph uses it", async () => {
    const files = unzipSync(exported(original));
    const own = (name: string) =>
      strFromU8(files[name]!)
        .replaceAll("OwnStyle1", "Istaknuto")
        .replaceAll("OwnStyle2", "Neupotrijebljenistil");
    const other = zipSync({
      ...files,
      "word/styles.xml": strToU8(own("word/styles.xml")),
      "word/document.xml": strToU8(own("word/document.xml")),
    });
    const { doc } = await imported(other);
    expect(seen(doc).styles.map((style) => style.name)).toEqual(["Istaknuto"]);
  });

  it("leaves the paragraph without a style when the document refuses its name", async () => {
    const files = unzipSync(exported(original));
    const renamed = zipSync({
      ...files,
      "word/styles.xml": strToU8(
        strFromU8(files["word/styles.xml"]!).replace('w:val="Istaknuto"', 'w:val="A, B"'),
      ),
    });
    const { doc, formattingOmitted } = await imported(renamed);
    expect(seen(doc).styles.map((style) => style.name)).toEqual(["Neupotrijebljeni stil"]);
    expect(seen(doc).paragraphs.map((p) => p.style)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(formattingOmitted.map(({ kind }) => kind)).toContain("bold");
  });

  it("leaves a paragraph without the style when a part of its text turns the style's bold off", async () => {
    const files = unzipSync(exported(original));
    const xml = strFromU8(files["word/document.xml"]!);
    const at = xml.indexOf("Izmišljeni odlomak 2");
    const run = xml.lastIndexOf("<w:r>", at);
    const plain = zipSync({
      ...files,
      "word/document.xml": strToU8(
        `${xml.slice(0, run)}<w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>Nije podebljano. </w:t></w:r>${xml.slice(run)}`,
      ),
    });
    const { doc, formattingOmitted } = await imported(plain);
    const styleOf = (text: string) => {
      const node = doc.nodes.find(
        (one) =>
          one.type === "paragraph" &&
          one.children.some((child) => "text" in child && child.text.includes(text)),
      );
      return node?.type === "paragraph" ? node.style : undefined;
    };
    expect(styleOf("odlomak 2")).toBeUndefined();
    expect(styleOf("odlomak 3")).toBeDefined();
    expect(formattingOmitted.map(({ kind }) => kind)).toContain("bold");
  });
});
