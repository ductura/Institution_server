// TABLICA-CIJELA: no word of a table is lost in the PDF made from the DOCX. LibreOffice can cut off
// or leave out a row that must not be divided, and the DOCX itself does not show it. So the words are
// counted in the PDF: rows of many heights, in different fonts and with merged areas. CI makes the
// PDF with the pinned converter (verapdf.yml); on a computer with LibreOffice, SOFFICE=soffice.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { convertDocx } from "../../../spikes/pdf-a/index.ts";
import {
  validateVersionedDocument,
  type CanonicalDocumentV4,
  type PageSetup,
} from "../../domain/index.ts";
import { A4_PAGE, buildExportModel, renderDocx, type ExportLabels } from "../../downloads/index.ts";

const COVER = { institution: "", unit: "", workType: "", student: "Demo", mentor: "" };
const LABELS: ExportLabels = {
  listing: "Ispis",
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
  citations: {
    citedAfter: "cit. prema",
    missingSource: "(izvor nije u popisu)",
    missingSourceNote: "Izvor nije u popisu.",
    ibid: "Ibid.",
    workCited: "nav. dj.",
    pages: "str.",
    incomplete: "[nepotpuno]",
  },
  literature: {
    heading: "Literatura",
    ownHeadings: ["Literatura", "Popis literature", "Bibliografija"],
  },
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
const TABLES = 120;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const words = (count: number, word: (i: number) => string, sign = " ") =>
  Array.from({ length: count }, (_, i) => word(i)).join(sign);

/** Tables with a row that is a line taller each time, from a quarter of a page to over two, under a
 * first row of one to twelve lines, a little lower on the page each time. A cell holds at most 1000
 * characters, so only narrow columns, one word wide, fill a page. Each word ends with a letter that
 * no other text of the page has, so words divided between two pages count too. */
function rowsAround(merged: boolean, landscape: boolean) {
  let count = 0;
  const nodes = Array.from({ length: TABLES }, (_, k) => {
    // The first half one after another, each of whose rows fits a page; then the taller ones.
    const short = k < TABLES / 2;
    const tall = 8 + (short ? k % 25 : (k * 7) % 60);
    count += tall;
    const rest = Array<string>(4 + (k % 5)).fill("");
    return [
      ...Array.from({ length: short ? 0 : k % 4 }, (_none, j) => ({
        type: "paragraph",
        id: id(1000 + k * 10 + j),
        children: [{ type: "text", text: "Kratak odlomak.", marks: [] }],
      })),
      {
        type: "table",
        id: id(k + 1),
        header: short || k % 3 !== 0,
        stripes: false,
        landscape,
        rows: [
          ["Red", words(1 + (k % 12), () => "visoko"), ...rest],
          ["tekst", words(tall, (i) => `red${k}w${i}q`, k % 3 === 2 ? "-" : " "), ...rest],
          ["kraj", merged ? "" : "kraj", ...rest],
        ],
        ...(merged ? { merges: [{ row: 1, column: 1, rowSpan: 2, columnSpan: 1 }] } : {}),
      },
    ];
  }).flat();
  const checked = validateVersionedDocument({ schemaVersion: 4, nodes, sources: [] });
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  return { document: checked.doc as CanonicalDocumentV4, count };
}

async function pdfOf(docx: Uint8Array): Promise<Buffer> {
  const soffice = process.env.SOFFICE;
  if (soffice === undefined) return (await convertDocx(Buffer.from(docx), "plain")).pdf;
  const dir = mkdtempSync(join(tmpdir(), "table-rows-"));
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

const TEXT = { font: "Times New Roman", halfPoints: 24, line: 360 };
const PAGES: readonly (readonly [string, PageSetup])[] = [
  ["no rules of a faculty", A4_PAGE],
  ["Times New Roman, 1.5", { ...A4_PAGE, text: TEXT }],
  [
    "Arial 11, whole tables",
    { ...A4_PAGE, text: { ...TEXT, font: "Arial", halfPoints: 22 }, tableWhole: true },
  ],
];

if (process.env.PDF_EXPORT_CI === "1" || process.env.SOFFICE !== undefined) {
  describe("the words of tall rows in the PDF (TABLICA-CIJELA)", () => {
    it.each(
      PAGES.flatMap(([name, page]) =>
        [false, true].flatMap((merged) =>
          [false, true].map((landscape) => ({ name, merged, landscape, page })),
        ),
      ),
    )(
      "are all there: $name, merged areas: $merged, landscape: $landscape",
      async ({ merged, landscape, page }) => {
        const { document, count } = rowsAround(merged, landscape);
        const model = buildExportModel(document, LABELS, { kind: "styled", style: "apa" });
        const pdf = await pdfOf(renderDocx(model, COVER, page));
        const text = spawnSync("pdftotext", ["-enc", "UTF-8", "-raw", "-", "-"], {
          input: pdf,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        });
        expect(text.status, text.stderr).toBe(0);
        expect(text.stdout.split("q").length - 1).toBe(count);
      },
      180_000,
    );
  });
}

it("runs in CI with the pinned converter", () => {
  const workflow = readFileSync(
    new URL("../../../.github/workflows/verapdf.yml", import.meta.url),
    "utf8",
  );
  expect(workflow).toMatch(/PDF_EXPORT_CI: "1"\n\s+run: pnpm test:equality/u);
});
