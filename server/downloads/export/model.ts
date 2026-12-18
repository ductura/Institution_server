// Pure projection of a document v4 into the blocks an export prints
// (docs/contracts/document-schema-v4.md §8: numbers are derived, never stored).
import type {
  BoxKind,
  CanonicalDocumentV4,
  CodeLanguage,
  HeadingLevel,
  ImageCrop,
  FootnoteNodeV4,
  InlineNodeV4,
  ListLevel,
  MarkV4,
  TableCellFill,
  TableMerge,
} from "../../domain/index.ts";

/** Words printed by the export; the caller takes them from the message catalogue. */
export type ExportLabels = {
  readonly listing: string;
  readonly boxes: Readonly<Record<BoxKind, string>>;
  readonly table: string;
  readonly image: string;
  /** Printed before the source line under a table or an image. */
  readonly source: string;
  /** Printed in place of an image whose attachment is missing or does not match its hash. */
  readonly imageUnavailable: string;
};

export type ExportRun = {
  readonly text: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline?: boolean;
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
  readonly footnote?: { readonly number: number; readonly runs: readonly ExportRun[] };
  /**
   * An inline formula: `text` is its LaTeX (what a writer without equations prints), and
   * `formula` the same LaTeX for a writer that prints a real equation (DOCX, OMML).
   */
  readonly formula?: string;
};

export type ExportBlock =
  | {
      readonly kind: "heading";
      readonly level: HeadingLevel;
      readonly number: string;
      readonly runs: readonly ExportRun[];
    }
  | { readonly kind: "paragraph" | "quote"; readonly runs: readonly ExportRun[] }
  | {
      readonly kind: "bullet";
      /** Depth of the item (v4 §2.3), 0 when the document leaves it out. */
      readonly level: ListLevel;
      /** "•", "◦" or "▪" by level, as Word's default bullet list. */
      readonly marker: string;
      readonly runs: readonly ExportRun[];
    }
  | {
      readonly kind: "ordered";
      readonly level: ListLevel;
      /** Position among the items of its level since the last shallower item of the run (from 1). */
      readonly number: number;
      /** "1.", "a." or "i." by level, as Word's default multilevel list. */
      readonly marker: string;
      readonly runs: readonly ExportRun[];
    }
  | {
      readonly kind: "code";
      readonly lines: readonly string[];
      readonly language?: CodeLanguage;
      readonly caption: string;
    }
  | {
      readonly kind: "box";
      readonly label: string;
      readonly paragraphs: readonly (readonly ExportRun[])[];
    }
  | { readonly kind: "formula"; readonly tex: string; readonly number: number }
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
      readonly unavailable: string;
      readonly source?: string;
    }
  | { readonly kind: "pageBreak" };

export type ExportModel = {
  /** Text of the first level 1 heading, or "". */
  readonly title: string;
  readonly blocks: readonly ExportBlock[];
};

function hasType(mark: MarkV4, type: string): boolean {
  return typeof mark === "string" ? mark === type : mark.type === type;
}

function runOf(text: string, marks: readonly MarkV4[]): ExportRun {
  const highlight = marks.find((m) => typeof m !== "string" && m.type === "highlight");
  const lang = marks.find((m) => typeof m !== "string" && m.type === "lang");
  const link = marks.find((m) => typeof m !== "string" && m.type === "link");
  return {
    text,
    bold: marks.some((m) => hasType(m, "bold")),
    italic: marks.some((m) => hasType(m, "italic")),
    ...(marks.includes("underline") ? { underline: true } : {}),
    superscript: marks.some((m) => hasType(m, "sup")),
    subscript: marks.some((m) => hasType(m, "sub")),
    ...(highlight && "color" in highlight ? { highlight: highlight.color } : {}),
    ...(lang && "lang" in lang ? { language: lang.lang } : {}),
    ...(link && "href" in link ? { href: link.href } : {}),
  };
}

/** Footnotes of the work so far, numbered from 1 in order of appearance (§8). */
type Notes = { count: number };

/** The note of a footnote: its formatted `content`, or its plain `text` without it. */
function noteRuns(footnote: FootnoteNodeV4): ExportRun[] {
  if (footnote.content === undefined) return [runOf(footnote.text, [])];
  // A citation is not printed yet (open item), so the note is the text runs of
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

/** Citations and cross references are resolved by later export steps (open item). */
function runsOf(children: readonly InlineNodeV4[], notes: Notes): ExportRun[] {
  const runs: ExportRun[] = [];
  for (const child of children) {
    if (child.type === "text") runs.push(runOf(child.text, child.marks));
    else if (child.type === "inlineFormula")
      runs.push({ ...runOf(child.tex, []), formula: child.tex });
    else if (child.type === "footnote") {
      notes.count += 1;
      runs.push({ ...runOf("", []), footnote: { number: notes.count, runs: noteRuns(child) } });
    }
  }
  return runs;
}

const BULLETS = ["•", "◦", "▪"] as const;

const LOWER_LETTERS = "abcdefghijklmnopqrstuvwxyz";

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

/** "1.", "a." or "i.": the number of an item at its level (v4 §2.3). */
export function orderedMarker(level: ListLevel, n: number): string {
  return `${level === 0 ? String(n) : level === 1 ? letters(n) : roman(n)}.`;
}

/** "Tablica 2. Naslov": the number is derived by order of appearance, per kind (§8). */
const captionOf = (label: string, n: number, title: string | undefined): string =>
  `${label} ${n}.${title ? ` ${title}` : ""}`;

export function buildExportModel(doc: CanonicalDocumentV4, labels: ExportLabels): ExportModel {
  const counters = [0, 0, 0];
  const boxCounts = new Map<BoxKind, number>();
  let formulas = 0;
  let listings = 0;
  let tables = 0;
  let images = 0;
  // Positions in the current run of consecutive numbered-list items, one per
  // level (v4 §2.2, §2.3): an item resets the levels deeper than its own.
  const orderedRun = [0, 0, 0];
  const notes: Notes = { count: 0 };
  let title = "";
  let titleSeen = false;
  const blocks: ExportBlock[] = [];
  for (const node of doc.nodes) {
    if (node.type !== "orderedItem") orderedRun.fill(0);
    switch (node.type) {
      case "heading": {
        counters[node.level - 1] = (counters[node.level - 1] ?? 0) + 1;
        for (let i = node.level; i < 3; i += 1) counters[i] = 0;
        const runs = runsOf(node.children, notes);
        if (node.level === 1 && !titleSeen) {
          titleSeen = true;
          title = runs.map((r) => r.text).join("");
        }
        blocks.push({
          kind: "heading",
          level: node.level,
          number: counters.slice(0, node.level).join("."),
          runs,
        });
        break;
      }
      case "paragraph":
        blocks.push({ kind: "paragraph", runs: runsOf(node.children, notes) });
        break;
      case "bulletItem": {
        const level = node.level ?? 0;
        blocks.push({
          kind: "bullet",
          level,
          marker: BULLETS[level],
          runs: runsOf(node.children, notes),
        });
        break;
      }
      case "orderedItem": {
        const level = node.level ?? 0;
        const number = (orderedRun[level] ?? 0) + 1;
        orderedRun[level] = number;
        orderedRun.fill(0, level + 1);
        blocks.push({
          kind: "ordered",
          level,
          number,
          marker: orderedMarker(level, number),
          runs: runsOf(node.children, notes),
        });
        break;
      }
      case "quote":
        blocks.push({ kind: "quote", runs: runsOf(node.children, notes) });
        break;
      case "codeBlock": {
        listings += 1;
        const caption = `${labels.listing} ${listings}.${node.caption ? ` ${node.caption}` : ""}`;
        const lines = node.children
          .map((c) => c.text)
          .join("")
          .split("\n");
        blocks.push({
          kind: "code",
          lines,
          ...(node.language ? { language: node.language } : {}),
          caption,
        });
        break;
      }
      case "box": {
        const count = (boxCounts.get(node.kind) ?? 0) + 1;
        if (node.kind !== "proof") boxCounts.set(node.kind, count);
        const label =
          node.kind === "proof" ? labels.boxes.proof : `${labels.boxes[node.kind]} ${count}.`;
        blocks.push({
          kind: "box",
          label,
          paragraphs: node.children.map((p) => runsOf(p.children, notes)),
        });
        break;
      }
      case "formula":
        formulas += 1;
        blocks.push({ kind: "formula", tex: node.tex, number: formulas });
        break;
      case "table": {
        tables += 1;
        blocks.push({
          kind: "table",
          caption: captionOf(labels.table, tables, node.title),
          rows: node.rows,
          header: node.header,
          stripes: node.stripes,
          landscape: node.landscape,
          ...(node.headerFill ? { headerFill: node.headerFill } : {}),
          cellFills: node.cellFills ?? [],
          merges: node.merges ?? [],
          ...(node.source ? { source: `${labels.source} ${node.source}` } : {}),
        });
        break;
      }
      case "image": {
        images += 1;
        blocks.push({
          kind: "image",
          caption: captionOf(labels.image, images, node.title),
          ...(node.attachmentId ? { attachmentId: node.attachmentId } : {}),
          ...(node.attachmentSha256 ? { attachmentSha256: node.attachmentSha256 } : {}),
          ...(node.crop ? { crop: node.crop } : {}),
          widthPercent: node.widthPercent,
          align: node.align,
          landscape: node.landscape,
          unavailable: labels.imageUnavailable,
          ...(node.source ? { source: `${labels.source} ${node.source}` } : {}),
        });
        break;
      }
      case "pageBreak":
        blocks.push({ kind: "pageBreak" });
        break;
    }
  }
  return { title, blocks };
}
