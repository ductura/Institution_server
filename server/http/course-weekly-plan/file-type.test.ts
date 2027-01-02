// NF-KOL-TJEDNI-SRV: the type of a file of the weekly plan comes from its name and its bytes
// together; Content-Disposition keeps the exact name. The ZIP packages are built here by hand
// (local headers and a central directory; only the names are read). All values are invented.
import { describe, expect, it } from "vitest";

import { attachmentDisposition, DOCX, materialMediaType, PDF, PPTX } from "./file-type.ts";

/** A minimal ZIP: a local header and a central directory entry for each name, no content. */
function zip(names: readonly string[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const nameBytes = Buffer.from(name, "latin1");
    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);
    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "latin1");
const PPTX_BYTES = zip(["[Content_Types].xml", "ppt/presentation.xml", "ppt/slides/slide1.xml"]);
const DOCX_BYTES = zip(["[Content_Types].xml", "word/document.xml"]);

describe("materialMediaType", () => {
  it("accepts a PDF whose bytes start with %PDF-", () => {
    expect(materialMediaType("predavanje.pdf", PDF_BYTES)).toBe(PDF);
    expect(materialMediaType("PREDAVANJE.PDF", PDF_BYTES)).toBe(PDF);
  });

  it("refuses PDF bytes under a .pptx or .docx name, and other bytes under .pdf", () => {
    expect(materialMediaType("predavanje.pptx", PDF_BYTES)).toBeUndefined();
    expect(materialMediaType("predavanje.docx", PDF_BYTES)).toBeUndefined();
    expect(materialMediaType("predavanje.pdf", Buffer.from("<html></html>"))).toBeUndefined();
    expect(materialMediaType("predavanje.pdf", PPTX_BYTES)).toBeUndefined();
  });

  it("accepts a ZIP package of its own kind", () => {
    expect(materialMediaType("slajdovi.pptx", PPTX_BYTES)).toBe(PPTX);
    expect(materialMediaType("skripta.docx", DOCX_BYTES)).toBe(DOCX);
  });

  it("refuses a package under the name of the other kind", () => {
    expect(materialMediaType("slajdovi.docx", PPTX_BYTES)).toBeUndefined();
    expect(materialMediaType("skripta.pptx", DOCX_BYTES)).toBeUndefined();
  });

  it("tells a package that unpacks past the limits from one of another kind (TEH-151)", () => {
    const swollen = Buffer.from(PPTX_BYTES);
    swollen.writeUInt32LE(600 * 1024 * 1024, swollen.indexOf("PK\x01\x02", 0, "latin1") + 24);
    expect(materialMediaType("slajdovi.pptx", swollen)).toBe("too_large");
  });

  it("refuses a ZIP without [Content_Types].xml or without the part folder", () => {
    expect(materialMediaType("a.pptx", zip(["ppt/presentation.xml"]))).toBeUndefined();
    expect(materialMediaType("a.pptx", zip(["[Content_Types].xml"]))).toBeUndefined();
    expect(
      materialMediaType("a.docx", zip(["[Content_Types].xml", "xl/workbook.xml"])),
    ).toBeUndefined();
  });

  it("refuses a ZIP that does not start with a local header and a cut central directory", () => {
    expect(
      materialMediaType("a.pptx", Buffer.concat([Buffer.from("x"), PPTX_BYTES])),
    ).toBeUndefined();
    expect(materialMediaType("a.pptx", PPTX_BYTES.subarray(0, 60))).toBeUndefined();
  });

  it("refuses an executable, other types, no extension and empty bytes", () => {
    const exe = Buffer.from("MZ\x90\x00\x03", "latin1");
    expect(materialMediaType("program.exe", exe)).toBeUndefined();
    expect(materialMediaType("program.exe", PDF_BYTES)).toBeUndefined();
    expect(materialMediaType("slika.png", PDF_BYTES)).toBeUndefined();
    expect(materialMediaType("pdf", PDF_BYTES)).toBeUndefined();
    expect(materialMediaType("predavanje.pdf.exe", PDF_BYTES)).toBeUndefined();
    expect(materialMediaType("predavanje.pdf", Buffer.alloc(0))).toBeUndefined();
  });
});

describe("attachmentDisposition", () => {
  it("an ASCII name is given once", () => {
    expect(attachmentDisposition("predavanje-1.pdf")).toBe(
      'attachment; filename="predavanje-1.pdf"',
    );
  });

  it("a name with other characters has an ASCII fallback and the exact name (RFC 6266)", () => {
    expect(attachmentDisposition("Predavanje č.pdf")).toBe(
      "attachment; filename=\"Predavanje__.pdf\"; filename*=UTF-8''Predavanje%20%C4%8D.pdf",
    );
  });

  it("quotes, semicolons and line breaks never reach the header unescaped", () => {
    const header = attachmentDisposition('a";x=1\r\nSet-Cookie: b.pdf');
    expect(header).not.toMatch(/[\r\n]/u);
    expect(header.startsWith('attachment; filename="a__x_1__Set-Cookie__b.pdf"')).toBe(true);
    expect(header).toContain("filename*=UTF-8''a%22%3Bx%3D1%0D%0ASet-Cookie%3A%20b.pdf");
  });
});
