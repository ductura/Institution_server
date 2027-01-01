// ED-POB-142-SRV: a reader is served the blurred copy in place of the picture the text names. The
// files made for that reader hold the bytes of the copy, and still no bytes but the recorded ones.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { merlinHr, messagesHr } from "../../../locales/index.ts";
import { slidesSnapshotText, type CanonicalDocumentV4 } from "../../domain/index.ts";
import {
  buildExportModel,
  renderDocx,
  renderOdt,
  renderSlidesPptx,
  type ExportImageFile,
  type ExportImages,
} from "./index.ts";
import { crc32 } from "./zip.ts";

// Every document, name and picture below is invented.
const LABELS = merlinHr.exportLabels;
const COVER = {
  institution: "Ustanova",
  unit: "Sastavnica",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
  place: "Grad",
  date: "2027.",
};
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PICTURE = id(900);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A whole PNG, 40 × 20; `shade` is its only row filter byte and tells two pictures apart. */
function png(shade: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  return new Uint8Array(
    Buffer.concat([
      Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
      chunk("IHDR", Uint8Array.of(0, 0, 0, 40, 0, 0, 0, 20, 8, 0, 0, 0, 0)),
      chunk("IDAT", Uint8Array.of(shade)),
      chunk("IEND", new Uint8Array()),
    ]),
  );
}
const ORIGINAL = png(1);
const COPY = png(2);
const NAMED = { attachmentId: PICTURE, attachmentSha256: sha(ORIGINAL) };

/** The pictures of a ZIP written by writeZip (stored, not packed). */
function picturesOf(zip: Uint8Array): Uint8Array[] {
  const view = Buffer.from(zip);
  const out: Uint8Array[] = [];
  for (let at = 0; view.readUInt32LE(at) === 0x04034b50;) {
    const size = view.readUInt32LE(at + 22);
    const start = at + 30 + view.readUInt16LE(at + 26);
    const name = view.subarray(at + 30, start).toString();
    if (name.endsWith(".png")) out.push(new Uint8Array(view.subarray(start, start + size)));
    at = start + size;
  }
  return out;
}

const text = {
  schemaVersion: 4,
  sources: [],
  nodes: [
    {
      type: "image",
      id: id(1),
      ...NAMED,
      title: "Graf",
      number: 1,
      source: "",
      widthPercent: 50,
      align: "center",
    },
  ],
} as unknown as CanonicalDocumentV4;
const deck = slidesSnapshotText({
  documentKind: "slides",
  schemaVersion: 1,
  slides: [
    {
      id: id(2),
      layout: "imageOnly",
      blocks: [{ type: "image", id: id(3), slot: "image", ...NAMED, alt: "Graf" }],
    },
  ],
} as unknown as Parameters<typeof slidesSnapshotText>[0]);

const model = () => buildExportModel(text, LABELS, { kind: "legacy" });
const FORMATS: [string, (images: ExportImages) => Uint8Array | string][] = [
  ["DOCX", (images) => renderDocx(model(), COVER, undefined, images)],
  ["ODT", (images) => renderOdt(model(), COVER, undefined, images)],
  [
    "PPTX",
    (images) => {
      const made = renderSlidesPptx({
        snapshot: new TextEncoder().encode(deck),
        images,
        labels: messagesHr.slidesExport,
      });
      return made.status === "rendered" ? made.bytes : JSON.stringify(made);
    },
  ],
];
const picturesIn = (made: Uint8Array | string) =>
  typeof made === "string" ? made : picturesOf(made);

describe.each(FORMATS)("%s", (name, render) => {
  const made = (file: ExportImageFile) => picturesIn(render(new Map([[PICTURE, file]])));
  const refused = name === "PPTX" ? (expect.stringContaining("image_hash_mismatch") as string) : [];

  it("holds the copy, and not the original, for who is served the copy", () => {
    expect(made({ bytes: COPY, servedSha256: sha(COPY) })).toEqual([COPY]);
  });
  it("holds the original for who is served the original", () => {
    expect(made({ bytes: ORIGINAL })).toEqual([ORIGINAL]);
  });
  it("prints no bytes that are not the recorded ones", () => {
    expect(made({ bytes: COPY })).toEqual(refused);
    expect(made({ bytes: ORIGINAL, servedSha256: sha(COPY) })).toEqual(refused);
  });
});
