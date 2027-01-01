import { describe, expect, it, vi } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { canonicalizeJcs, validateVersionedDocument } from "../../domain/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { v5ReleaseDocument } from "../../../test-support/v5-release/index.ts";
import { buildExportModel } from "./model.ts";
import { referencesOf } from "./references-v5.ts";
import { renderWorkDocx, renderWorkOdt } from "./index.ts";
import { createSnapshotPdf, freezePdfSource } from "./pdf/index.ts";

const GROUP = "22222222-2222-4222-8222-000000000001";
const image = (n: number, extra: object = {}) => ({
  type: "image",
  id: `11111111-1111-4111-8111-0000000000e${n}`,
  widthPercent: 100,
  align: "center",
  landscape: false,
  ...extra,
});
const grouped = (n: number, title: string) =>
  image(n, { title, group: { id: GROUP, columns: 2, title: "Tri pogleda" } });

const base = v5ReleaseDocument(false);
const doc = {
  ...base,
  nodes: [grouped(1, "Sprijeda"), grouped(2, "Straga"), grouped(3, "Odozgo"), image(4)],
  sources: [],
};
const input = {
  body: canonicalizeJcs(doc),
  revision: 1,
  savedAt: "2026-12-25T10:00:00.000Z",
  citations: { kind: "styled", style: "fpzg" },
  labels: merlinHr.exportLabels,
} as const;
const part = (result: ReturnType<typeof renderWorkDocx>, name: string) => {
  if (result.status !== "rendered") throw new Error("export refused");
  return Buffer.from(unzipStored(result.bytes).get(name)!).toString("utf8");
};
const codes = (node: object) => {
  const result = validateVersionedDocument({ ...doc, nodes: [node] });
  return result.ok ? [] : result.errors.map((error) => error.code);
};
const label = merlinHr.exportLabels.image;

describe("a group of images (ED-POB-141-SRV)", () => {
  it("accepts a group and refuses an unknown layout or text beside the image", () => {
    expect(codes(grouped(1, "a"))).toEqual([]);
    expect(codes(image(1, { group: { id: GROUP, columns: 4 } }))).toEqual(["IMAGE_GROUP_INVALID"]);
    expect(codes(image(1, { group: { id: "x", columns: 2 } }))).toEqual(["IMAGE_GROUP_INVALID"]);
    expect(
      codes(image(1, { align: "left", wrap: true, group: { id: GROUP, columns: 2 } })),
    ).toEqual(["IMAGE_WRAP_INVALID"]);
  });

  it("is one numbered figure, lettered in the order of the document", () => {
    const made = buildExportModel(doc as never, merlinHr.exportLabels, input.citations);
    const [group, after] = made.blocks;
    if (group?.kind !== "imageGroup" || after?.kind !== "image") throw new Error("shape");
    expect(group.caption).toBe(`${label} 1. Tri pogleda`);
    expect(group.items.map((item) => item.caption)).toEqual([
      "(a) Sprijeda",
      "(b) Straga",
      "(c) Odozgo",
    ]);
    expect(after.caption).toBe(`${label} 2.`);
    const references = referencesOf(doc as never, merlinHr.exportLabels, undefined as never);
    expect(
      references.reference({ type: "crossReference", targetId: image(3).id as never }).text,
    ).toBe(`${label} 1`);
    expect(references.anchor(image(3).id)).toBe(references.anchor(image(1).id));
    expect(
      references.reference({ type: "crossReference", targetId: image(4).id as never }).text,
    ).toBe(`${label} 2`);
  });

  it("reaches the PDF converter as the same grid with every caption", async () => {
    const snapshot = await freezePdfSource({
      body: input.body,
      kind: "saved",
      cover: {
        institution: "Demo fakultet",
        unit: "",
        workType: "Seminarski rad",
        student: "Izmišljena Studentica",
        mentor: "",
      },
      expiresAt: "2026-12-26T10:00:00.000Z",
      citations: input.citations,
    });
    if (snapshot === null) throw new Error("snapshot refused");
    const convert = vi.fn(async (_docx: Buffer) => Buffer.from("%PDF-1.7\n%%EOF"));
    const made = await createSnapshotPdf(snapshot, merlinHr.exportLabels, convert);
    expect(made.pdf.toString()).toBe("%PDF-1.7\n%%EOF");
    expect(convert).toHaveBeenCalledTimes(1);
    const sent = Buffer.from(
      unzipStored(convert.mock.calls[0]![0]).get("word/document.xml")!,
    ).toString("utf8");
    expect(sent.match(/<w:gridCol /g)).toHaveLength(2);
    expect(sent.match(/<w:tr>/g)).toHaveLength(2);
    // A caption may stand in several runs; the reader sees the joined text.
    const text = [...sent.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
    const captions = [
      "(a) Sprijeda",
      "(b) Straga",
      "(c) Odozgo",
      `${label} 1. Tri pogleda`,
      `${label} 2.`,
    ];
    const places = captions.map((caption) => text.indexOf(caption));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it("is a grid of two columns in Word and in ODT", () => {
    const word = part(renderWorkDocx(input), "word/document.xml");
    expect(word.match(/<w:gridCol /g)).toHaveLength(2);
    expect(word.match(/<w:tr>/g)).toHaveLength(2);
    expect(word).toContain("(c) Odozgo");
    const odt = part(renderWorkOdt(input), "content.xml");
    expect(odt).toContain('table:number-columns-repeated="2"');
    expect(odt.match(/<table:table-row>/g)).toHaveLength(2);
    expect(odt).toContain("(c) Odozgo");
  });
});
