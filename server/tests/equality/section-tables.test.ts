// ED-POB-123-SRV: every word of a table is in the PDF, whatever page its section gives it. LibreOffice
// cuts the rest of a row that may not break and is taller than the page. CI makes the PDF with the
// pinned converter (verapdf.yml), which takes only the DOCX; locally, SOFFICE=soffice also the ODT. Every value is invented.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { convertDocx } from "../../../spikes/pdf-a/index.ts";
import type { PageSetup } from "../../domain/index.ts";
import { A4_PAGE, renderWorkDocx, renderWorkOdt } from "../../downloads/index.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string) => ({ type: "text", text: value });
const FACULTY: PageSetup = {
  ...A4_PAGE,
  text: { font: "Times New Roman", halfPoints: 24, line: 360 },
  layout: { numberStart: "intro", numberPosition: "right", romanFront: false },
};
const running = (value: string) => ({ default: { left: [text(value)], right: [text(value)] } });
const TALL = "Zaglavlje koje se lomi u više redaka ".repeat(5).trim();
/** Each kind of section, with a table that turns its own page or not. */
const SECTIONS: readonly (readonly [string, object | undefined])[] = [
  ["no section", undefined],
  ["portrait", { orientation: "portrait" }],
  ["landscape", { orientation: "landscape" }],
  ["portrait with a gutter", { orientation: "portrait", gutter: 1134 }],
  ["landscape with a gutter", { orientation: "landscape", gutter: 1134 }],
  ["portrait with a tall header", { headers: running(TALL), footers: running(TALL) }],
  [
    "landscape with a tall header",
    { orientation: "landscape", gutter: 1134, headers: running(TALL), footers: running(TALL) },
  ],
];
/** The words of a cell: from a row of a third of a page to one of more than a page. */
const WORDS = Array.from({ length: 27 }, (_, i) => 20 + i * 5);

/** One work with a section per row height, so one conversion covers them all. */
function work(section: object | undefined, landscape: boolean) {
  const words: string[] = [];
  let id = 0;
  const cell = (count: number) =>
    Array.from({ length: count }, () => {
      const word = `r${String(words.length).padStart(4, "0")}`;
      words.push(word);
      return word;
    }).join(" ");
  const heading = (title: string) => ({
    type: "heading",
    id: uuid(++id),
    level: 1,
    children: [{ ...text(title), marks: [] }],
    ...(section && id > 1 && { section }),
  });
  const nodes = [
    heading("Uvod"),
    ...WORDS.flatMap((count) => [
      heading(`Prilog ${count}`),
      {
        type: "table",
        id: uuid(++id),
        rows: [
          ["Ab", "Cd", "Ef", "Gh"],
          Array.from({ length: 4 }, () => cell(count)),
          Array.from({ length: 4 }, () => cell(1)),
        ],
        header: true,
        stripes: false,
        landscape,
      },
    ]),
  ];
  return { body: JSON.stringify({ schemaVersion: 5, sources: [], nodes }), words };
}

async function pdfOf(docx: Uint8Array, name: string): Promise<Buffer> {
  const soffice = process.env.SOFFICE;
  if (soffice === undefined) return (await convertDocx(Buffer.from(docx), "plain")).pdf;
  const dir = mkdtempSync(join(tmpdir(), "sections-"));
  try {
    writeFileSync(join(dir, name), docx);
    execFileSync(soffice, [
      "--headless",
      `-env:UserInstallation=file://${dir}/profile`,
      ...["--convert-to", "pdf", "--outdir", dir, join(dir, name)],
    ]);
    return readFileSync(join(dir, "a.pdf"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const enabled = process.env.PDF_EXPORT_CI === "1" || process.env.SOFFICE !== undefined;
const FORMATS =
  process.env.SOFFICE === undefined ? (["docx"] as const) : (["docx", "odt"] as const);
const CASES = FORMATS.flatMap((format) =>
  [FACULTY, A4_PAGE].flatMap((page) =>
    SECTIONS.flatMap(([name, section]) =>
      [false, true].map((landscape) => ({
        format,
        name: `${format}, ${page === FACULTY ? "faculty" : "plain"}, ${name}, ${landscape ? "turned" : "upright"} table`,
        page,
        section,
        landscape,
      })),
    ),
  ),
);

if (enabled) {
  describe("the words of a table in the PDF (ED-POB-123-SRV)", () => {
    it.each(CASES)(
      "all print: $name",
      async ({ format, page, section, landscape }) => {
        const { body, words } = work(section, landscape);
        const file = (format === "docx" ? renderWorkDocx : renderWorkOdt)({
          body,
          revision: 7,
          savedAt: "2027-01-01T10:00:00.000Z",
          citations: { kind: "styled", style: "fpzg" },
          labels: merlinHr.exportLabels,
          pageSetup: page,
        });
        if (file.status !== "rendered") throw new Error(file.reason);
        const pdf = spawnSync("pdftotext", ["-enc", "UTF-8", "-raw", "-", "-"], {
          input: await pdfOf(file.bytes, `a.${format}`),
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        });
        expect(pdf.status, pdf.stderr).toBe(0);
        const printed = new Set(pdf.stdout.split(/\s+/u));
        expect(words.filter((word) => !printed.has(word))).toEqual([]);
      },
      180_000,
    );
  });
}

it("covers both pages, every kind of section and both tables", () => {
  expect(CASES).toHaveLength(FORMATS.length * 2 * SECTIONS.length * 2);
});
