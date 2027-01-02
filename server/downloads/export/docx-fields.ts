// Word fields of a v5 work (ED-FAK-01): caption numbers are SEQ fields and cross
// references are REF fields to a bookmark, so Word can renumber them after an
// edit. The cached result of every field is the number the model derived.
import type { FieldKind } from "../../domain/index.ts";
import { FIELD_PROPERTIES } from "./model.ts";
import { xmlEscape } from "./xml.ts";

/** The number of a caption or a box label, counted per label. */
export type Sequence = {
  readonly label: string;
  readonly number: number;
  /** The bookmark of the number alone, when a cross reference shows only that. */
  readonly anchor?: string;
  /** The letter of the appendix the number is counted in, printed before the field. */
  readonly letter?: string;
  /** The field is set to `number` here instead of counting on. */
  readonly restart?: true;
  /** The SEQ identifier, where it is not the label: boxes of several kinds share a counter. */
  readonly name?: string;
  /** Text right after the number that belongs to the name a reference shows. */
  readonly title?: string;
};

export const seqId = ({ label, name }: Sequence): string => name ?? seqName(label);

/** "3", or "A3" in an appendix. */
export const sequenceText = ({ letter, number }: Sequence): string => `${letter ?? ""}${number}`;

const textRun = (text: string, bold = false): string =>
  text === ""
    ? ""
    : `<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;

/** A SEQ identifier is one word: letters, digits and underscores. */
export const seqName = (label: string): string => label.replace(/[^\p{L}\p{N}]+/gu, "_");

export function seqField(sequence: Sequence, bold = false): string {
  const { number, anchor, letter, restart } = sequence;
  const reset = restart ? ` \\r ${number}` : "";
  return bookmark(
    anchor,
    (letter ? textRun(letter, bold) : "") +
      `<w:fldSimple w:instr="SEQ ${seqId(sequence)} \\* ARABIC${reset}">${textRun(String(number), bold)}</w:fldSimple>`,
  );
}

/** `anchor` is "_Ref<n>" (hidden in Word). Ids start high so they never meet those of the contents. */
export function bookmark(anchor: string | undefined, inner: string): string {
  if (anchor === undefined) return inner;
  const id = anchor.startsWith("_Chapter")
    ? 300000 + Number(anchor.slice("_Chapter".length))
    : 100000 + Number(anchor.slice("_Ref".length));
  return `<w:bookmarkStart w:id="${id}" w:name="${anchor}"/>${inner}<w:bookmarkEnd w:id="${id}"/>`;
}

/**
 * The number the export adds before a heading, under a hidden bookmark, so that an import of the
 * file takes it for what it is and does not type it into the title a second time.
 */
export function headingNumber(n: number, inner: string): string {
  const id = 200000 + n;
  return `<w:bookmarkStart w:id="${id}" w:name="_DucturaNum${n}"/>${inner}<w:bookmarkEnd w:id="${id}"/>`;
}

/** "Label n" (bookmarked, with its SEQ field) followed by the rest of `text`. */
export function numberedText(
  text: string,
  seq: Sequence,
  anchor: string | undefined,
  bold = false,
): string {
  const head = `${seq.label} ${sequenceText(seq)}`;
  const title = seq.title ?? "";
  const named = textRun(`${seq.label} `, bold) + seqField(seq, bold) + textRun(title, bold);
  return bookmark(anchor, named) + textRun(text.slice(head.length + title.length), bold);
}

/** The label of a box without a number: a reference shows it without its full stop. */
export function namedText(label: string, anchor: string | undefined): string {
  const name = anchor === undefined ? label : label.replace(/\.$/u, "");
  return bookmark(anchor, textRun(name, true)) + textRun(label.slice(name.length), true);
}

export function refField(anchor: string, run: string): string {
  return `<w:fldSimple w:instr="REF ${anchor} \\h">${run}</w:fldSimple>`;
}

/** The number of a footnote, by the bookmark over its reference in the text. */
export function noteField(anchor: string, run: string): string {
  return `<w:fldSimple w:instr="NOTEREF ${anchor} \\h">${run}</w:fldSimple>`;
}

/** The page of a target. Only a layout knows it, so the field asks to be renewed on opening. */
export function pageField(anchor: string, run: string): string {
  return `<w:fldSimple w:instr="PAGEREF ${anchor} \\h" w:dirty="true">${run}</w:fldSimple>`;
}

/**
 * A reference to a target that got no bookmark (a heading printed without a
 * number) stays plain text: a REF field there would turn into Word's error text
 * on the next field update.
 */
export function withoutDanglingRefs(parts: readonly string[]): (xml: string) => string {
  const anchored = new Set(
    parts.flatMap((xml) => [...xml.matchAll(/w:name="(_Ref\d+)"/g)].map((m) => m[1]!)),
  );
  return (xml) =>
    xml.replace(
      /<w:fldSimple w:instr="REF (_Ref\d+) \\h">(.*?)<\/w:fldSimple>/g,
      (field: string, anchor: string, run: string) => (anchored.has(anchor) ? field : run),
    );
}

/**
 * ED-POB-53-SRV: one chapter counts on from the whole work. The first field of each sequence in the
 * file starts at its own number, or Word would count it from 1.
 */
export function continuedSequences(xml: string): string {
  const seen = new Set<string>();
  return xml.replace(
    /<w:fldSimple w:instr="SEQ (\S+) \\\* ARABIC( \\r \d+)?">(.*?)<\/w:fldSimple>/g,
    (field: string, id: string, reset: string | undefined, run: string) => {
      if (seen.has(id)) return field;
      seen.add(id);
      const number = /<w:t[^>]*>(\d+)<\/w:t>/.exec(run)?.[1];
      if (reset !== undefined || number === undefined) return field;
      return field.replace('ARABIC">', `ARABIC \\r ${number}">`);
    },
  );
}

/** A reference with its page: where it points, what is written, and what stands without the place. */
export type PageFallback = readonly [anchor: string, paged: string, plain: string];

/**
 * ED-POB-53-SRV: a chapter alone has references to places outside the file, where Word prints an
 * error. Those keep the text they showed in the whole work; one with a page names its target instead.
 */
export function outsideChapter(
  parts: readonly string[],
  pages: readonly PageFallback[],
): (xml: string) => string {
  const anchored = new Set(
    parts.flatMap((xml) => [...xml.matchAll(/w:name="(_(?:Ref|Chapter)\d+)"/g)].map((m) => m[1]!)),
  );
  return (xml) =>
    pages
      .reduce(
        (all, [anchor, paged, plain]) =>
          anchored.has(anchor) ? all : all.split(paged).join(plain),
        xml,
      )
      .replace(
        /<w:fldSimple w:instr=" ?(?:NOTE)?REF (_(?:Ref|Chapter)\d+) \\h ?">(.*?)<\/w:fldSimple>/g,
        (field: string, anchor: string, run: string) => (anchored.has(anchor) ? field : run),
      );
}

const style = (id: string, name: string, props: string, type = "paragraph"): string =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${props}</w:style>`;

/** The named styles only a v5 work gets; older exports keep their bytes. */
export function v5Styles(hasNotes: boolean): string {
  const based = '<w:basedOn w:val="Normal"/>';
  return (
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    style(
      "Quote",
      "Quote",
      `${based}<w:qFormat/><w:pPr><w:ind w:left="709" w:right="709"/></w:pPr>`,
    ) +
    style(
      "Code",
      "Code",
      `${based}<w:pPr><w:shd w:val="clear" w:color="auto" w:fill="f2f2f2"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr>`,
    ) +
    (hasNotes
      ? style(
          "FootnoteReference",
          "footnote reference",
          '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>',
          "character",
        )
      : "")
  );
}

/** The instruction of the Word field that prints what a field of the work prints (v5 §2.32). */
export function fieldInstruction(field: FieldKind, anchor: string | undefined): string {
  switch (field) {
    case "pageCount":
      return "NUMPAGES";
    case "wordCount":
      return "NUMWORDS";
    // The date the file was created, which is the date the printed version was saved; DATE and
    // SAVEDATE would print the day the reader opens or saves the file.
    case "date":
      return 'CREATEDATE \\@ "d. M. yyyy."';
    case "title":
    case "mentor":
      return `DOCPROPERTY "${FIELD_PROPERTIES[field]}"`;
    // The name of the chapter without its number; a bookmark marks it.
    case "chapter":
      return `REF ${anchor} \\h`;
  }
}
