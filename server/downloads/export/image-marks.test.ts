import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { merlinHr } from "../../../locales/index.ts";
import {
  DOCUMENT_COLOR_HEX,
  newNodeId,
  type ImageAnnotation,
  type ImageScale,
} from "../../domain/index.ts";
import { lengthText, markShapes, type MarkShape } from "./image-marks.ts";
import { buildExportModel, renderDocx, renderOdt, type ExportCover } from "./index.ts";
import { crc32 } from "./zip.ts";

const NO_CROP = { left: 0, right: 0, top: 0, bottom: 0 };
const SCALE: ImageScale = { width: 2000, unit: "um" };
const PICTURE = { width: 8000, height: 4000, crop: NO_CROP };
const shapes = (
  annotations: ImageAnnotation[],
  picture: Parameters<typeof markShapes>[2] = PICTURE,
  scale: ImageScale | undefined = SCALE,
): MarkShape[] => markShapes(annotations, scale, picture);
const red = DOCUMENT_COLOR_HEX.red.text.slice(1);
const at = (x: number, y: number) => ({ x, y });

const ALL: ImageAnnotation[] = [
  { kind: "arrow", color: "red", from: at(2000, 2000), to: at(4000, 4000) },
  { kind: "number", color: "blue", at: at(5000, 5000), value: 12 },
  { kind: "text", color: "green", at: at(3000, 7000), text: "Jezgra & <ovojnica>" },
  { kind: "dimension", color: "red", from: at(3000, 6000), to: at(6000, 6000), text: "12 mm" },
  { kind: "scaleBar", color: "blue", at: at(2000, 9000), length: 500 },
  {
    kind: "detail",
    color: "orange",
    source: { x: 7000, y: 6000, width: 1000, height: 1000 },
    target: { x: 6000, y: 1000, width: 3000, height: 3000 },
  },
];

describe("what a student drew on an image, as printed (v5 §2.29)", () => {
  it("puts a place on the picture as sized, and on what is left after cropping", () => {
    const arrow: ImageAnnotation = {
      kind: "arrow",
      color: "red",
      from: at(2000, 2000),
      to: at(6000, 5000),
    };
    expect(shapes([arrow]).at(-1)).toEqual({
      kind: "line",
      from: at(1600, 800),
      to: at(4800, 2000),
      color: red,
      width: 30,
      heads: "end",
    });
    const crop = { left: 20, right: 30, top: 10, bottom: 0 };
    expect(shapes([arrow], { width: 5000, height: 3600, crop }).at(-1)).toMatchObject({
      from: at(0, 400),
      to: at(4000, 1600),
    });
  });

  it.each(ALL.map((mark) => [mark.kind, mark] as const))(
    "does not draw a %s with a place in the part cut off",
    (_kind, mark) => {
      expect(shapes([mark])).not.toEqual([]);
      const picture = { ...PICTURE, crop: { left: 45, right: 45, top: 0, bottom: 45 } };
      const seen = mark.kind === "number";
      expect(shapes([mark], picture).length > 0).toBe(seen);
    },
  );

  it("draws a place exactly on the edge of the crop", () => {
    const mark: ImageAnnotation = { kind: "number", color: "blue", at: at(2000, 0), value: 1 };
    expect(shapes([mark], { ...PICTURE, crop: { ...NO_CROP, left: 20 } })).toHaveLength(1);
    expect(shapes([mark], { ...PICTURE, crop: { ...NO_CROP, left: 21 } })).toEqual([]);
  });

  it("measures a bar by the scale of the whole picture and writes its length", () => {
    const bar: ImageAnnotation = {
      kind: "scaleBar",
      color: "red",
      at: at(1000, 9000),
      length: 500,
    };
    const [, line, label] = shapes([bar]);
    // 500 of 2000 is a quarter of the whole width.
    expect(line).toMatchObject({ from: at(800, 3600), to: at(2800, 3600), heads: "none" });
    expect(label).toMatchObject({ kind: "text", text: "0,5 um" });
    // A bar that would reach over the right edge is not drawn, and neither is one without a scale.
    expect(shapes([{ ...bar, length: 1900 }])).toEqual([]);
    expect(markShapes([bar], undefined, PICTURE)).toEqual([]);
    expect(lengthText(1_000_000_000, "km")).toBe("1000000 km");
    expect(lengthText(1, "nm")).toBe("0,001 nm");
  });

  it("keeps the proportions of a detail, in the middle of its frame", () => {
    const [, , picture] = shapes([ALL[5]!]);
    // The source is 800 x 400 twips, its frame 2400 x 1200; then a frame too tall for it.
    expect(picture).toEqual({
      kind: "picture",
      x: 4800,
      y: 400,
      width: 2400,
      height: 1200,
      cut: { left: 70, top: 60, right: 20, bottom: 30 },
    });
    const tall = { ...ALL[5]!, target: { x: 5000, y: 0, width: 1000, height: 5000 } };
    expect(shapes([tall as ImageAnnotation])[2]).toMatchObject({ y: 800, width: 800, height: 400 });
  });

  it("keeps every text inside the picture, also a long one on a small picture", () => {
    const small = { width: 1800, height: 1200, crop: NO_CROP };
    const marks: ImageAnnotation[] = [
      { kind: "text", color: "red", at: at(9900, 9900), text: "riječ ".repeat(20).trim() },
      { kind: "number", color: "red", at: at(10_000, 10_000), value: 99 },
      { kind: "dimension", color: "red", from: at(0, 0), to: at(0, 300), text: "M".repeat(60) },
      { kind: "scaleBar", color: "red", at: at(0, 0), length: 100 },
    ];
    const texts = shapes(marks, small).filter((s) => s.kind === "text");
    expect(texts).toHaveLength(4);
    for (const s of texts) {
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.x + s.width).toBeLessThanOrEqual(small.width);
      expect(s.y + s.height).toBeLessThanOrEqual(small.height);
    }
  });
});

const ATT = "ffffffff-ffff-4fff-8fff-ffffffffffff";
/** A PNG of 800 x 400: IHDR, one IDAT and IEND, each with its CRC. */
function png(): Uint8Array {
  const chunk = (type: string, data: Uint8Array): number[] => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return [...out];
  };
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, 800);
  new DataView(header.buffer).setUint32(4, 400);
  header[8] = 8;
  return Uint8Array.from([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk("IHDR", header),
    ...chunk("IDAT", Uint8Array.of(0)),
    ...chunk("IEND", new Uint8Array(0)),
  ]);
}

const COVER: ExportCover = {
  institution: "Izmišljeno sveučilište",
  unit: "Izmišljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
};
const bytes = png();
const files = new Map([[ATT, { bytes }]]);
const modelOf = (extra: object) =>
  buildExportModel(
    {
      schemaVersion: 5,
      sources: [],
      nodes: [
        {
          type: "image",
          id: newNodeId(() => "00000000-0000-4000-8000-000000000001"),
          widthPercent: 100,
          align: "center",
          landscape: false,
          title: "Presjek",
          attachmentId: ATT,
          attachmentSha256: createHash("sha256").update(bytes).digest("hex"),
          ...extra,
        },
      ],
    } as unknown as Parameters<typeof buildExportModel>[0],
    merlinHr.exportLabels,
    { kind: "legacy" },
  );
/** The stored entries of the file are not packed, so its text can be read as it stands. */
const text = (file: Uint8Array): string => new TextDecoder().decode(file);
const docx = (extra: object, images = files): string =>
  text(renderDocx(modelOf(extra), COVER, undefined, images));
const odt = (extra: object, images = files): string =>
  text(renderOdt(modelOf(extra), COVER, undefined, images));
const count = (all: string, part: string): number => all.split(part).length - 1;
const MARKED = { scale: SCALE, annotations: ALL };

describe("the marks in the file of the work", () => {
  it("writes them in Word as shapes over the picture, with the picture alone beside them", () => {
    const file = docx(MARKED);
    const [choice = "", fallback = ""] = file.split("<mc:Fallback>");
    expect(choice).toContain('<mc:Choice Requires="wpg">');
    expect(count(choice, "<pic:pic>")).toBe(2); // the picture and the detail
    expect(choice).toContain('<a:srcRect l="70000" t="60000" r="20000" b="30000"/>');
    expect(choice).toContain("Jezgra &amp; &lt;ovojnica&gt;");
    for (const words of ["12 mm", "0,5 um", ">12<"]) expect(choice).toContain(words);
    expect(count(fallback, "<pic:pic>")).toBe(1);
    expect(fallback).not.toContain("<wps:");
    const ids = [...choice.matchAll(/<(?:wps|pic):cNvPr id="(\d+)"/gu)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("writes them in OpenDocument as one group with the picture", () => {
    const file = odt(MARKED);
    expect(count(file, "<draw:g ")).toBe(1);
    expect(count(file, "<draw:image ")).toBe(2);
    expect(count(file, "<draw:polygon ")).toBe(3); // one arrow and both ends of the dimension
    expect(file).toContain("Jezgra &amp; &lt;ovojnica&gt;");
    for (const words of ["12 mm", "0,5 um", ">12<"]) expect(file).toContain(words);
  });

  it.each([
    ["Word", docx],
    ["OpenDocument", odt],
  ])("leaves the file of the picture as it is and stores it once in %s", (_format, write) => {
    const plain = write({});
    const marked = write(MARKED);
    const stored = text(bytes);
    expect(count(plain, stored)).toBe(1);
    expect(count(marked, stored)).toBe(1);
    expect(write(MARKED)).toBe(marked);
    // Without marks, with a scale only, or with marks none of which is seen: the same file as ever.
    expect(write({ scale: SCALE })).toBe(plain);
    const unseen = [{ kind: "number", color: "red", at: at(0, 0), value: 1 }];
    const crop = { left: 10, right: 0, top: 0, bottom: 0 };
    expect(write({ crop, annotations: unseen })).toBe(write({ crop }));
  });

  it.each([
    ["Word", docx],
    ["OpenDocument", odt],
  ])("prints no mark when the picture itself is not available in %s", (_format, write) => {
    const file = write(MARKED, new Map());
    expect(file).toContain(merlinHr.exportLabels.imageUnavailable);
    expect(file).not.toContain("ovojnica");
  });
});
