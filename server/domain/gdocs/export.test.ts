import { describe, expect, it } from "vitest";

import {
  GDOCS_DOCX_MIME,
  GDOCS_ENABLED,
  gdocsDocumentUrl,
  gdocsExportName,
  gdocsUploadBody,
  gdocsUploadOutcome,
  GOOGLE_DOCS_MIME,
  MAX_GDOCS_UPLOAD_BYTES,
} from "./index.ts";

const BOUNDARY = "ductura-izmisljena-granica-0001";
const FILE_ID = "izmisljeniDokument0001";
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("GDOCS_ENABLED", () => {
  it("is off until the owner turns it on", () => {
    expect(GDOCS_ENABLED).toBe(false);
  });
});

describe("gdocsExportName", () => {
  it("adds the revision", () => {
    expect(gdocsExportName("Ductura", 3)).toBe("Ductura (v3)");
  });

  it("drops control and bidi characters and falls back to Ductura", () => {
    expect(gdocsExportName("A\u0000b‮c", 1)).toBe("A b c (v1)");
    expect(gdocsExportName("  \u0007 ", 0)).toBe("Ductura");
  });

  it("keeps at most 200 code points", () => {
    expect([...gdocsExportName("ž".repeat(500), 12)].length).toBe(200);
  });
});

describe("gdocsUploadBody", () => {
  const docx = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]);

  it("is metadata asking for a Google document, then the DOCX bytes", () => {
    const { contentType, body } = gdocsUploadBody({
      name: "Ductura (v2)",
      docx,
      boundary: BOUNDARY,
    });
    expect(contentType).toBe(`multipart/related; boundary=${BOUNDARY}`);
    const head =
      `--${BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `{"name":"Ductura (v2)","mimeType":"${GOOGLE_DOCS_MIME}"}\r\n` +
      `--${BOUNDARY}\r\nContent-Type: ${GDOCS_DOCX_MIME}\r\n\r\n`;
    const headBytes = new TextEncoder().encode(head);
    expect(text(body.slice(0, headBytes.byteLength))).toBe(head);
    expect([...body.slice(headBytes.byteLength, headBytes.byteLength + docx.byteLength)]).toEqual([
      ...docx,
    ]);
    expect(text(body.slice(headBytes.byteLength + docx.byteLength))).toBe(
      `\r\n--${BOUNDARY}--\r\n`,
    );
  });

  it("cannot be steered by the name: it stays one JSON string", () => {
    const { body } = gdocsUploadBody({
      name: `x"\r\n--${BOUNDARY}\r\n`,
      docx,
      boundary: BOUNDARY,
    });
    const metadata = text(body).split("\r\n")[3] ?? "";
    expect(JSON.parse(metadata)).toEqual({ name: `x"  --${BOUNDARY}`, mimeType: GOOGLE_DOCS_MIME });
  });

  it("refuses an unsafe boundary, an empty or too large DOCX and a boundary inside the bytes", () => {
    expect(() => gdocsUploadBody({ name: "a", docx, boundary: "kratko" })).toThrow();
    expect(() => gdocsUploadBody({ name: "a", docx, boundary: `${BOUNDARY}\r\n` })).toThrow();
    expect(() =>
      gdocsUploadBody({ name: "a", docx: new Uint8Array(), boundary: BOUNDARY }),
    ).toThrow();
    expect(() =>
      gdocsUploadBody({
        name: "a",
        docx: new Uint8Array(MAX_GDOCS_UPLOAD_BYTES + 1),
        boundary: BOUNDARY,
      }),
    ).toThrow();
    const inside = new TextEncoder().encode(`PK..--${BOUNDARY}..`);
    expect(() => gdocsUploadBody({ name: "a", docx: inside, boundary: BOUNDARY })).toThrow(
      "boundary in body",
    );
  });

  it("takes a DOCX of exactly the limit", () => {
    const big = new Uint8Array(MAX_GDOCS_UPLOAD_BYTES).fill(0x41);
    expect(
      gdocsUploadBody({ name: "a", docx: big, boundary: BOUNDARY }).body.byteLength,
    ).toBeGreaterThan(MAX_GDOCS_UPLOAD_BYTES);
  });
});

describe("gdocsUploadOutcome", () => {
  it("a converted Google document is the new file, its page built from the id", () => {
    expect(gdocsUploadOutcome(200, { id: FILE_ID, mimeType: GOOGLE_DOCS_MIME })).toEqual({
      ok: true,
      fileId: FILE_ID,
      documentUrl: `https://docs.google.com/document/d/${FILE_ID}/edit`,
    });
  });

  it("401 is a token Drive no longer takes", () => {
    expect(gdocsUploadOutcome(401, null)).toEqual({ ok: false, reason: "not_connected" });
  });

  it.each([
    ["403 quota", 403, { id: FILE_ID, mimeType: GOOGLE_DOCS_MIME }],
    ["500", 500, null],
    ["not converted", 200, { id: FILE_ID, mimeType: GDOCS_DOCX_MIME }],
    ["id with a slash", 200, { id: "abcdefghij/../x", mimeType: GOOGLE_DOCS_MIME }],
    ["short id", 200, { id: "abc", mimeType: GOOGLE_DOCS_MIME }],
    ["no body", 200, null],
    ["an array", 200, [FILE_ID]],
  ])("%s is unavailable", (_name, status, json) => {
    expect(gdocsUploadOutcome(status, json)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("gdocsDocumentUrl", () => {
  it("refuses anything but a file id", () => {
    expect(() => gdocsDocumentUrl("https://evil.example/x")).toThrow();
    expect(gdocsDocumentUrl(FILE_ID)).toBe(`https://docs.google.com/document/d/${FILE_ID}/edit`);
  });
});
