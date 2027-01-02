// ED-POB-145: aligned equations in the PDF made from the DOCX. LibreOffice reads an align mark of a
// Word equation array as `∧` and prints `¿`, and without its Math module it prints no formula at
// all. CI makes the PDF with the pinned converter (verapdf.yml); locally, SOFFICE=soffice.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { convertDocx } from "../../../spikes/pdf-a/index.ts";
import { validateVersionedDocument, type CanonicalDocumentV4 } from "../../domain/index.ts";
import { A4_PAGE, buildExportModel, renderDocx, type ExportLabels } from "../../downloads/index.ts";

const COVER = { institution: "", unit: "", workType: "", student: "Demo", mentor: "" };
const LABELS: ExportLabels = {
  listing: "Ispis",
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
  music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
  citations: {
    citedAfter: "cit. prema",
    missingSource: "(izvor nije u popisu)",
    missingSourceNote: "Izvor nije u popisu.",
    ibid: "Ibid.",
    workCited: "nav. dj.",
    pages: "str.",
    locators: { chapter: "pogl.", article: "čl.", paragraph: "st.", point: "t." },
    incomplete: "[nepotpuno]",
    sourceKinds: {
      undergraduate: "završni rad",
      graduate: "diplomski rad",
      specialist: "specijalistički rad",
      doctoral: "doktorski rad",
      interview: "razgovor",
    },
  },
  literature: {
    heading: "Literatura",
    ownHeadings: ["Literatura", "Popis literature", "Bibliografija"],
    groups: { books: "Knjige", articles: "Članci", web: "Mrežni izvori", other: "Ostalo" },
  },
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  codeLines: "redci",
  license: "License:",
  boxes: {
    definition: "Definicija",
    theorem: "Teorem",
    lemma: "Lema",
    corollary: "Korolar",
    example: "Primjer",
    remark: "Napomena",
    proof: "Dokaz",
  },
};
const TEX = "\\begin{align*}a&=b\\\\cccc&=d\\tag{7}\\end{align*}";

async function pdfOf(docx: Uint8Array): Promise<Buffer> {
  const soffice = process.env.SOFFICE;
  if (soffice === undefined) return (await convertDocx(Buffer.from(docx), "plain")).pdf;
  const dir = mkdtempSync(join(tmpdir(), "aligned-"));
  try {
    writeFileSync(join(dir, "a.docx"), docx);
    execFileSync(soffice, [
      "--headless",
      `-env:UserInstallation=file://${dir}/profile`,
      ...["--convert-to", "pdf", "--outdir", dir, join(dir, "a.docx")],
    ]);
    return readFileSync(join(dir, "a.pdf"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.env.PDF_EXPORT_CI === "1" || process.env.SOFFICE !== undefined) {
  describe("aligned formulas in the PDF (ED-POB-145)", () => {
    it("prints every side and no sign of an align mark", async () => {
      const checked = validateVersionedDocument({
        schemaVersion: 4,
        nodes: [{ type: "formula", id: "00000000-0000-4000-8000-000000000001", tex: TEX }],
        sources: [],
      });
      if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
      const model = buildExportModel(checked.doc as CanonicalDocumentV4, LABELS, {
        kind: "styled",
        style: "apa",
      });
      const docx = renderDocx(model, COVER, A4_PAGE, undefined, undefined, [], "matrix");
      const text = spawnSync("pdftotext", ["-enc", "UTF-8", "-raw", "-", "-"], {
        input: await pdfOf(docx),
        encoding: "utf8",
      });
      expect(text.status, text.stderr).toBe(0);
      const printed = text.stdout.replace(/\s/gu, "");
      expect(printed).toContain("a=b");
      expect(printed).toContain("cccc=d");
      // LibreOffice prints a backslash before the brackets of a tag, aligned or not.
      expect(printed).toMatch(/\\?\(7\\?\)/u);
      expect(printed).not.toMatch(/[¿∧]/u);
    }, 180_000);
  });
}

it("runs in CI with the pinned converter", () => {
  const workflow = readFileSync(
    new URL("../../../.github/workflows/verapdf.yml", import.meta.url),
    "utf8",
  );
  expect(workflow).toMatch(/PDF_EXPORT_CI: "1"\n\s+run: pnpm test:equality/u);
});
