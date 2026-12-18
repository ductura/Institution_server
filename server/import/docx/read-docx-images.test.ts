// UVOZ-SLIKA: pictures of a DOCX become image blocks of document v4 once the caller has stored
// them as attachments; alt text becomes the figure title; what cannot be taken stays counted as
// left out. Packages are built in memory; the pictures are invented 1 x 1 files.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";

import { IMPORT_IMAGE_MAX_COUNT } from "./convert-v4.ts";
import { readDocxV4 } from "./index.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const WP = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAANSURBVBhXY2BgYGAAAAAFAAGKM+MAAAAAAElFTkSuQmCC",
    "base64",
  ),
);
const withTail = (tail: number) => Uint8Array.from([...PNG, tail]);

const drawing = (embed: string, descr?: string, cx = 2_743_200) =>
  `<w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="100"/>` +
  `<wp:docPr id="1" name="Slika"${descr === undefined ? "" : ` descr="${descr}"`}/>` +
  `<a:graphic><a:graphicData><a:blip r:embed="${embed}"/></a:graphicData></a:graphic>` +
  "</wp:inline></w:drawing></w:r>";
const para = (inner: string) => `<w:p>${inner}</w:p>`;
const text = (t: string) => `<w:r><w:t>${t}</w:t></w:r>`;

function pack(body: string, media: Record<string, Uint8Array>, contentType = "image/png") {
  const rels = Object.keys(media)
    .map(
      (name, i) => `<Relationship Id="rId${i + 10}" Type="${RNS}/image" Target="media/${name}"/>`,
    )
    .join("");
  const types =
    `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `<Default Extension="png" ContentType="${contentType}"/>` +
    `<Default Extension="gif" ContentType="image/gif"/>` +
    `<Override PartName="/word/document.xml" ContentType="${MAIN}"/></Types>`;
  return zipSync({
    "[Content_Types].xml": strToU8(types),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RNS}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": strToU8(
      `${HEAD}<w:document ${W} ${R} ${A} ${WP}><w:body>${body}<w:sectPr/></w:body></w:document>`,
    ),
    "word/_rels/document.xml.rels": strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
    ),
    ...Object.fromEntries(Object.entries(media).map(([n, b]) => [`word/media/${n}`, b])),
  });
}

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}`;
const STORED = {
  attachmentId: "11111111-1111-4111-8111-111111111111",
  attachmentSha256: "a".repeat(64),
};
const read = (bytes: Uint8Array, attached?: Map<string, typeof STORED>) => {
  const r = readDocxV4(bytes, IMPORT_READ_LIMITS, uuid, attached);
  if (!r.ok) throw new Error(r.code);
  return r;
};

describe("DOCX pictures (UVOZ-SLIKA)", () => {
  const bytes = pack(para(text("Prije") + drawing("rId10", "Kompostište u dvorištu")), {
    "a.png": PNG,
  });

  it("first pass gathers the picture and still counts it as left out", () => {
    const r = read(bytes);
    expect(r.images).toHaveLength(1);
    expect(r.images[0]!.mediaType).toBe("image/png");
    expect(r.omitted).toEqual([{ omittedKind: "image", count: 1 }]);
    expect(r.content.nodes.map((x) => x.type)).toEqual(["paragraph"]);
  });

  it("second pass makes an image block with the attachment and the alt text, after its paragraph", () => {
    const sha = read(bytes).images[0]!.sha256;
    const r = read(bytes, new Map([[sha, STORED]]));
    expect(r.omitted).toEqual([]);
    expect(r.content.nodes.map((x) => x.type)).toEqual(["paragraph", "image"]);
    expect(r.content.nodes[1]).toMatchObject({
      type: "image",
      ...STORED,
      title: "Kompostište u dvorištu",
      widthPercent: 50,
      align: "center",
    });
  });

  it("a picture alone in its paragraph leaves no empty paragraph; no alt text gives no title", () => {
    const only = pack(para(drawing("rId10")), { "a.png": PNG });
    const sha = read(only).images[0]!.sha256;
    const r = read(only, new Map([[sha, STORED]]));
    expect(r.content.nodes.map((x) => x.type)).toEqual(["image"]);
    expect(r.content.nodes[0]).not.toHaveProperty("title");
  });

  it("the same picture twice is one stored picture and two blocks", () => {
    const twice = pack(para(drawing("rId10") + drawing("rId10")), { "a.png": PNG });
    const first = read(twice);
    expect(first.images).toHaveLength(1);
    const r = read(twice, new Map([[first.images[0]!.sha256, STORED]]));
    expect(r.content.nodes.map((x) => x.type)).toEqual(["image", "image"]);
  });

  it("a picture the store did not take stays counted as left out", () => {
    const r = read(bytes, new Map());
    expect(r.omitted).toEqual([{ omittedKind: "image", count: 1 }]);
  });

  it("refuses pictures that are not PNG or JPEG by type or by signature, and over-long alt text is dropped", () => {
    const gif = pack(para(drawing("rId10")), { "a.gif": PNG });
    expect(read(gif).images).toEqual([]);
    const fake = pack(para(drawing("rId10")), {
      "a.png": Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]),
    });
    expect(read(fake).images).toEqual([]);
    expect(read(fake).omitted).toEqual([{ omittedKind: "image", count: 1 }]);
    const long = pack(para(drawing("rId10", "x".repeat(501))), { "a.png": PNG });
    const sha = read(long).images[0]!.sha256;
    expect(read(long, new Map([[sha, STORED]])).content.nodes[0]).not.toHaveProperty("title");
  });

  it("a missing relationship and a linked picture are left out", () => {
    const missing = pack(para(drawing("rId99")), { "a.png": PNG });
    expect(read(missing).images).toEqual([]);
    expect(read(missing).omitted).toEqual([{ omittedKind: "image", count: 1 }]);
  });

  it("takes at most the allowed number of different pictures; the rest is counted", () => {
    const count = IMPORT_IMAGE_MAX_COUNT + 2;
    const media = Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`p${i}.png`, withTail(i)]),
    );
    const body = para(
      Object.keys(media)
        .map((_, i) => drawing(`rId${i + 10}`))
        .join(""),
    );
    const r = read(pack(body, media));
    expect(r.images).toHaveLength(IMPORT_IMAGE_MAX_COUNT);
    expect(r.omitted).toEqual([{ omittedKind: "image", count: count }]);
  });
});
