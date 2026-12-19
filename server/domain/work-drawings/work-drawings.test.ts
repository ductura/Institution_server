import { describe, expect, it } from "vitest";

import {
  drawingMediaTypeOfFileName,
  isDwg,
  isDxf,
  isPdf,
  isWorkDrawingFileName,
  isWorkDrawingText,
} from "./index.ts";

const bytes = (text: string): Uint8Array =>
  new Uint8Array([...text].map((char) => char.charCodeAt(0)));
// An invented minimal text DXF: a header section with one comment before it.
const DXF = "999\nIzmisljeni crtez\n  0\nSECTION\n  2\nHEADER\n  0\nENDSEC\n  0\nEOF\n";

describe("drawing file types (PRILOG-CRTEZ-VERZIJE-SRV)", () => {
  it("derives the type from the extension, never from anything else", () => {
    expect(drawingMediaTypeOfFileName("tlocrt.DWG")).toBe("image/vnd.dwg");
    expect(drawingMediaTypeOfFileName("situacija.dxf")).toBe("image/vnd.dxf");
    expect(drawingMediaTypeOfFileName("presjek.svg")).toBe("image/svg+xml");
    expect(drawingMediaTypeOfFileName("plan.pdf")).toBe("application/pdf");
    expect(drawingMediaTypeOfFileName("skica.png")).toBe("image/png");
    for (const name of [
      "skica.jpg",
      "a.html",
      "dwg",
      ".dwg",
      "a.",
      "../a.dwg",
      " a.dwg",
      "a\\b.dwg",
      "a\n.dwg",
    ]) {
      expect(drawingMediaTypeOfFileName(name), name).toBeUndefined();
    }
    expect(isWorkDrawingFileName("x".repeat(255))).toBe(true);
    expect(isWorkDrawingFileName("x".repeat(256))).toBe(false);
  });

  it("checks one line of text with its bound", () => {
    expect(isWorkDrawingText("Tlocrt", 200)).toBe(true);
    expect(isWorkDrawingText("t".repeat(200), 200)).toBe(true);
    expect(isWorkDrawingText("t".repeat(201), 200)).toBe(false);
    for (const value of ["", " a", "a ", "a\nb", "a\u0085b", null, 1]) {
      expect(isWorkDrawingText(value, 200), String(value)).toBe(false);
    }
  });

  it("recognises a DWG by its version tag", () => {
    expect(isDwg(bytes("AC1015\0\0\0"))).toBe(true);
    expect(isDwg(bytes("AC1032xyz"))).toBe(true);
    expect(isDwg(bytes("AC1015"))).toBe(false);
    expect(isDwg(bytes("AC1009\0\0"))).toBe(false);
    expect(isDwg(bytes("AC1040\0\0"))).toBe(false);
    expect(isDwg(bytes("%PDF-1.7\n"))).toBe(false);
  });

  it("recognises a text DXF from its first and last group, and a binary DXF", () => {
    expect(isDxf(bytes(DXF))).toBe(true);
    expect(isDxf(bytes(DXF.replaceAll("\n", "\r\n")))).toBe(true);
    expect(isDxf(bytes(`\xEF\xBB\xBF${DXF}`))).toBe(true);
    expect(isDxf(bytes(DXF.replace("EOF", "ENDSEC")))).toBe(false);
    expect(isDxf(bytes(DXF.replace("SECTION", "TABLE")))).toBe(false);
    expect(isDxf(bytes(DXF.replace("  0\nEOF\n", "  0\n")))).toBe(false);
    expect(isDxf(bytes(DXF.replace("  2\n", "x2\n")))).toBe(false);
    expect(isDxf(bytes(DXF.replace("HEADER", "HEA\0DER")))).toBe(false);
    expect(isDxf(bytes("<svg/>"))).toBe(false);
    expect(isDxf(new Uint8Array())).toBe(false);
    expect(isDxf(bytes("AutoCAD Binary DXF\r\n\x1a\0\0\0"))).toBe(true);
    expect(isDxf(bytes("AutoCAD Binary DXF\r\n\x1a\0"))).toBe(false);
  });

  it("recognises a PDF by its header", () => {
    expect(isPdf(bytes("%PDF-1.7\n"))).toBe(true);
    expect(isPdf(bytes("%PDF-"))).toBe(false);
    expect(isPdf(bytes(" %PDF-1.7"))).toBe(false);
  });
});
