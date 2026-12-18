// The checks of a drawing upload that the service makes before it reaches the
// database or storage (PRILOG-CRTEZ-VERZIJE-SRV). Invented data only.
import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import type { WithActor } from "../../database/index.ts";
import type { AttachmentStorage } from "../attachments/index.ts";
import { createDrawingAttachmentService, type VersionUpload } from "./service.ts";

const ASSIGNMENT = "00000000-0000-4000-8000-000000000001";
const TOKEN = "D".repeat(43);

function service() {
  const calls: string[] = [];
  const withActor: WithActor = () => {
    calls.push("withActor");
    return Promise.reject(new Error("the database is not reached in this test"));
  };
  const storage: AttachmentStorage = {
    put: () => Promise.reject(new Error("storage is not reached in this test")),
    read: () => Promise.reject(new Error("storage is not reached in this test")),
  };
  return { calls, service: createDrawingAttachmentService(withActor, storage) };
}

const b64 = (bytes: Buffer | string) => Buffer.from(bytes).toString("base64");
const DXF = "0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>';
const DWG = Buffer.concat([Buffer.from("AC1032"), Buffer.alloc(200, 1)]);

/** A structurally complete PNG (signature, IHDR, one IDAT, IEND); CRCs are not checked. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc(1 + width * 4))),
    Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
  ]);
}

const upload = (overrides: Partial<VersionUpload>): VersionUpload => ({
  fileName: "tlocrt.dxf",
  contentBase64: b64(DXF),
  displayContentBase64: null,
  summary: "Prvi nacrt prizemlja.",
  ...overrides,
});

async function add(title: string, overrides: Partial<VersionUpload>) {
  const { calls, service: s } = service();
  const result = s.add(TOKEN, ASSIGNMENT, title, upload(overrides));
  return { calls, result };
}

describe("drawing upload checks", () => {
  it.each([
    ["a DXF", { fileName: "tlocrt.dxf", contentBase64: b64(DXF) }],
    ["a DWG, never read further", { fileName: "presjek.dwg", contentBase64: b64(DWG) }],
    ["an inert SVG", { fileName: "skica.svg", contentBase64: b64(SVG) }],
    ["a PDF", { fileName: "nacrt.pdf", contentBase64: b64("%PDF-1.7\n%%EOF\n") }],
    ["a PNG", { fileName: "pogled.png", contentBase64: b64(png(10, 10)) }],
    [
      "a DWG with an SVG display",
      { fileName: "a.dwg", contentBase64: b64(DWG), displayContentBase64: b64(SVG) },
    ],
  ])("lets %s through to the database", async (_name, overrides) => {
    const { calls, result } = await add("Tlocrt prizemlja", overrides);
    await expect(result).rejects.toThrow("the database is not reached");
    expect(calls).toEqual(["withActor"]);
  });

  it.each([
    ["a name with another extension", { fileName: "tlocrt.dwg" }],
    ["bytes of no drawing format", { fileName: "a.dxf", contentBase64: b64("plain text\n") }],
    [
      "an SVG with script",
      { fileName: "a.svg", contentBase64: b64(SVG.replace("<rect", "<script>x</script><rect")) },
    ],
    [
      "a PNG over the pixel limit",
      { fileName: "a.png", contentBase64: b64(png(100_000, 100_000)) },
    ],
    ["a DWG as the display image", { displayContentBase64: b64(DWG) }],
    ["a DXF as the display image", { displayContentBase64: b64(DXF) }],
    ["Base64 that does not round-trip", { contentBase64: "QUJD" + "\n" }],
    ["an empty summary", { summary: "   " }],
    ["a summary with a control character", { summary: "a\u0007b" }],
  ])("refuses %s before the database", async (_name, overrides) => {
    const { calls, result } = await add("Tlocrt", overrides);
    await expect(result).resolves.toEqual({ status: "invalid_input" });
    expect(calls).toEqual([]);
  });

  it("refuses an empty or too long title before the database", async () => {
    for (const title of ["  ", "x".repeat(201)]) {
      const { calls, result } = await add(title, {});
      await expect(result).resolves.toEqual({ status: "invalid_input" });
      expect(calls).toEqual([]);
    }
  });

  it("refuses a file over the size limit as body_too_large", async () => {
    const big = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(10 * 1024 * 1024)]);
    const { calls, result } = await add("Velik", { fileName: "a.pdf", contentBase64: b64(big) });
    await expect(result).resolves.toEqual({ status: "body_too_large" });
    expect(calls).toEqual([]);
  });

  it("checks a new version the same way", async () => {
    const { calls, service: s } = service();
    await expect(
      s.addVersion(TOKEN, ASSIGNMENT, 1, upload({ fileName: "a.svg" })),
    ).resolves.toEqual({ status: "invalid_input" });
    expect(calls).toEqual([]);
  });
});
