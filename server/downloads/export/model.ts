// Pure projection of a document v4 or v5 into the blocks an export prints
// (docs/contracts/document-schema-v4.md §8: numbers are derived, never stored).
import { boxCounter } from "./box-numbers.ts";
import type { PlacedComments } from "./comments.ts";
import type { Sequence } from "./docx-fields.ts";
import {
  appendixNumberer,
  captionCounter,
  topChapterLevel,
  unnumberedChapters,
  type CaptionNumber,
} from "./appendix.ts";
import { indexLines, type IndexEntry, type IndexWords } from "./index-terms.ts";
import { refersTo, type ReferenceWords } from "./reference-forms.ts";
import { referencesOf, type References } from "./references-v5.ts";
import {
  continuesImageGroup,
  hasCitations,
  LIST_LEVELS,
  listedUncited,
  LEVEL_LIST_STYLES,
  MAX_LIST_START,
  printedReferences,
  citationPackageOf,
  DEFAULT_TIME_ZONE,
  textBlocksOf,
  wallDate,
  type FieldKind,
  type CanonicalDocumentV5,
} from "../../domain/index.ts";
import type {
  BoxKind,
  BulletListStyle,
  CitationWords,
  ExportCitations,
  RichDocument,
  CodeBlockNodeV5,
  CodeLanguage,
  CodeRole,
  ParagraphNodeV5,
  HeadingLevel,
  LiteratureGroup,
  PrintedReferences,
  ImageCrop,
  FootnoteNodeV4,
  FormulaMacro,
  InlineNodeV5,
  ListLevelV5,
  MarkV5,
  MusicNotation,
  OrderedListStyle,
  ParagraphStyle,
  BlockLayout,
  DocumentSection,
  DocumentColor,
  UnderlineStyleMark,
  PageSetup,
  PrintedCitation,
  TableCellAlign,
  TableCellFill,
  TableMerge,
} from "../../domain/index.ts";

/** Words printed by the export; the caller takes them from the message catalogue. */
export type ExportLabels = {
  readonly listing: string;
  /** Printed for the `role` of a code block, and before the lines of its `origin`. */
  readonly codeRoles: Readonly<Record<CodeRole, string>>;
  readonly codeLines: string;
  /** ED-POB-129-SRV: the titles of the lists of captions. */
  readonly lists?: Readonly<
    Record<"tables" | "figures" | "listings" | "formulas" | "appendices", string>
  >;
  /** ED-POB-51-SRV: the title of the list of abbreviations. */
  readonly abbreviations?: string;
  /** "Prilog", before the letter of an appendix. */
  readonly appendix?: string;
  /** ED-POB-40-SRV: the words of the forms of a cross reference. */
  readonly references?: ReferenceWords;
  /** The title and words of the index of terms. */
  readonly index?: IndexWords;
  readonly boxes: Readonly<Record<BoxKind, string>>;
  readonly table: string;
  readonly image: string;
  /** Printed before the source line under a table or an image. */
  readonly source: string;
  /** Printed in place of an image whose attachment is missing or does not match its hash. */
  readonly imageUnavailable: string;
  /** Printed before the licence of an image, after its source. */
  readonly license: string;
  /** What stands above the source of a music block (v5 §2.28), by its notation. */
  readonly music: Readonly<Record<MusicNotation, string>>;
  /** DAN-1678: the words around a citation, and the title of the list of literature. */
  readonly citations: CitationWords;
  readonly literature: {
    readonly heading: string;
    /** The titles a student may already have given the list; the case and the spaces do not matter. */
    readonly ownHeadings: readonly string[];
    /** The titles of the groups of a list split by the type of the source (v5 §2.38). */
    readonly groups: Readonly<Record<LiteratureGroup, string>>;
  };
};

export type ExportRun = {
  /** The entry of the index this text is marked with (v5 §3.4). */
  readonly index?: IndexEntry;
  readonly text: string;
  readonly bold: boolean;
  readonly italic: boolean;
  /** Also true with `underlineStyle`, for a writer that knows one line only. */
  readonly underline?: boolean;
  readonly underlineStyle?: Pick<UnderlineStyleMark, "style" | "color">;
  readonly color?: DocumentColor;
  readonly smallCaps?: boolean;
  /** In twips (v5 §3). */
  readonly letterSpacing?: number;
  readonly strike?: boolean;
  readonly superscript: boolean;
  readonly subscript: boolean;
  readonly highlight?: string;
  readonly language?: string;
  readonly href?: string;
  /**
   * A footnote reference (v4 §3.3): the run has no text of its own. `number` is
   * derived by order of appearance in the work (§8); `runs` is the note, from
   * `content` when the footnote has it, otherwise its plain `text`.
   */
  readonly footnote?: {
    readonly number: number;
    readonly runs: readonly ExportRun[];
    /** The bookmark over the reference in the text, when a cross reference points to the note. */
    readonly anchor?: string;
  };
  /**
   * An inline formula: `text` is its LaTeX (what a writer without equations prints), and
   * `formula` the same LaTeX for a writer that prints a real equation (DOCX, OMML).
   */
  readonly formula?: string;
  /** v5: the bookmark of the target of a cross reference; `text` is its printed number. */
  readonly ref?: string;
  /** Of `ref` only: print this word and the page of the target in place of `text`. */
  readonly page?: string;
  /** Of `ref` only: the number of the footnote it points to. */
  readonly noteRef?: number;
  /** v5 §2.23: a line break the student put in; `text` is "\n" and nothing else. */
  readonly lineBreak?: true;
  /** ED-POB-58: where these comments of the file begin or end; the run has no text. */
  readonly comments?: { readonly at: "start" | "end"; readonly ids: readonly number[] };
  /**
   * v5 §2.32: a number only the finished file knows; `text` is what is printed until the
   * program that opens it counts again. Every other field is plain text.
   */
  readonly field?: FieldKind;
  /** Of a chapter field: the bookmark around the name of that chapter. */
  readonly fieldAnchor?: string;
};

/** What the fields of a work (v5 §2.32) print, as far as the writer knows it. */
export type PrintedFacts = {
  /** When the printed version was saved; a date field is empty without it. */
  readonly savedAt?: string;
  /** Known only to a writer that has already laid the pages out. */
  readonly pageCount?: number;
  /** Of the work (WorkFields); a value that is not known prints nothing. */
  readonly title?: string;
  readonly mentor?: string | null;
  /** ED-POB-53-SRV: the id of the heading whose chapter alone is to be printed. */
  readonly chapter?: string;
};

function printedDate(savedAt: string | undefined): string {
  const date = savedAt === undefined ? null : wallDate(Date.parse(savedAt), DEFAULT_TIME_ZONE);
  return date === null ? "" : `${date.day}. ${date.month}. ${date.year}.`;
}

/** The name of a work property a field of the file reads (DOCX, DOCPROPERTY). */
export const FIELD_PROPERTIES = { title: "Naslov rada", mentor: "Mentor" } as const;

function fieldRun(field: FieldKind, notes: Notes): ExportRun {
  if (field === "pageCount" || field === "wordCount") {
    const count = field === "wordCount" ? notes.fields.wordCount() : notes.fields.pageCount;
    return { ...runOf(count === undefined ? "" : String(count), []), field };
  }
  const value = notes.fields[field];
  // A value that is not known prints nothing, and a file has no field for it.
  if (value === "") return runOf("", []);
  notes.used.add(field);
  if (field !== "chapter") return { ...runOf(value, []), field };
  const anchor = notes.chapterAnchor();
  return anchor ? { ...runOf(value, []), field, fieldAnchor: anchor } : runOf(value, []);
}

/** The runs as text on one line, a line break as a space: a title, a heading to compare. */
export const lineOf = (runs: readonly ExportRun[]): string =>
  runs.map((run) => (run.lineBreak ? " " : run.text)).join("");

/** v5: the bookmark a cross reference points to, and the counted number of a caption. */
type Anchored = {
  readonly anchor?: string;
  readonly seq?: Sequence;
  /** Of a heading: the bookmark of the letter of an appendix, and that of the whole heading. */
  readonly numberAnchor?: string;
  readonly headingAnchor?: string;
  /** Of a level 1 heading: the bookmark of its name, that a chapter field reads. */
  readonly chapterAnchor?: string;
};

/** v5 §2.18: the `layout` of a text block, as the document has it. */
type Formatted = { readonly format?: BlockLayout };

export type Layout = Pick<ParagraphNodeV5, "align" | "indent" | "definition"> &
  Formatted & {
    /** v5 §2.24: the named style of the paragraph; what the paragraph says itself wins over it. */
    readonly style?: ExportStyle;
  };

/** v5 §2.24: a named paragraph style of the student. */
export type ExportStyle = {
  /** The name inside the file, by the place in the list; what a reader sees is `name`. */
  readonly key: string;
  readonly name: string;
  readonly layout: Pick<Layout, "align" | "indent" | "format">;
  /** A run without text: the formatting every run of the paragraph starts from. */
  readonly run: ExportRun;
};

/**
 * IZVOZ-PORAVNANJE-SRV: the blocks where the faculty wants justified text. Only a paragraph with
 * no alignment of its own takes it: what the student set stays, and headings, lists, quotes,
 * captions and tables keep their look.
 */
export const justifiedBlocks = (
  blocks: readonly ExportBlock[],
  justified: true | undefined,
): readonly ExportBlock[] =>
  justified === undefined
    ? blocks
    : blocks.map((b) =>
        b.kind === "paragraph" && b.align === undefined ? { ...b, align: "justify" } : b,
      );

export type ExportBlock = BlockShape &
  Anchored & {
    /** ED-POB-58: the comments of the file on the whole block. */
    readonly comments?: readonly number[];
  };

type BlockShape =
  | ({
      readonly kind: "heading";
      readonly level: HeadingLevel;
      /** Empty for the title of the list of literature, which has no number in any numbering. */
      readonly number: string;
      readonly unnumbered?: true;
      /** The number of an appendix or of a heading in one; no numbering replaces it. */
      readonly appendix?: true;
      /** v5 §2.22: the section of the work that begins here. */
      readonly section?: DocumentSection;
      readonly runs: readonly ExportRun[];
    } & Formatted)
  | ({
      readonly kind: "paragraph" | "quote";
      readonly runs: readonly ExportRun[];
      /** A line of the printed index, and where in it (v5 §3.4). */
      readonly indexLine?: "first" | "middle" | "last" | "only";
    } & Layout)
  | ({
      readonly kind: "bullet";
      /** Depth of the item (v4 §2.3), 0 when the document leaves it out. */
      readonly level: ListLevelV5;
      readonly style: BulletListStyle;
      /** "•", "◦" or "▪" by level, as Word's default bullet list, unless the item has its own. */
      readonly marker: string;
      /** v5 §2.19, §2.20: `marker` is the student's own character or a check box, not that of `style`. */
      readonly ownMarker?: "character" | "checkbox";
      readonly runs: readonly ExportRun[];
    } & Formatted)
  | ({
      readonly kind: "ordered";
      readonly level: ListLevelV5;
      readonly style: OrderedListStyle;
      /** Position among the items of its level since the last shallower item of the run (from 1 or `start`). */
      readonly number: number;
      /** Of "decimalMultilevel" only: the numbers of the items above it, one for each level. */
      readonly parents?: readonly number[];
      /** The item begins a list of its own (v5 §2.17). */
      readonly starts?: true;
      /** "1.", "a)" or "i." by level, as on the sheet of the editor, unless the item has its own. */
      readonly marker: string;
      readonly runs: readonly ExportRun[];
    } & Formatted)
  | {
      readonly kind: "code";
      readonly lines: readonly string[];
      readonly language?: CodeLanguage;
      readonly caption: string;
      /** Numbers of the highlighted lines, from 1 (v5 §2.31). */
      readonly highlighted?: ReadonlySet<number>;
    }
  | {
      /** A music block: its source as text under a line that says so; not numbered. */
      readonly kind: "music";
      readonly label: string;
      readonly lines: readonly string[];
    }
  | {
      readonly kind: "box";
      readonly label: string;
      readonly paragraphs: readonly (readonly ExportRun[])[];
      readonly layouts?: readonly Layout[];
    }
  | {
      readonly kind: "formula";
      readonly tex: string;
      readonly number: number;
      /** The letter of the appendix the formula is counted in. */
      readonly letter?: string;
    }
  | {
      readonly kind: "table";
      readonly caption: string;
      readonly rows: readonly (readonly string[])[];
      readonly header: boolean;
      readonly stripes: boolean;
      readonly landscape: boolean;
      readonly headerFill?: string;
      readonly cellFills: readonly TableCellFill[];
      readonly merges: readonly TableMerge[];
      /** v5: the widths of the columns against each other; equal columns when absent. */
      readonly columnWidths?: readonly number[];
      readonly widthPercent?: number;
      readonly align?: "center" | "right";
      readonly rowHeights?: readonly number[];
      readonly columnAligns?: readonly ("left" | "center" | "right")[];
      /** Columns on the decimal separator; where there is no tab, their body cells stand right. */
      readonly decimalColumns?: readonly number[];
      /** v5 §2.14, §2.15: read through table-align.ts. */
      readonly verticalAlign?: "center" | "bottom";
      readonly cellAligns?: readonly TableCellAlign[];
      /** v5 §2.25: the lines drawn, where not all of them. */
      readonly lineStyle?: "noVertical" | "none" | "outer" | "three";
      /** v5 §2.26: the text under the table, before its source. */
      readonly note?: string;
      readonly source?: string;
    }
  | {
      readonly kind: "image";
      readonly caption: string;
      readonly attachmentId?: string;
      readonly attachmentSha256?: string;
      readonly crop?: ImageCrop;
      readonly widthPercent: number;
      readonly align: "left" | "center" | "right";
      readonly landscape: boolean;
      /** v5 §2.6: the side left for text beside the picture. */
      readonly wrapText?: "left" | "right";
      /** v5: what the image shows, for a reader who cannot see it. */
      readonly alt?: string;
      readonly unavailable: string;
      readonly source?: string;
    }
  | {
      /** v5 §2.28: images that are one figure, in a grid. */
      readonly kind: "imageGroup";
      readonly columns: 2 | 3;
      readonly caption: string;
      readonly items: ExportImageBlock[];
      readonly landscape: boolean;
    }
  | { readonly kind: "pageBreak" }
  /** v5 §2.36: a line across the text. */
  | { readonly kind: "horizontalRule" };

export type ExportImageBlock = Extract<ExportBlock, { kind: "image" }>;

/** Where a node of the document stands in the model; `item` is its place in a group of images. */
export type NodePlace = { readonly block: ExportBlock; readonly item?: number };

export type ExportModel = {
  /**
   * The place of every node, by its id in lower case. A block may hold several nodes, and the
   * literature may stand between blocks of the document, so a place is never
   * counted. Only a model made by hand has none.
   */
  readonly places?: ReadonlyMap<string, NodePlace>;
  readonly nativeLists?: boolean;
  /** v5 §2.32: the values the DOCX keeps as properties, for the fields that read them. */
  readonly properties?: readonly (readonly [name: string, value: string])[];
  /** Of a work with a date field: when the printed version was saved. */
  readonly createdAt?: string;
  /** Text of the first level 1 heading, or "". */
  readonly title: string;
  readonly blocks: readonly ExportBlock[];
  /**
   * ED-POB-53-SRV: the blocks of the one chapter asked for, out of `blocks`. The model is still
   * that of the whole work, so that a writer numbers as in the whole work.
   */
  readonly scope?: ReadonlySet<ExportBlock>;
  /** v5 §2.24: every style of the document in its order, also one no paragraph uses. */
  readonly styles?: readonly ExportStyle[];
  /** ED-POB-58: only in a file asked for with its comments (placeComments). */
  readonly comments?: PlacedComments;
  /** v5 §2.27: the macros of the work, for a writer that prints real equations (DOCX, OMML). */
  readonly macros?: readonly FormulaMacro[] | undefined;
  /** The words of the index, when the work has marked terms. */
  readonly index?: IndexWords;
};

function hasType(mark: MarkV5, type: string): boolean {
  return typeof mark === "string" ? mark === type : mark.type === type;
}

function indexEntryOf(text: string, marks: readonly MarkV5[]): IndexEntry | undefined {
  for (const mark of marks) {
    if (typeof mark === "string" || mark.type !== "indexTerm") continue;
    const { term = text.trim(), sub, see, seeAlso } = mark;
    // A mark on nothing but space names no term.
    if (term === "") return undefined;
    return {
      term,
      ...(sub === undefined ? {} : { sub }),
      ...(see === undefined ? {} : { see }),
      ...(seeAlso === undefined ? {} : { seeAlso }),
    };
  }
  return undefined;
}

/**
 * An occurrence without a term of its own is the whole marked stretch, however formatting splits
 * it: the text each such child belongs to.
 */
function markedStretches(children: readonly InlineNodeV5[]): Map<InlineNodeV5, string> {
  const stretches: { mark: string; parts: InlineNodeV5[]; text: string }[] = [];
  let open: (typeof stretches)[number] | undefined;
  for (const child of children) {
    const mark =
      child.type === "text" &&
      child.marks.find((m) => typeof m !== "string" && m.type === "indexTerm");
    if (child.type !== "text" || !mark) {
      open = undefined;
      continue;
    }
    const key = JSON.stringify(mark);
    if (open?.mark !== key) stretches.push((open = { mark: key, parts: [], text: "" }));
    open.parts.push(child);
    open.text += child.text;
  }
  return new Map(stretches.flatMap(({ parts, text }) => parts.map((part) => [part, text])));
}

function runOf(text: string, marks: readonly MarkV5[], stretch = text): ExportRun {
  const styled = marks.find((m) => typeof m !== "string" && m.type === "underlineStyle");
  const color = marks.find((m) => typeof m !== "string" && m.type === "textColor");
  const spacing = marks.find((m) => typeof m !== "string" && m.type === "letterSpacing");
  const highlight = marks.find((m) => typeof m !== "string" && m.type === "highlight");
  const lang = marks.find((m) => typeof m !== "string" && m.type === "lang");
  const link = marks.find((m) => typeof m !== "string" && m.type === "link");
  const index = indexEntryOf(stretch, marks);
  return {
    text,
    ...(index ? { index } : {}),
    bold: marks.some((m) => hasType(m, "bold")),
    italic: marks.some((m) => hasType(m, "italic")),
    ...(marks.includes("underline") || styled ? { underline: true } : {}),
    ...(styled && "style" in styled
      ? {
          underlineStyle: { style: styled.style, ...(styled.color ? { color: styled.color } : {}) },
        }
      : {}),
    ...(color && "color" in color ? { color: color.color as DocumentColor } : {}),
    ...(marks.includes("smallCaps") ? { smallCaps: true } : {}),
    ...(spacing && "twips" in spacing ? { letterSpacing: spacing.twips } : {}),
    ...(marks.includes("strike") ? { strike: true } : {}),
    superscript: marks.some((m) => hasType(m, "sup")),
    subscript: marks.some((m) => hasType(m, "sub")),
    ...(highlight && "color" in highlight ? { highlight: highlight.color } : {}),
    ...(lang && "lang" in lang ? { language: lang.lang } : {}),
    ...(link && "href" in link ? { href: link.href } : {}),
  };
}

/** Footnotes of the work so far, numbered from 1 in order of appearance (§8). */
type Notes = {
  /** The fields with a value the work prints. */
  readonly used: Set<FieldKind>;
  /** The bookmark of the name of the chapter above, made when the first field asks for it. */
  readonly chapterAnchor: () => string | undefined;
  /** What a field prints where the walk stands (v5 §2.32). */
  readonly fields: {
    readonly date: string;
    chapter: string;
    readonly title: string;
    readonly mentor: string;
    readonly pageCount: number | undefined;
    readonly wordCount: () => number;
  };
  count: number;
  references: References | undefined;
  /** The number of every footnote with an id, by the id in lower case. */
  readonly numbers: Map<string, number>;
  /** The citations of the whole work in its order, each taken once; none in a legacy export. */
  readonly printed: Iterator<PrintedCitation, undefined> | undefined;
};

/** The next citation of the work, in the style of the work. */
function nextCitation(printed: NonNullable<Notes["printed"]>): PrintedCitation {
  const { value } = printed.next();
  // Only when the walk of the document here and in the domain differ, which a test rules out.
  if (value === undefined) throw new Error("export model: a citation without its text");
  return value;
}

/** A note that cites: its text and its citations in place, without white space at the ends. */
function citingNoteRuns(
  content: NonNullable<FootnoteNodeV4["content"]>,
  printed: NonNullable<Notes["printed"]>,
): ExportRun[] {
  return content.map((child, index) => {
    if (child.type === "citation") return runOf(nextCitation(printed).text, []);
    const start = index === 0 ? child.text.trimStart() : child.text;
    return runOf(index === content.length - 1 ? start.trimEnd() : start, child.marks);
  });
}

/** The note of a footnote: its formatted `content`, or its plain `text` without it. */
function noteRuns(footnote: FootnoteNodeV4, { references, printed }: Notes): ExportRun[] {
  if (printed && footnote.content?.some((child) => child.type === "citation"))
    return citingNoteRuns(footnote.content, printed);
  if (references && footnote.content)
    return footnote.content.map((child) =>
      child.type === "citation"
        ? runOf(references.citation(child), [])
        : runOf(child.text, child.marks),
    );
  if (footnote.content === undefined) return [runOf(footnote.text, [])];
  // A legacy export up to v4 prints no citation, so the note is the text runs of
  // `content`. Their join is `text` with white space at the ends (v4 §3.3); that
  // white space is cut off, so the printed note is exactly `text`.
  const texts = footnote.content.filter((node) => node.type === "text");
  const joined = texts.map((node) => node.text).join("");
  let skip = joined.indexOf(footnote.text);
  let keep = footnote.text.length;
  const runs: ExportRun[] = [];
  for (const node of texts) {
    const from = Math.min(skip, node.text.length);
    const part = node.text.slice(from, from + keep);
    skip -= from;
    keep -= part.length;
    if (part !== "") runs.push(runOf(part, node.marks));
  }
  return runs;
}

/** Only v5 resolves cross references. A legacy export up to v4 leaves its citations out. */
function runsOf(children: readonly InlineNodeV5[], notes: Notes): ExportRun[] {
  const runs: ExportRun[] = [];
  const stretches = markedStretches(children);
  for (const child of children) {
    if (child.type === "text")
      runs.push(runOf(child.text, child.marks, stretches.get(child) ?? child.text));
    else if (child.type === "hardBreak") runs.push({ ...runOf("\n", []), lineBreak: true });
    else if (child.type === "field") runs.push(fieldRun(child.field, notes));
    else if (child.type === "citation" && notes.printed) {
      const { text, footnote } = nextCitation(notes.printed);
      if (footnote) {
        notes.count += 1;
        runs.push({
          ...runOf("", []),
          footnote: { number: notes.count, runs: [runOf(text, [])] },
        });
      } else runs.push(runOf(text, []));
    } else if (child.type === "citation" && notes.references)
      runs.push(runOf(notes.references.citation(child), []));
    else if (child.type === "crossReference" && notes.references) {
      const { before, text, ref, page, note } = notes.references.reference(child);
      if (before !== undefined) runs.push(runOf(before, []));
      runs.push({
        ...runOf(text, []),
        ...(ref === undefined ? {} : { ref }),
        ...(page === undefined ? {} : { page }),
        ...(note === undefined ? {} : { noteRef: note }),
      });
    } else if (child.type === "inlineFormula")
      runs.push({ ...runOf(child.tex, []), formula: child.tex });
    else if (child.type === "footnote") {
      notes.count += 1;
      const id = "id" in child ? child.id : undefined;
      if (id !== undefined) notes.numbers.set(id.toLowerCase(), notes.count);
      const anchor = notes.references?.noteAnchor(id, notes.count);
      runs.push({
        ...runOf("", []),
        footnote: {
          number: notes.count,
          runs: noteRuns(child, notes),
          ...(anchor === undefined ? {} : { anchor }),
        },
      });
    }
  }
  return runs;
}

/** What each bullet style shows (v5 §2.16). */
export const BULLET_MARKERS: Readonly<Record<BulletListStyle, string>> = {
  disc: "•",
  circle: "◦",
  square: "▪",
  dash: "–",
};

/** The check box of a task (v5 §2.20): Word's own two characters. "☑" is an emoji in some fonts. */
export const CHECKBOX_MARKERS = { checked: "☒", unchecked: "☐" } as const;

/** The style an item shows: its own, or the one of its level (v4 §2.3), as the editor shows it. */
export const bulletStyle = (level: number, own?: BulletListStyle): BulletListStyle =>
  own ?? LEVEL_LIST_STYLES.bulletItem[level % 3]!;
export const orderedStyle = (level: number, own?: OrderedListStyle): OrderedListStyle =>
  own ?? LEVEL_LIST_STYLES.orderedItem[level % 3]!;

const LOWER_LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** Word holds at most 31 characters of a marker (MS-OI29500, 17.9.11): 30 letters and a mark. */
const LETTER_NUMBERS = 26 * 30;

/** The number an item of this style shows: letters begin again after 30 times z (§2.17). */
export const shownNumber = (style: OrderedListStyle, n: number): number =>
  style === "lowerLetterParen" || style === "upperLetterDot" ? ((n - 1) % LETTER_NUMBERS) + 1 : n;

/** Word's lowerLetter: a to z, then aa, bb and so on. */
function letters(n: number): string {
  const letter = LOWER_LETTERS[(n - 1) % 26] ?? "";
  return letter.repeat(Math.floor((n - 1) / 26) + 1);
}

/** Word's lowerRoman. */
function roman(n: number): string {
  const digits: readonly [number, string][] = [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let out = "";
  let rest = n;
  for (const [value, text] of digits) {
    while (rest >= value) {
      out += text;
      rest -= value;
    }
  }
  return out;
}

/** "1.", "a)" or "i.": the number of an item in its own style or the one of its level. */
export function orderedMarker(
  level: ListLevelV5,
  count: number,
  own?: OrderedListStyle,
  parents: readonly number[] = [],
): string {
  const style = orderedStyle(level, own);
  const n = shownNumber(style, count);
  switch (style) {
    case "decimalDot":
      return `${n}.`;
    case "decimalParen":
      return `${n})`;
    case "lowerLetterParen":
      return `${letters(n)})`;
    case "upperLetterDot":
      return `${letters(n).toUpperCase()}.`;
    case "lowerRomanDot":
      return `${roman(n)}.`;
    case "upperRomanDot":
      return `${roman(n).toUpperCase()}.`;
    case "lowerRomanParens":
      return `(${roman(n)})`;
    case "decimalMultilevel":
      return [...parents, n].join(".");
  }
}

/** "Tablica 2. Naslov": the number is derived by order of appearance, per kind (§8). */
const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** "(a) title": the letter of an image in its group, by its place in it. */
const subCaption = (index: number, title: string | undefined): string => {
  const letter = LETTERS.charAt(index % LETTERS.length).repeat(
    Math.floor(index / LETTERS.length) + 1,
  );
  return `(${letter})${title ? ` ${title}` : ""}`;
};

const captionOf = (label: string, n: string, title: string | undefined): string =>
  `${label} ${n}.${title ? ` ${title}` : ""}`;

/** The source line of an image, with its licence after it (§2.7.2). */
function imageSource(
  labels: ExportLabels,
  image: { readonly source?: string; readonly license?: string },
): { source?: string } {
  const lines = [
    ...(image.source ? [sourceOf(labels.source, image.source)] : []),
    ...(image.license ? [`${labels.license} ${image.license}`] : []),
  ];
  return lines.length > 0 ? { source: lines.join("; ") } : {};
}

/** "Izvor: DZS", also when the student wrote the word already; the saved text does not change. */
function sourceOf(label: string, source: string): string {
  const word = label.replace(/\s*:$/u, "").toLocaleLowerCase("hr");
  const start = /^\s*(\p{L}+)\s*:/u.exec(source)?.[1]?.toLocaleLowerCase("hr");
  return start === word ? source.trimStart() : `${label} ${source}`;
}

/** " (Prije; program.py, redci 3–10)", or nothing for a block without `role` and `origin`. */
function codeAbout({ role, origin }: CodeBlockNodeV5, labels: ExportLabels): string {
  const parts: string[] = [];
  if (role) parts.push(labels.codeRoles[role]);
  if (origin) {
    const lines = `${labels.codeLines} ${origin.fromLine}–${origin.toLine}`;
    parts.push(origin.fileName === undefined ? lines : `${origin.fileName}, ${lines}`);
  }
  return parts.length === 0 ? "" : ` (${parts.join("; ")})`;
}

function highlightedOf({ highlightLines }: CodeBlockNodeV5) {
  if (!highlightLines) return {};
  const highlighted = new Set<number>();
  for (const { from, to } of highlightLines) {
    for (let line = from; line <= to; line += 1) highlighted.add(line);
  }
  return { highlighted };
}

type Styles = ReadonlyMap<string, ExportStyle>;

/** A style that is gone leaves the paragraph as one without a style (v5 §2.24). */
function layoutOf(node: ParagraphNodeV5, styles: Styles): Layout {
  const style = node.style === undefined ? undefined : styles.get(node.style);
  return {
    ...(style === undefined ? {} : { style }),
    ...(node.align !== undefined ? { align: node.align } : {}),
    ...(node.indent !== undefined ? { indent: node.indent } : {}),
    ...(node.definition !== undefined ? { definition: node.definition } : {}),
    ...formatOf(node),
  };
}

/** The names the files already give to styles of their own (docx.ts, odt.ts), in lower case. */
const TAKEN_STYLE_NAMES: ReadonlySet<string> = new Set([
  ...["normal", "standard", "title", "caption", "quote", "code", "preformatted text"],
  ...["heading 1", "heading 2", "heading 3", "footnote", "footnote text", "footnote reference"],
  ...["definition term", "definition description"],
]);

/** The styles of the document by their id; a name the file has taken gets the first free number. */
function stylesOf(styles: readonly ParagraphStyle[]): Styles {
  const taken = new Set([...TAKEN_STYLE_NAMES, ...styles.map(({ name }) => name.toLowerCase())]);
  const nameOf = (name: string): string => {
    if (!TAKEN_STYLE_NAMES.has(name.toLowerCase())) return name;
    let n = 2;
    while (taken.has(`${name} ${n}`.toLowerCase())) n += 1;
    taken.add(`${name} ${n}`.toLowerCase());
    return `${name} ${n}`;
  };
  return new Map(
    styles.map(({ id, name, align, indent, layout, marks }, index) => [
      id,
      {
        key: `OwnStyle${index + 1}`,
        name: nameOf(name),
        layout: {
          ...(align === undefined ? {} : { align }),
          ...(indent === undefined ? {} : { indent }),
          ...(layout === undefined ? {} : { format: layout }),
        },
        run: runOf("", marks ?? []),
      },
    ]),
  );
}

const formatOf = (node: object & { readonly layout?: BlockLayout }): Formatted =>
  node.layout === undefined ? {} : { format: node.layout };

/** What stands before a bullet item: its check box, its own character, or the mark of its style. */
function markerOf(
  node: { readonly type: "bulletItem"; readonly marker?: string; readonly checked?: boolean },
  style: BulletListStyle,
): Pick<Extract<BlockShape, { kind: "bullet" }>, "marker" | "ownMarker"> {
  if (node.checked !== undefined)
    return {
      marker: CHECKBOX_MARKERS[node.checked ? "checked" : "unchecked"],
      ownMarker: "checkbox",
    };
  if (node.marker !== undefined) return { marker: node.marker, ownMarker: "character" };
  return { marker: BULLET_MARKERS[style] };
}

/** One spelling of a heading, for a comparison without the case and the spaces. */
const plainHeading = (text: string): string =>
  text.trim().replace(/\s+/gu, " ").toLocaleLowerCase("hr");

/**
 * The list of literature: its title, unless the work ends with that chapter, and its entries. A
 * list split into groups has the title of each group one level under the title of the list.
 */
function literatureBlocks(
  { entries, groups }: PrintedReferences,
  blocks: readonly ExportBlock[],
  { heading, ownHeadings, groups: titles }: ExportLabels["literature"],
): ExportBlock[] {
  if (entries.length === 0) return [];
  const last = blocks.findLast((block) => block.kind === "heading");
  const text = plainHeading(last?.runs.map((run) => run.text).join("") ?? "");
  const titled = ownHeadings.some((own) => plainHeading(own) === text);
  const titleOf = (words: string, level: HeadingLevel): ExportBlock => ({
    kind: "heading",
    level,
    number: "",
    unnumbered: true,
    runs: [runOf(words, [])],
  });
  const listOf = (some: readonly string[]) =>
    some.map((entry): ExportBlock => ({ kind: "paragraph", runs: [runOf(entry, [])] }));
  const below: HeadingLevel = titled && last && last.level > 1 ? 3 : 2;
  return [
    ...(titled ? [] : [titleOf(heading, 1)]),
    ...(groups
      ? groups.flatMap(({ group, entries: own }) => [titleOf(titles[group], below), ...listOf(own)])
      : listOf(entries)),
  ];
}

/** The index at the end of a work with marked terms; nothing for a work without. */
function indexBlocks(blocks: readonly ExportBlock[], words: IndexWords | undefined): ExportBlock[] {
  if (!words) return [];
  const entries = blocks
    .flatMap((block) =>
      block.kind === "box" ? block.paragraphs.flat() : "runs" in block ? block.runs : [],
    )
    .flatMap((run) => (run.index ? [run.index] : []));
  const lines = indexLines(entries, words);
  if (lines.length === 0) return [];
  const last = lines.length - 1;
  return [
    { kind: "heading", level: 1, number: "", unnumbered: true, runs: [runOf(words.title, [])] },
    ...lines.map((line, i): ExportBlock => ({
      kind: "paragraph",
      runs: [runOf(line.text, [])],
      ...(line.below ? { indent: 1 } : {}),
      indexLine: last === 0 ? "only" : i === 0 ? "first" : i === last ? "last" : "middle",
    })),
  ];
}

const sequenceOf = (label: string, counted: number | CaptionNumber): Sequence =>
  typeof counted === "number"
    ? { label, number: counted }
    : {
        label,
        number: counted.number,
        ...(counted.letter ? { letter: counted.letter } : {}),
        ...(counted.restart ? { restart: true as const } : {}),
      };

export function buildExportModel(
  doc: RichDocument,
  labels: ExportLabels,
  citations: ExportCitations,
  layout?: PageSetup["layout"],
  facts: PrintedFacts = {},
): ExportModel {
  const numbers = new Map<string, number>();
  const model = modelOf(doc, labels, citations, layout, facts, numbers);
  // A reference may come before its footnote, and a citation may print one more footnote between
  // them, so the numbers are known only after the whole work was walked once.
  return doc.schemaVersion === 5 && refersTo(doc, numbers)
    ? modelOf(doc, labels, citations, layout, facts, numbers)
    : model;
}

function modelOf(
  doc: RichDocument,
  labels: ExportLabels,
  citations: ExportCitations,
  layout: PageSetup["layout"] | undefined,
  facts: PrintedFacts,
  noteNumbers: Map<string, number>,
): ExportModel {
  const v5 = doc.schemaVersion === 5;
  const styles = stylesOf(("paragraphStyles" in doc ? doc.paragraphStyles : undefined) ?? []);
  const uncited = listedUncited(doc, citations);
  const literature =
    citations.kind === "styled" && (hasCitations(doc) || uncited.length > 0)
      ? printedReferences(
          doc,
          citations.style,
          labels.citations,
          uncited,
          citationPackageOf(citations.spec ?? null),
        )
      : undefined;
  const counters = [0, 0, 0];
  const appendixOf = appendixNumberer(labels.appendix ?? "");
  const unnumberedOf = unnumberedChapters();
  const top = topChapterLevel(doc.nodes);
  const boxNumber = boxCounter(labels.boxes);
  const captions = captionCounter();
  // The number of the figure at hand: the images of a group share it.
  let image: CaptionNumber | undefined;
  // Positions in the current run of consecutive numbered-list items, one per
  // level (v4 §2.2, §2.3): an item resets the levels deeper than its own.
  const orderedRun = new Array<number>(LIST_LEVELS).fill(0);
  let words: number | undefined;
  const fields = {
    date: printedDate(facts.savedAt),
    chapter: "",
    title: facts.title ?? "",
    mentor: facts.mentor ?? "",
    pageCount: facts.pageCount,
    // Counted only for a work that asks for it, over the text as textBlocksOf reads it.
    wordCount: () =>
      (words ??= textBlocksOf(doc as CanonicalDocumentV5).reduce(
        (sum, block) => sum + block.text.split(/\s+/u).filter(Boolean).length,
        0,
      )),
  };
  // The level 1 heading the walk stands under, by its place in `blocks`.
  let chapterAt: number | undefined;
  const used = new Set<FieldKind>();
  let chapters = 0;
  const notes: Notes = {
    used,
    chapterAnchor: () => {
      const heading = chapterAt === undefined ? undefined : blocks[chapterAt];
      if (heading?.kind !== "heading") return undefined;
      if (heading.chapterAnchor) return heading.chapterAnchor;
      const name = `_Chapter${++chapters}`;
      blocks[chapterAt!] = { ...heading, chapterAnchor: name };
      return name;
    },
    fields,
    count: 0,
    references: v5 ? referencesOf(doc, labels, layout, noteNumbers) : undefined,
    numbers: noteNumbers,
    printed: literature?.citations.values(),
  };
  // Only v5 has bookmarks and counted captions; older exports keep their bytes.
  const anchored = (id: string, label?: string, counted?: number | CaptionNumber): Anchored => {
    if (!notes.references) return {};
    const anchor = notes.references.anchor(id);
    const ofNumber = notes.references.numberAnchor(id);
    const own = ofNumber ? { anchor: ofNumber } : {};
    return {
      ...(anchor ? { anchor } : {}),
      ...(label !== undefined && counted !== undefined
        ? { seq: { ...sequenceOf(label, counted), ...own } }
        : {}),
    };
  };
  const headingAnchors = (id: string): Anchored => {
    const number = notes.references?.numberAnchor(id);
    const whole = notes.references?.headingAnchor(id);
    return {
      ...(number ? { numberAnchor: number } : {}),
      ...(whole ? { headingAnchor: whole } : {}),
    };
  };
  let title = "";
  let titleSeen = false;
  const blocks: ExportBlock[] = [];
  const places = new Map<string, NodePlace>();
  // ED-POB-53-SRV: the chapter runs to the next heading of its level or a higher one.
  const wanted = facts.chapter?.toLowerCase();
  let from: number | undefined;
  let to: number | undefined;
  let depth = 0;
  for (const [index, node] of doc.nodes.entries()) {
    const previous = doc.nodes[index - 1];
    if (node.type === "heading") {
      if (from !== undefined && to === undefined && node.level <= depth) to = blocks.length;
      if (node.id.toLowerCase() === wanted) {
        from = blocks.length;
        depth = node.level;
      }
    }
    // As the editor counts: a bullet ends the runs of its own level and deeper, another block all.
    if (node.type === "bulletItem") orderedRun.fill(0, node.level ?? 0);
    else if (node.type !== "orderedItem") orderedRun.fill(0);
    switch (node.type) {
      case "heading": {
        const appendix = appendixOf(node.level, "appendix" in node && node.appendix === true);
        captions.heading(node.level, appendix);
        const unnumbered = unnumberedOf(node.level, "unnumbered" in node && !!node.unnumbered);
        if (appendix === undefined && !unnumbered) {
          counters[node.level - 1] = (counters[node.level - 1] ?? 0) + 1;
          for (let i = node.level; i < 3; i += 1) counters[i] = 0;
        }
        const runs = runsOf(node.children, notes);
        if (node.level === 1) {
          // A heading's own fields are not part of its name, and "chapter" reads the one above.
          const name = lineOf(runs.filter((_, i) => node.children[i]?.type !== "field"));
          fields.chapter = name;
          // A heading with a field of its own has no name a bookmark could mark alone.
          chapterAt = node.children.some((c) => c.type === "field") ? undefined : blocks.length;
          // An appendix or a chapter without a number may be the only level 1 heading of a work
          // whose chapters are level 2: its name is not the title.
          if (!titleSeen && appendix === undefined && !unnumbered) {
            titleSeen = true;
            title = name;
          }
        }
        blocks.push({
          kind: "heading",
          level: node.level,
          number: unnumbered ? "" : (appendix ?? counters.slice(top - 1, node.level).join(".")),
          ...(appendix === undefined ? {} : { appendix: true as const }),
          ...(unnumbered ? { unnumbered: true as const } : {}),
          ...("section" in node && node.section ? { section: node.section } : {}),
          runs,
          ...formatOf(node),
          ...anchored(node.id),
          ...headingAnchors(node.id),
        });
        break;
      }
      case "paragraph":
        blocks.push({
          kind: "paragraph",
          runs: runsOf(node.children, notes),
          ...layoutOf(node, styles),
        });
        break;
      case "bulletItem": {
        const level = node.level ?? 0;
        const style = bulletStyle(level, "listStyle" in node ? node.listStyle : undefined);
        blocks.push({
          kind: "bullet",
          level,
          style,
          ...markerOf(node, style),
          runs: runsOf(node.children, notes),
          ...formatOf(node),
        });
        break;
      }
      case "orderedItem": {
        const level = node.level ?? 0;
        const own = "listStyle" in node ? node.listStyle : undefined;
        const start = "start" in node ? node.start : undefined;
        // After the last number a list may have, 1 comes again (§2.17).
        const number = start ?? ((orderedRun[level] ?? 0) % MAX_LIST_START) + 1;
        orderedRun[level] = number;
        orderedRun.fill(0, level + 1);
        // A level without an item above counts as its first (§2.16).
        const parents =
          own === "decimalMultilevel"
            ? Array.from({ length: level }, (_, i) => orderedRun[i] || 1)
            : undefined;
        blocks.push({
          kind: "ordered",
          level,
          number,
          ...(start !== undefined ? { starts: true } : {}),
          ...(parents ? { parents } : {}),
          style: orderedStyle(level, own),
          marker: orderedMarker(level, number, own, parents),
          runs: runsOf(node.children, notes),
          ...formatOf(node),
        });
        break;
      }
      case "quote":
        blocks.push({ kind: "quote", runs: runsOf(node.children, notes), ...formatOf(node) });
        break;
      case "codeBlock": {
        const listing = captions.next("listing");
        const about = codeAbout(node, labels);
        const caption = `${labels.listing} ${listing.text}.${node.caption ? ` ${node.caption}` : ""}${about}`;
        const lines = node.children
          .map((c) => c.text)
          .join("")
          .split("\n");
        blocks.push({
          kind: "code",
          lines,
          ...(node.language ? { language: node.language } : {}),
          ...highlightedOf(node),
          caption,
          ...anchored(node.id, labels.listing, listing),
        });
        break;
      }
      case "box": {
        const box = boxNumber(node);
        const place = node.kind === "proof" ? {} : anchored(node.id, box.word, box.number);
        blocks.push({
          kind: "box",
          label: box.label,
          paragraphs: node.children.map((p) => runsOf(p.children, notes)),
          ...(v5 ? { layouts: node.children.map((child) => layoutOf(child, styles)) } : {}),
          ...place,
          ...(place.seq ? { seq: { ...place.seq, ...box.sequence } } : {}),
        });
        break;
      }
      case "formula": {
        const formula = captions.next("formula");
        blocks.push({
          kind: "formula",
          tex: node.tex,
          number: formula.number,
          ...(formula.letter ? { letter: formula.letter } : {}),
          ...anchored(node.id, "Jednadzba", formula),
        });
        break;
      }
      case "table": {
        const table = captions.next("table");
        blocks.push({
          kind: "table",
          caption: captionOf(labels.table, table.text, node.title),
          rows: node.rows,
          header: node.header,
          stripes: node.stripes,
          landscape: node.landscape,
          ...(node.headerFill ? { headerFill: node.headerFill } : {}),
          cellFills: node.cellFills ?? [],
          merges: node.merges ?? [],
          ...("columnWidths" in node && node.columnWidths
            ? { columnWidths: node.columnWidths }
            : {}),
          ...("widthPercent" in node && node.widthPercent !== undefined
            ? { widthPercent: node.widthPercent }
            : {}),
          ...("align" in node && node.align !== undefined ? { align: node.align } : {}),
          ...("rowHeights" in node && node.rowHeights !== undefined
            ? { rowHeights: node.rowHeights }
            : {}),
          ...("columnAligns" in node && node.columnAligns !== undefined
            ? { columnAligns: node.columnAligns }
            : {}),
          ...("decimalColumns" in node && node.decimalColumns !== undefined
            ? { decimalColumns: node.decimalColumns }
            : {}),
          ...("verticalAlign" in node && node.verticalAlign !== undefined
            ? { verticalAlign: node.verticalAlign }
            : {}),
          ...("cellAligns" in node && node.cellAligns !== undefined
            ? { cellAligns: node.cellAligns }
            : {}),
          ...("lineStyle" in node && node.lineStyle ? { lineStyle: node.lineStyle } : {}),
          ...("note" in node && node.note ? { note: node.note } : {}),
          ...anchored(node.id, labels.table, table),
          ...(node.source ? { source: sourceOf(labels.source, node.source) } : {}),
        });
        break;
      }
      case "image": {
        const group = v5 && "group" in node ? node.group : undefined;
        const last = blocks.at(-1);
        const joins = continuesImageGroup(previous, node) && last?.kind === "imageGroup";
        if (!joins || !image) image = captions.next("image");
        const item: ExportImageBlock = {
          kind: "image",
          caption: group
            ? subCaption(joins ? last.items.length : 0, node.title)
            : captionOf(labels.image, image.text, node.title),
          ...(node.attachmentId ? { attachmentId: node.attachmentId } : {}),
          ...(node.attachmentSha256 ? { attachmentSha256: node.attachmentSha256 } : {}),
          ...(node.crop ? { crop: node.crop } : {}),
          widthPercent: node.widthPercent,
          align: node.align,
          landscape: node.landscape,
          // A full-width picture leaves no space alongside it. Keep it inline in both formats.
          ...(v5 && "wrap" in node && node.wrap && node.widthPercent < 100
            ? { wrapText: node.align === "left" ? "right" : "left" }
            : {}),
          ...("alt" in node && node.alt ? { alt: node.alt } : {}),
          unavailable: labels.imageUnavailable,
          // A group is numbered once, by its own caption.
          ...(group ? {} : anchored(node.id, labels.image, image)),
          ...imageSource(labels, node),
        };
        if (!group) blocks.push(item);
        else if (joins) last.items.push(item);
        else
          blocks.push({
            kind: "imageGroup",
            columns: group.columns,
            caption: captionOf(labels.image, image.text, group.title),
            items: [item],
            landscape: node.landscape,
            ...anchored(node.id, labels.image, image),
          });
        break;
      }
      case "music":
        blocks.push({
          kind: "music",
          label: `${labels.music[node.notation]}${node.caption === undefined ? "" : `: ${node.caption}`}`,
          lines: node.source.split(/\r\n|\r|\n/u),
        });
        break;
      case "pageBreak":
      case "horizontalRule":
        blocks.push({ kind: node.type });
        break;
    }
    const block = blocks.at(-1)!;
    places.set(node.id.toLowerCase(), {
      block,
      ...(block.kind === "imageGroup" ? { item: block.items.length - 1 } : {}),
    });
  }
  // Taken before the literature and the index, which are no part of a chapter.
  const scope = from === undefined ? undefined : new Set(blocks.slice(from, to));
  // The literature ends the work, before the appendices.
  const first = blocks.findIndex((block) => block.kind === "heading" && block.appendix);
  const end = first < 0 ? blocks.length : first;
  if (literature) {
    const list = literatureBlocks(literature, blocks.slice(0, end), labels.literature);
    blocks.splice(end, 0, ...list);
  } else if (notes.references) {
    const list = notes.references
      .entries()
      .map((entry): ExportBlock => ({ kind: "paragraph", runs: [runOf(entry, [])] }));
    blocks.splice(end, 0, ...list);
  }
  const index = indexBlocks(blocks, labels.index);
  blocks.push(...index);
  const properties = (["title", "mentor"] as const)
    .filter((field) => used.has(field))
    .map((field) => [FIELD_PROPERTIES[field], fields[field]] as const);
  return {
    // Without a level 1 heading the cover has the title of the work, never an empty first page.
    title: title || fields.title,
    blocks,
    places,
    ...(scope ? { scope } : {}),
    ...(properties.length > 0 ? { properties } : {}),
    ...(used.has("date") && facts.savedAt !== undefined ? { createdAt: facts.savedAt } : {}),
    ...(v5 ? { nativeLists: true } : {}),
    ...("formulaMacros" in doc && doc.formulaMacros ? { macros: doc.formulaMacros } : {}),
    ...(styles.size > 0 ? { styles: [...styles.values()] } : {}),
    ...(index.length > 0 ? { index: labels.index! } : {}),
  };
}
