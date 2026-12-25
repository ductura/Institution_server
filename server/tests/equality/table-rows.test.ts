// TABLICA-CIJELA: no word of a table is lost in the PDF made from the DOCX. LibreOffice can cut off
// the last lines of a row that is taller than a page and marked as one that must not be divided, and
// the DOCX itself does not show it. So the words are counted in the PDF: rows from a fifth of a page
// to over two pages, most of them near one page, in different fonts and with merged areas. CI makes
// the PDF with the pinned converter (verapdf.yml); on a computer with LibreOffice, SOFFICE=soffice.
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
const TABLES = 60;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const words = (tag: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${tag}w${i}`).join(" ");

/** Tables whose third row is a line or so taller each time, and starts a little lower on its page.
 * A cell holds at most 1000 characters, so only narrow columns, one word wide, fill a page. */
function rowsAround(first: number, merged: boolean, landscape: boolean) {
  const all: string[] = [];
  const nodes = Array.from({ length: TABLES }, (_, k) => {
    const text = words(`k${k}`, first + k);
    all.push(...text.split(" "));
    return [
      ...Array.from({ length: k % 7 }, (_none, j) => ({
        type: "paragraph",
        id: id(1000 + k * 10 + j),
        children: [{ type: "text", text: "Izmišljeni odlomak.", marks: [] }],
      })),
      {
        type: "table",
        id: id(k + 1),
        header: k % 2 === 0,
        stripes: false,
        landscape,
        rows: [
          ["Red", "Opis", "1.", "2.", "3.", "4."],
          ["mali", "mali", "", "", "", ""],
          ["visok", text, "", "", "", ""],
          ["zadnji", merged ? "" : "kraj", "", "", "", ""],
        ],
        ...(merged ? { merges: [{ row: 2, column: 1, rowSpan: 2, columnSpan: 1 }] } : {}),
      },
    ];
  }).flat();
  const checked = validateVersionedDocument({ schemaVersion: 4, nodes, sources: [] });
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  return { document: checked.doc as CanonicalDocumentV4, all };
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
const PAGES: readonly (readonly [string, PageSetup, number])[] = [
  ["no rules of a faculty", A4_PAGE, 25],
  ["Times New Roman, 1.5", { ...A4_PAGE, text: TEXT }, 12],
  [
    "Arial 11, whole tables",
    { ...A4_PAGE, text: { ...TEXT, font: "Arial", halfPoints: 22 }, tableWhole: true },
    12,
  ],
];

if (process.env.PDF_EXPORT_CI === "1" || process.env.SOFFICE !== undefined) {
  describe("the words of tall rows in the PDF (TABLICA-CIJELA)", () => {
    it.each(
      PAGES.flatMap(([name, ...rest]) =>
        [false, true].flatMap((merged) =>
          [false, true].map((landscape) => ({ name, merged, landscape, rest })),
        ),
      ),
    )(
      "are all there: $name, merged areas: $merged, landscape: $landscape",
      async ({ merged, landscape, rest: [page, first] }) => {
        const { document, all } = rowsAround(first, merged, landscape);
        const model = buildExportModel(document, LABELS, { kind: "styled", style: "apa" });
        const pdf = await pdfOf(renderDocx(model, COVER, page));
        const text = spawnSync("pdftotext", ["-enc", "UTF-8", "-raw", "-", "-"], {
          input: pdf,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        });
        expect(text.status, text.stderr).toBe(0);
        const shown = new Set(text.stdout.match(/k\d+w\d+/gu));
        expect(all.filter((word) => !shown.has(word))).toEqual([]);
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
