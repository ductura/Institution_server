// SRV-PRILOZI-ISTR: the pure rules of research attachments. The file type from
// the name and the check of the bytes, the description (trimmed, bounded,
// closed), the reference and the in-text citation, and the digest of the
// package manifest. Every name, title and file is invented.
import { describe, expect, it } from "vitest";

import {
  bytesMatchMediaType,
  checkResearchAttachmentDescription,
  isResearchAttachmentFileName,
  mediaTypeOfFileName,
  researchAttachmentCitation,
  researchAttachmentManifestSha256,
  type PackagedResearchAttachment,
} from "./index.ts";

const text = (value: string) => new TextEncoder().encode(value);
const DESCRIPTION = {
  title: "Izmišljeni skup podataka",
  authors: ["Horvat, A."],
  year: 2026,
  versionLabel: null,
  description: null,
  license: null,
  includeInSubmission: true,
};

describe("file type", () => {
  it.each([
    ["anketa.csv", "text/csv"],
    ["ANKETA.CSV", "text/csv"],
    ["podaci.tsv", "text/tab-separated-values"],
    ["analiza.py", "text/plain"],
    ["model.R", "text/plain"],
    ["postavke.json", "application/json"],
    ["upitnik.pdf", "application/pdf"],
    ["kod.zip", "application/zip"],
    ["tablica.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["tablica.ods", "application/vnd.oasis.opendocument.spreadsheet"],
    ["upitnik.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ])("derives the type of %s", (name, type) => {
    expect(mediaTypeOfFileName(name)).toBe(type);
  });

  it.each([
    "stranica.html",
    "slika.svg",
    "skripta.js",
    "bez-nastavka",
    ".csv",
    "anketa.",
    "mapa/anketa.csv",
    "mapa\\anketa.csv",
    " anketa.csv",
    "..",
    "a\u0000.csv",
    "x".repeat(252) + ".csv",
  ])("refuses the name %j", (name) => {
    expect(mediaTypeOfFileName(name)).toBeUndefined();
  });

  it("accepts a name of exactly 255 characters", () => {
    expect(isResearchAttachmentFileName("x".repeat(251) + ".csv")).toBe(true);
  });

  it("checks the bytes against the type", () => {
    expect(bytesMatchMediaType(text("a;b\n1;2\n"), "text/csv")).toBe(true);
    expect(bytesMatchMediaType(text('{"a":1}'), "application/json")).toBe(true);
    expect(bytesMatchMediaType(new Uint8Array([0xc0, 0xaf]), "application/json")).toBe(false);
    expect(bytesMatchMediaType(new Uint8Array([0xed, 0xa0, 0x80]), "text/plain")).toBe(false);
    expect(bytesMatchMediaType(new Uint8Array([0xf4, 0x90, 0x80, 0x80]), "text/plain")).toBe(false);
    expect(bytesMatchMediaType(new Uint8Array([0xe2, 0x82]), "text/plain")).toBe(false);
    expect(bytesMatchMediaType(text("čćžšđ € 𝄞"), "text/plain")).toBe(true);
    expect(bytesMatchMediaType(new Uint8Array([0x61, 0x00]), "text/plain")).toBe(false);
    expect(bytesMatchMediaType(new Uint8Array([0xc3, 0x28]), "text/csv")).toBe(false);
    expect(bytesMatchMediaType(text("%PDF-1.7\n"), "application/pdf")).toBe(true);
    expect(bytesMatchMediaType(text("%PDX-1.7\n"), "application/pdf")).toBe(false);
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]);
    expect(bytesMatchMediaType(zip, "application/zip")).toBe(true);
    expect(
      bytesMatchMediaType(zip, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ).toBe(true);
    expect(bytesMatchMediaType(text("a;b"), "application/zip")).toBe(false);
    expect(bytesMatchMediaType(new Uint8Array(), "text/plain")).toBe(false);
  });
});

describe("description", () => {
  it("trims text and turns a blank optional field into null", () => {
    expect(
      checkResearchAttachmentDescription({
        ...DESCRIPTION,
        title: "  Naslov  ",
        authors: [" Horvat, A. "],
        versionLabel: "   ",
        license: " CC BY 4.0 ",
      }),
    ).toEqual({ ...DESCRIPTION, title: "Naslov", license: "CC BY 4.0" });
  });

  it.each([
    ["no title", { title: "  " }],
    ["a title over 300", { title: "t".repeat(301) }],
    ["no author", { authors: [] }],
    ["21 authors", { authors: Array.from({ length: 21 }, () => "A") }],
    ["an author that is not text", { authors: [7] }],
    ["a blank author", { authors: [" "] }],
    ["a control character", { title: "a\nb" }],
    ["a year before 1900", { year: 1899 }],
    ["a year after 2100", { year: 2101 }],
    ["a fractional year", { year: 2026.5 }],
    ["a year as text", { year: "2026" }],
    ["no answer on the package", { includeInSubmission: undefined }],
    ["a description over 2000", { description: "d".repeat(2001) }],
    ["a version over 50", { versionLabel: "v".repeat(51) }],
    ["a licence that is not text", { license: 4 }],
  ])("refuses %s", (_label, change) => {
    expect(checkResearchAttachmentDescription({ ...DESCRIPTION, ...change })).toBeUndefined();
  });

  it("refuses what is not an object", () => {
    expect(checkResearchAttachmentDescription(null)).toBeUndefined();
    expect(checkResearchAttachmentDescription([DESCRIPTION])).toBeUndefined();
  });

  it("takes no year as b. g.", () => {
    expect(checkResearchAttachmentDescription({ ...DESCRIPTION, year: null })?.year).toBeNull();
  });
});

describe("citation", () => {
  const cite = (authors: string[], extra = {}) =>
    researchAttachmentCitation({
      kind: "dataset",
      title: "Izmišljeni skup podataka",
      authors,
      year: 2026,
      versionLabel: null,
      ...extra,
    });

  it("writes one, two and three authors", () => {
    expect(cite(["Horvat, A."])).toEqual({
      reference: "Horvat, A. (2026). Izmišljeni skup podataka [Skup podataka].",
      inText: "(Horvat, 2026)",
    });
    expect(cite(["Horvat, A.", "Babić, D."]).inText).toBe("(Horvat i Babić, 2026)");
    expect(cite(["Horvat, A.", "Babić, D.", "Anić, B."])).toEqual({
      reference:
        "Horvat, A., Babić, D. i Anić, B. (2026). Izmišljeni skup podataka [Skup podataka].",
      inText: "(Horvat i sur., 2026)",
    });
  });

  it("names the version, the kind and a missing year", () => {
    expect(
      cite(["Istraživačka skupina"], { kind: "code", versionLabel: "2.1", year: null }),
    ).toEqual({
      reference: "Istraživačka skupina. (b. g.). Izmišljeni skup podataka (verzija 2.1) [Softver].",
      inText: "(Istraživačka skupina, b. g.)",
    });
    expect(cite(["Horvat, A."], { kind: "questionnaire" }).reference).toContain("[Upitnik]");
  });

  it("writes English for an English work", () => {
    expect(
      researchAttachmentCitation(
        {
          kind: "dataset",
          title: "Invented data",
          authors: ["Horvat, A.", "Babić, D."],
          year: null,
          versionLabel: "1",
        },
        "en",
      ),
    ).toEqual({
      reference: "Horvat, A. & Babić, D. (n.d.). Invented data (Version 1) [Data set].",
      inText: "(Horvat & Babić, n.d.)",
    });
  });
});

describe("package manifest", () => {
  const ITEM: PackagedResearchAttachment = {
    attachmentId: "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01",
    kind: "dataset",
    fileName: "anketa.csv",
    mediaType: "text/csv",
    byteSize: 25,
    sha256: "0".repeat(64),
    version: 1,
    title: "Izmišljeni skup podataka",
    authors: ["Horvat, A."],
    year: 2026,
    versionLabel: null,
    license: null,
  };
  const AT = "2026-12-01T10:00:00.000Z";

  it("is a stable SHA-256 that changes with every field, the order and the time", () => {
    const digest = researchAttachmentManifestSha256(AT, [ITEM]);
    expect(digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(researchAttachmentManifestSha256(AT, [{ ...ITEM }])).toBe(digest);
    expect(researchAttachmentManifestSha256(AT, [{ ...ITEM, version: 2 }])).not.toBe(digest);
    expect(researchAttachmentManifestSha256(AT, [{ ...ITEM, sha256: "1".repeat(64) }])).not.toBe(
      digest,
    );
    expect(researchAttachmentManifestSha256("2026-12-01T10:00:01.000Z", [ITEM])).not.toBe(digest);
    const other = { ...ITEM, attachmentId: "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02" };
    expect(researchAttachmentManifestSha256(AT, [ITEM, other])).not.toBe(
      researchAttachmentManifestSha256(AT, [other, ITEM]),
    );
    expect(researchAttachmentManifestSha256(AT, [])).not.toBe(digest);
  });
});
