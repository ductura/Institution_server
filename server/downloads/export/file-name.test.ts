import { describe, expect, it } from "vitest";

import { attachmentOf, exportFileName, type FileNameFacts } from "./file-name.ts";

const facts: FileNameFacts = {
  author: "Đurđa Šimić-Čapek",
  year: 2027,
  workType: "diplomski-rad",
  title: 'Utjecaj „medija”: studija / Žarišta? <2027> "a*b" | \\ kraj.',
};

describe("ED-NOV-21-SRV: the name of a downloaded work", () => {
  it("joins author, year, kind and title, and drops what a file name may not hold", () => {
    expect(exportFileName(facts, "docx")).toBe(
      "Đurđa-Šimić-Čapek_2027_diplomski-rad_Utjecaj-medija-studija-Žarišta-2027-a-b-kraj.docx",
    );
  });

  it("composes a title written with combining marks and removes control and bidi characters", () => {
    const name = exportFileName({ ...facts, title: "C\u030Citanje\u202E\u0000\r\nkraj" }, "odt");
    expect(name).toBe("Đurđa-Šimić-Čapek_2027_diplomski-rad_Čitanje-kraj.odt");
  });

  it("leaves out a missing author and an empty title", () => {
    expect(exportFileName({ ...facts, author: null, title: "?!" }, "docx")).toBe(
      "2027_diplomski-rad.docx",
    );
  });

  it("cuts a long title between characters, within 200 bytes of UTF-8", () => {
    const name = exportFileName({ ...facts, title: "č riječ ".repeat(100) }, "docx");
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
    expect(name).toMatch(/[\p{L}]\.docx$/u);
    expect(name).not.toContain("\uFFFD");
  });

  it("cuts a long author as well", () => {
    const name = exportFileName({ ...facts, author: "Š".repeat(300) }, "docx");
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
    expect(name.endsWith(".docx")).toBe(true);
  });

  it.each(["docx", "odt"])("keeps all parts distinct for long authors in %s", (extension) => {
    for (const author of ["A".repeat(100) + " " + "B".repeat(100), "Š".repeat(150)]) {
      const first = exportFileName({ ...facts, author, title: "Čitanje" }, extension);
      const second = exportFileName({ ...facts, author, title: "Život" }, extension);
      expect(first).not.toBe(second);
      for (const [name, title] of [
        [first, "Čitanje"],
        [second, "Život"],
      ] as const) {
        expect(name.startsWith(author[0]!)).toBe(true);
        expect(name.endsWith(`_2027_diplomski-rad_${title}.${extension}`)).toBe(true);
        expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
        expect(name).toBe(Buffer.from(name).toString("utf8"));
      }
    }
  });

  it("gives DOCX and ODT the same stem when one or both free-text parts need cutting", () => {
    for (const author of [null, facts.author, "Ć".repeat(255)]) {
      const long = { ...facts, author, title: "𐐀".repeat(240) };
      const docx = exportFileName(long, "docx");
      const odt = exportFileName(long, "odt");
      expect(docx.slice(0, -5)).toBe(odt.slice(0, -4));
      expect(docx).toMatch(/_?2027_diplomski-rad_𐐀+\.docx$/u);
      expect(Buffer.byteLength(docx)).toBeLessThanOrEqual(200);
      if (author) expect(docx.startsWith(author[0]!)).toBe(true);
    }
  });

  it("sends the diacritics in filename* beside an ASCII filename", () => {
    const value = attachmentOf(exportFileName({ ...facts, title: "Đaci (izbor)" }, "docx"));
    expect(value).toBe(
      'attachment; filename="Durda-Simic-Capek_2027_diplomski-rad_Daci-izbor.docx"; ' +
        "filename*=UTF-8''%C4%90ur%C4%91a-%C5%A0imi%C4%87-%C4%8Capek_2027_diplomski-rad_%C4%90aci-izbor.docx",
    );
    expect(value).toMatch(/^[\x20-\x7e]+$/u);
  });

  it("sends a plain ASCII name once", () => {
    expect(attachmentOf("Ana_2027_esej_Rad.odt")).toBe(
      'attachment; filename="Ana_2027_esej_Rad.odt"',
    );
  });
});
