// UVOZ-SLIKA: pictures of a DOCX become image blocks of document v4 once the caller has stored
// them as attachments (the alt text is not carried, document v4 has no alt field); what cannot be taken stays counted as
// left out. Packages are built in memory; the pictures are invented 1 x 1 files.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";

import {
  IMPORT_IMAGE_MAX_BYTES,
  IMPORT_IMAGE_MAX_COUNT,
  IMPORT_IMAGE_MAX_REFERENCES,
  IMPORT_IMAGE_MAX_TOTAL_BYTES,
} from "./convert-v4.ts";
import { readDocxV4 } from "./index.ts";

// Counts SHA-256 runs over picture bytes (data starting with the PNG signature).
const hashed = vi.hoisted(() => ({ pictures: 0 }));
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  const sig = [0x89, 0x50, 0x4e, 0x47];
  const createHash: typeof actual.createHash = (algorithm, options) => {
    const hash = actual.createHash(algorithm, options);
    const update = hash.update.bind(hash) as (data: unknown) => typeof hash;
    hash.update = ((data: unknown) => {
      if (data instanceof Uint8Array && sig.every((b, i) => data[i] === b)) hashed.pictures++;
      return update(data);
    }) as typeof hash.update;
    return hash;
  };
  return { ...actual, createHash, default: { ...actual, createHash } };
});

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
// The route holds the file to 2 MiB; the reader's own bounds are tested with a wider input.
const WIDE = { ...IMPORT_READ_LIMITS, maxInputBytes: 64 * 1024 * 1024, maxRatio: 1_000_000 };
const read = (bytes: Uint8Array, attached?: Map<string, typeof STORED>) => {
  const r = readDocxV4(bytes, WIDE, uuid, attached, true);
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

  it("second pass makes an image block with the attachment, after its paragraph, and no title from the alt text", () => {
    const sha = read(bytes).images[0]!.sha256;
    const r = read(bytes, new Map([[sha, STORED]]));
    expect(r.omitted).toEqual([]);
    expect(r.content.nodes.map((x) => x.type)).toEqual(["paragraph", "image"]);
    // The alt text (Word often writes a generated one) is not the visible title of the figure.
    expect(r.content.nodes[1]).not.toHaveProperty("title");
    expect(r.content.nodes[1]).toMatchObject({
      type: "image",
      ...STORED,
      widthPercent: 50,
      align: "center",
    });
  });

  it("a picture alone in its paragraph leaves no empty paragraph", () => {
    const only = pack(para(drawing("rId10")), { "a.png": PNG });
    const sha = read(only).images[0]!.sha256;
    const r = read(only, new Map([[sha, STORED]]));
    expect(r.content.nodes.map((x) => x.type)).toEqual(["image"]);
  });

  it("the same picture twice is one stored picture and two blocks", () => {
    const twice = pack(para(drawing("rId10") + drawing("rId10")), { "a.png": PNG });
    const first = read(twice);
    expect(first.images).toHaveLength(1);
    const r = read(twice, new Map([[first.images[0]!.sha256, STORED]]));
    expect(r.content.nodes.map((x) => x.type)).toEqual(["image", "image"]);
  });

  it("many references to one picture hash it once and stop at the reference bound", () => {
    const refs = IMPORT_IMAGE_MAX_REFERENCES + 7;
    const many = pack(para(drawing("rId10").repeat(refs)), { "a.png": PNG });
    hashed.pictures = 0;
    const first = read(many);
    expect(hashed.pictures).toBe(1);
    expect(first.images).toHaveLength(1);
    hashed.pictures = 0;
    const r = read(many, new Map([[first.images[0]!.sha256, STORED]]));
    expect(hashed.pictures).toBe(1);
    expect(r.content.nodes.filter((x) => x.type === "image")).toHaveLength(
      IMPORT_IMAGE_MAX_REFERENCES,
    );
    expect(r.omitted).toEqual([{ omittedKind: "image", count: 7 }]);
  });

  it("without pictures asked for, no picture is read or hashed and each is counted", () => {
    const twice = pack(para(drawing("rId10") + drawing("rId10")), { "a.png": PNG });
    hashed.pictures = 0;
    const r = readDocxV4(twice, WIDE, uuid);
    if (!r.ok) throw new Error(r.code);
    expect(hashed.pictures).toBe(0);
    expect(r.images).toEqual([]);
    expect(r.omitted).toEqual([{ omittedKind: "image", count: 2 }]);
  });

  it("a picture the store did not take stays counted as left out", () => {
    const r = read(bytes, new Map());
    expect(r.omitted).toEqual([{ omittedKind: "image", count: 1 }]);
  });

  it("refuses pictures that are not PNG or JPEG by type or by signature", () => {
    const gif = pack(para(drawing("rId10")), { "a.gif": PNG });
    expect(read(gif).images).toEqual([]);
    const fake = pack(para(drawing("rId10")), {
      "a.png": Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]),
    });
    expect(read(fake).images).toEqual([]);
    expect(read(fake).omitted).toEqual([{ omittedKind: "image", count: 1 }]);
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

  // A picture of the bound's size: a valid PNG start, padded with stored (not deflated) bytes.
  const sized = (bytes: number, tail: number) => {
    const out = new Uint8Array(bytes);
    out.set(PNG);
    out[bytes - 1] = tail;
    return out;
  };
  const stored = (r: ReturnType<typeof read>) => r.content.nodes.filter((n) => n.type === "image");

  it("takes a picture of exactly 5 MiB and leaves out one byte more, counted as image", () => {
    const at = pack(para(drawing("rId10")), { "a.png": sized(IMPORT_IMAGE_MAX_BYTES, 1) });
    const sha = read(at).images[0]!.sha256;
    expect(stored(read(at, new Map([[sha, STORED]])))).toHaveLength(1);
    const over = pack(para(drawing("rId10")), { "a.png": sized(IMPORT_IMAGE_MAX_BYTES + 1, 1) });
    const r = read(over);
    expect(r.images).toEqual([]);
    expect(r.omitted).toEqual([{ omittedKind: "image", count: 1 }]);
  });

  it("holds the total of 20 MiB: the picture that would pass it is left out and counted", () => {
    const each = IMPORT_IMAGE_MAX_BYTES;
    const fit = Math.floor(IMPORT_IMAGE_MAX_TOTAL_BYTES / each);
    const media = Object.fromEntries(
      Array.from({ length: fit + 1 }, (_, i) => [`p${i}.png`, sized(each, i + 1)]),
    );
    const body = para(
      Object.keys(media)
        .map((_, i) => drawing(`rId${i + 10}`))
        .join(""),
    );
    const r = read(pack(body, media));
    expect(r.images).toHaveLength(fit);
    expect(r.omitted).toEqual([{ omittedKind: "image", count: fit + 1 }]);
    // One byte less per picture would let the last one in: the bound is the total, not the count.
    const smaller = Object.fromEntries(
      Array.from({ length: fit + 1 }, (_, i) => [`p${i}.png`, sized(each - 1, i + 1)]),
    );
    const body2 = para(
      Object.keys(smaller)
        .map((_, i) => drawing(`rId${i + 10}`))
        .join(""),
    );
    expect(read(pack(body2, smaller)).images).toHaveLength(fit);
  });
});

describe("a page break before a paragraph that only holds a picture", () => {
  it("is counted as left out, since no block carries it", () => {
    const only = pack(para("<w:pPr><w:pageBreakBefore/></w:pPr>" + drawing("rId10")), {
      "a.png": PNG,
    });
    const sha = read(only).images[0]!.sha256;
    const r = readDocxV4(only, WIDE, uuid, new Map([[sha, STORED]]), true, true);
    if (!r.ok) throw new Error(r.code);
    expect(r.content.nodes.map((x) => x.type)).toEqual(["image"]);
    expect(r.formattingOmitted).toContainEqual({ kind: "pageBreak", count: 1 });
  });
});
