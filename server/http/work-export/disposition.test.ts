import { describe, expect, it, vi } from "vitest";

import { merlinHr } from "../../../locales/index.ts";

import { dispositionOf } from "./disposition.ts";

const asked = {
  token: "t",
  documentId: "d",
  fields: { title: "Naslov rada", mentor: null },
  words: merlinHr.fileWorkTypes,
  requestId: "r",
  route: "work.export.get",
};

describe("ED-NOV-21-SRV: the disposition of an export", () => {
  it("names the student's own work by the rule", async () => {
    const name = async () => ({
      author: "Ana Primjer",
      year: 2027,
      workType: "bachelor_thesis" as const,
    });
    expect(await dispositionOf(name, asked, "docx")).toBe(
      'attachment; filename="Ana-Primjer_2027_zavrsni-rad_Naslov-rada.docx"; ' +
        "filename*=UTF-8''Ana-Primjer_2027_zavr%C5%A1ni-rad_Naslov-rada.docx",
    );
  });

  it("keeps the plain name without a reader, for another reader and on a failure", async () => {
    const plain = 'attachment; filename="rad.odt"';
    expect(await dispositionOf(undefined, asked, "odt")).toBe(plain);
    expect(await dispositionOf(async () => null, asked, "odt")).toBe(plain);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = () => Promise.reject(new Error("down"));
    expect(await dispositionOf(failing, asked, "odt")).toBe(plain);
    error.mockRestore();
  });
});
