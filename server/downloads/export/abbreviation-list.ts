// ED-POB-51-SRV: the list of abbreviations of a work, as a table of the DOCX. The pairs are the
// abbreviations the student keeps with the work (work.plan, ED-POB-50).
import { xmlEscape } from "./xml.ts";

export type Abbreviation = { readonly term: string; readonly definition: string };

export type AbbreviationList = {
  readonly title: string;
  readonly entries: readonly Abbreviation[];
};

/** No pair or no title is no list. */
export function abbreviationList(
  pairs: readonly Abbreviation[],
  title: string | undefined,
): AbbreviationList | undefined {
  if (!title || pairs.length === 0) return undefined;
  const entries = [...pairs].sort((a, b) => a.term.localeCompare(b.term, "hr"));
  return { title, entries };
}

const cell = (text: string, width: number) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p></w:tc>`;

/** `width` is the text width in twips. */
export function abbreviationTable(list: AbbreviationList, width: number): string {
  const first = Math.floor(width / 4);
  const columns = [first, width - first] as const;
  const sides = ["top", "left", "bottom", "right", "insideH", "insideV"];
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:tblBorders>${sides.map((side) => `<w:${side} w:val="nil"/>`).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid>${columns.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>` +
    list.entries
      .map((e) => `<w:tr>${cell(e.term, columns[0])}${cell(e.definition, columns[1])}</w:tr>`)
      .join("") +
    "</w:tbl>"
  );
}

/** The page of the list where the student has no heading of their own for it. */
export function abbreviationPage(list: AbbreviationList, width: number): string {
  return (
    `<w:p><w:pPr><w:keepNext/><w:pageBreakBefore/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${xmlEscape(list.title)}</w:t></w:r></w:p>` +
    abbreviationTable(list, width)
  );
}
