// ED-POB-129-SRV: the lists of tables, figures, listings and formulas of a work. Each is a
// real field (Word: TOC \c over the SEQ captions; ODT: a caption index over text:sequence),
// printed only when asked for, so every other export keeps its bytes.
import { seqName, sequenceText } from "./docx-fields.ts";
import type { ExportBlock, ExportLabels } from "./model.ts";
import { xmlEscape } from "./xml.ts";

/** The order the lists are printed in, whatever the order they were asked in. */
export const CAPTION_LISTS = ["tables", "figures", "listings", "formulas"] as const;
export type CaptionListKind = (typeof CAPTION_LISTS)[number];

// A group of pictures is one figure: its own caption is the entry.
const KINDS: Record<CaptionListKind, readonly ExportBlock["kind"][]> = {
  tables: ["table"],
  figures: ["image", "imageGroup"],
  listings: ["code"],
  formulas: ["formula"],
};

export type CaptionList = {
  readonly kind: CaptionListKind;
  readonly title: string;
  /** The name of the sequence its captions count in. */
  readonly sequence: string;
  readonly entries: readonly { readonly text: string; readonly anchor: string }[];
};

/** A list without a counted caption (none of its kind, or a work before v5) is left out. */
export function captionLists(
  blocks: readonly ExportBlock[],
  asked: readonly CaptionListKind[],
  titles: ExportLabels["lists"],
): CaptionList[] {
  if (!titles) return [];
  return CAPTION_LISTS.filter((kind) => asked.includes(kind)).flatMap((kind) => {
    let sequence = "";
    const entries = blocks.flatMap((b) => {
      if (!KINDS[kind].includes(b.kind) || !b.seq || b.anchor === undefined) return [];
      sequence = seqName(b.seq.label);
      const text =
        b.kind === "formula" ? `(${sequenceText(b.seq)})` : "caption" in b ? b.caption : "";
      return [{ text, anchor: b.anchor }];
    });
    return entries.length ? [{ kind, title: titles[kind], sequence, entries }] : [];
  });
}

const fold = (text: string) =>
  text
    .trim()
    .replace(/\s*[:.]$/u, "")
    .toLocaleLowerCase("hr");

/** The empty heading the student wrote for a list: the list goes under it, without a title of its own. */
export function ownHeading(
  blocks: readonly ExportBlock[],
  list: Pick<CaptionList, "title">,
): ExportBlock | null {
  const at = blocks.findIndex(
    (b) => b.kind === "heading" && fold(b.runs.map((r) => r.text).join("")) === fold(list.title),
  );
  if (at < 0) return null;
  for (const b of blocks.slice(at + 1)) {
    if (b.kind === "heading") break;
    if (b.kind === "pageBreak" || (b.kind === "paragraph" && b.runs.length === 0)) continue;
    return null;
  }
  return blocks[at]!;
}

const field = (type: "begin" | "separate" | "end") =>
  `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;

/** `width` is the text width in twips, where the page numbers stand. */
export function wordList(list: CaptionList, width: number, titled: boolean): string {
  const title = titled
    ? `<w:p><w:pPr><w:keepNext/><w:spacing w:before="240"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${xmlEscape(list.title)}</w:t></w:r></w:p>`
    : "";
  const begin = `${field("begin")}<w:r><w:instrText xml:space="preserve"> TOC \\h \\z \\c "${list.sequence}" </w:instrText></w:r>${field("separate")}`;
  const last = list.entries.length - 1;
  return (
    title +
    list.entries
      .map(
        ({ text, anchor }, i) =>
          `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${width}"/></w:tabs></w:pPr>${i === 0 ? begin : ""}<w:hyperlink w:anchor="${anchor}"><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:hyperlink><w:r><w:tab/></w:r><w:fldSimple w:instr="PAGEREF ${anchor} \\h" w:dirty="true"/>${i === last ? field("end") : ""}</w:p>`,
      )
      .join("")
  );
}

/** `titled` carries the style of the title paragraph, or true for the default one. */
export function odtList(list: CaptionList, titled: string | boolean): string {
  const tag = list.kind === "tables" ? "table-index" : "illustration-index";
  const style = typeof titled === "string" ? ` text:style-name="${titled}"` : "";
  const title = titled ? `<text:p${style}>${xmlEscape(list.title)}</text:p>` : "";
  // Without it Writer writes its own title when it updates the index.
  const template = titled
    ? `<text:index-title-template>${xmlEscape(list.title)}</text:index-title-template>`
    : "<text:index-title-template/>";
  return (
    `<text:${tag} text:name="${list.sequence}" text:protected="true">` +
    `<text:${tag}-source text:index-scope="document" text:use-caption="true" text:caption-sequence-name="${list.sequence}" text:caption-sequence-format="text">` +
    template +
    `<text:${tag}-entry-template><text:index-entry-text/><text:index-entry-tab-stop style:type="right" style:leader-char="."/><text:index-entry-page-number/></text:${tag}-entry-template>` +
    `</text:${tag}-source>` +
    `<text:index-body>${titled ? `<text:index-title text:name="${list.sequence}_Head">${title}</text:index-title>` : ""}` +
    list.entries.map(({ text }) => `<text:p>${xmlEscape(text)}</text:p>`).join("") +
    `</text:index-body></text:${tag}>`
  );
}

/** The `lists` query value: absent is none; unknown or repeated names are refused. */
export function captionListsOf(query: URLSearchParams): readonly CaptionListKind[] | "invalid" {
  if (query.getAll("lists").length > 1) return "invalid";
  const value = query.get("lists");
  if (value === null) return [];
  const asked = value.split(",");
  const known = CAPTION_LISTS.filter((kind) => asked.includes(kind));
  return known.length === asked.length ? known : "invalid";
}
