// PRILOG-CRTEZ-VERZIJE-SRV: the format of a drawing comes from its bytes, an
// SVG that could run code or reach outside itself is refused, and the words of
// a version are trimmed and bounded. Every file below is invented.
import { describe, expect, it } from "vitest";

import {
  DRAWING_DISPLAY_MAX_BYTES,
  DRAWING_MAX_BYTES,
  DRAWING_MAX_TOTAL_BYTES,
  drawingFileNameFits,
  drawingFormatOf,
  drawingText,
  isDrawingDisplayFormat,
  isDrawingFormat,
  svgIsInert,
} from "./index.ts";

const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "latin1"));
const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "utf8"));

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00,
]);
const DWG = new Uint8Array([...Buffer.from("AC1032", "latin1"), ...new Uint8Array(200)]);
const DXF = "999\nIzmisljeni crtez\n  0\nSECTION\n  2\nENTITIES\n  0\nENDSEC\n  0\nEOF\n";
const SVG =
  '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Izmišljeni tlocrt -->\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"/></defs><rect width="10" height="10" fill="url(#g)"/><use href="#g"/></svg>\n';

describe("drawingFormatOf reads the format from the bytes", () => {
  it("knows each of the five formats", () => {
    expect(drawingFormatOf(DWG)).toBe("dwg");
    expect(drawingFormatOf(bytes(DXF))).toBe("dxf");
    expect(drawingFormatOf(bytes(DXF.replaceAll("\n", "\r\n")))).toBe("dxf");
    expect(drawingFormatOf(bytes("AutoCAD Binary DXF\r\n\x1a\x00rest"))).toBe("dxf");
    expect(drawingFormatOf(utf8(SVG))).toBe("svg");
    expect(drawingFormatOf(utf8(`\uFEFF${SVG}`))).toBe("svg");
    expect(drawingFormatOf(bytes("%PDF-1.7\n%%EOF\n"))).toBe("pdf");
    expect(drawingFormatOf(PNG)).toBe("png");
  });

  it("refuses everything else, whatever it is called", () => {
    expect(drawingFormatOf(new Uint8Array())).toBeUndefined();
    expect(drawingFormatOf(bytes("<html><script>x</script></html>"))).toBeUndefined();
    expect(drawingFormatOf(bytes("PK\x03\x04zip"))).toBeUndefined();
    expect(drawingFormatOf(PNG.subarray(0, 12))).toBeUndefined();
    expect(drawingFormatOf(DWG.subarray(0, 100))).toBeUndefined();
    expect(
      drawingFormatOf(new Uint8Array([...Buffer.from("AC1033"), ...new Uint8Array(200)])),
    ).toBeUndefined();
    expect(drawingFormatOf(bytes("  0\nSECTION\n  0\nENDSEC\n"))).toBeUndefined();
    expect(drawingFormatOf(bytes("  0\nSECTION\nX\nY\n  0\nEOF\n"))).toBeUndefined();
    expect(drawingFormatOf(bytes("  0\nSECTION\n  0\nEOF\n\x00"))).toBeUndefined();
    expect(drawingFormatOf(utf8("<svg></svg><html/>"))).toBeUndefined();
    expect(drawingFormatOf(utf8("<div><svg></svg></div>"))).toBeUndefined();
    expect(
      drawingFormatOf(
        new Uint8Array([0x3c, 0x73, 0x76, 0x67, 0x3e, 0xc0, 0x3c, 0x2f, 0x73, 0x76, 0x67, 0x3e]),
      ),
    ).toBeUndefined();
  });

  it("refuses an SVG that is not inert", () => {
    expect(drawingFormatOf(utf8('<svg onload="x()"></svg>'))).toBeUndefined();
  });
});

describe("svgIsInert", () => {
  const wrap = (inner: string): string => `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;

  it("accepts shapes, styles, fragment links and embedded raster images", () => {
    expect(svgIsInert(SVG)).toBe(true);
    expect(
      svgIsInert(wrap('<style><![CDATA[.a{fill:url(#g)}]]></style><path class="a" d="M0 0L1 1"/>')),
    ).toBe(true);
    expect(svgIsInert(wrap('<image href="data:image/png;base64,iVBORw0KGgo="/>'))).toBe(true);
    expect(svgIsInert(wrap("<use xlink:href='#a'/><text>one = two</text>"))).toBe(true);
  });

  it.each([
    ["a DOCTYPE", '<!DOCTYPE svg [<!ENTITY a "b">]><svg></svg>'],
    ["a script", wrap("<script>alert(1)</script>")],
    ["a prefixed script", wrap("<svg:script>alert(1)</svg:script>")],
    ["a foreign object", wrap("<foreignObject><div/></foreignObject>")],
    ["an iframe", wrap('<iframe src="x"/>')],
    ["an embed", wrap('<embed src="x"/>')],
    ["an animation of href", wrap('<a><set attributeName="href" to="x"/></a>')],
    ["an animate", wrap('<animate attributeName="x" values="1"/>')],
    ["an event handler", wrap('<rect onclick="x()"/>')],
    ["an event handler after a slash", wrap('<rect/onmouseover="x()"/>')],
    ["a javascript link", wrap('<a href="javascript:alert(1)"><rect/></a>')],
    ["an encoded javascript link", wrap('<a href="&#106;avascript:alert(1)"><rect/></a>')],
    ["a vbscript link", wrap('<a href="vbscript:x"/>')],
    ["an external link", wrap('<a href="https://example.invalid/"/>')],
    ["an external image", wrap('<image xlink:href="https://example.invalid/a.png"/>')],
    ["an SVG data URL", wrap('<image href="data:image/svg+xml;base64,PHN2Zz4="/>')],
    ["an HTML data URL", wrap('<image href="data:text/html,x"/>')],
    ["a CSS import", wrap("<style>@import 'x.css';</style>")],
    ["an external CSS url", wrap("<style>.a{fill:url(https://example.invalid/x)}</style>")],
    ["a CSS binding", wrap("<style>.a{-moz-binding:x}</style>")],
    ["a processing instruction", '<?xml-stylesheet href="x.css"?><svg></svg>'],
    ["a second XML declaration", '<?xml version="1.0"?><svg><?xml version="1.0"?></svg>'],
  ])("refuses %s", (_label, text) => {
    expect(svgIsInert(text)).toBe(false);
  });
});

describe("the limits and the words of a version", () => {
  it("names the limits as constants the database repeats", () => {
    expect(DRAWING_MAX_BYTES).toBe(10_485_760);
    expect(DRAWING_DISPLAY_MAX_BYTES).toBe(5_242_880);
    expect(DRAWING_MAX_TOTAL_BYTES).toBe(524_288_000);
  });

  it("knows which formats are shown and which are only downloaded", () => {
    expect(["dwg", "dxf", "svg", "pdf", "png"].every(isDrawingFormat)).toBe(true);
    expect(isDrawingFormat("jpg")).toBe(false);
    expect(isDrawingDisplayFormat("svg")).toBe(true);
    expect(isDrawingDisplayFormat("dwg")).toBe(false);
    expect(isDrawingDisplayFormat("dxf")).toBe(false);
  });

  it("trims and bounds the title and the summary", () => {
    expect(drawingText("  Tlocrt  ", 200)).toBe("Tlocrt");
    expect(drawingText("   ", 200)).toBeUndefined();
    expect(drawingText("a\nb", 200)).toBeUndefined();
    expect(drawingText("ž".repeat(200), 200)).toBe("ž".repeat(200));
    expect(drawingText("ž".repeat(201), 200)).toBeUndefined();
    expect(drawingText(7, 200)).toBeUndefined();
  });

  it("wants the file name to end in the extension of the format the bytes are", () => {
    expect(drawingFileNameFits("tlocrt.DWG", "dwg")).toBe(true);
    expect(drawingFileNameFits("tlocrt.pdf", "dwg")).toBe(false);
    expect(drawingFileNameFits("tlocrt", "dwg")).toBe(false);
    expect(drawingFileNameFits("../tlocrt.dwg", "dwg")).toBe(false);
  });
});
