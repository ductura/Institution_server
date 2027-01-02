// ED-POB-123-SRV (docs/contracts/document-schema-v5.md §2.22): the sections of the student in Word:
// their headers, footers, page numbers, orientation and gutter. An absent key goes on from the
// section before; before the first one the faculty's profile holds.
import {
  RUNNING_SLOTS,
  type DocumentSection,
  type RunningLine,
  type RunningPages,
  type RunningPart,
} from "../../domain/index.ts";
import { lineOf, type ExportBlock } from "./model.ts";
import { FONT_LINE, linesOf } from "./text-lines.ts";
import { xmlEscape } from "./xml.ts";

export type SectionPlan = {
  /** What holds from each heading that opens a section, with the keys of the sections before it. */
  readonly opened: ReadonlyMap<ExportBlock, DocumentSection>;
  /** The state where a block stands; `{}` before the first section. */
  readonly at: (block: ExportBlock) => DocumentSection;
  /** Word keeps one switch for the whole file, so then every section names its even pages. */
  readonly evens: boolean;
  readonly chapters: boolean;
  /** The longest text a running header can print as the chapter. */
  readonly longestChapter: string;
};

/** Null for a work without sections, which is written as before them. */
export function sectionPlan(blocks: readonly ExportBlock[]): SectionPlan | null {
  const opened = new Map<ExportBlock, DocumentSection>();
  const at = new Map<ExportBlock, DocumentSection>();
  let state: DocumentSection = {};
  for (const b of blocks) {
    if (b.kind !== "heading") continue;
    if (b.section) opened.set(b, (state = { ...state, ...b.section }));
    at.set(b, state);
  }
  if (opened.size === 0) return null;
  const chapters = blocks.flatMap((b) =>
    b.kind === "heading" && b.level === 1 ? lineOf(b.runs).trim() || [] : [],
  );
  return {
    opened,
    at: (block) => at.get(block) ?? {},
    evens: [...opened.values()].some((s) => s.headers?.even ?? s.footers?.even),
    chapters: chapters.length > 0,
    longestChapter: chapters.reduce((a, b) => (b.length > a.length ? b : a), ""),
  };
}

const field = (code: string) => `<w:fldSimple w:instr="${code}"/>`;

/** One paragraph: a lone place is an alignment, so a long text wraps; more of them stand on tabs. */
function runningXml(
  line: RunningLine,
  width: number,
  chapters: boolean,
  parent: string | undefined,
): string {
  const plain = (text: string) => `<w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
  const part = (p: RunningPart): string => {
    switch (p.type) {
      case "text":
        return plain(p.text);
      case "chapter":
        // By number, as the name of the style changes with the language of Word. Without any chapter
        // Word would print an error in its place.
        if (parent !== undefined) return parent && plain(parent);
        return chapters ? field("STYLEREF 1") : "";
      case "pageNumber":
        return field("PAGE");
      case "pageCount":
        return field("NUMPAGES");
    }
  };
  const slots = RUNNING_SLOTS.filter((slot) => line[slot]?.length);
  const text = (slot: (typeof RUNNING_SLOTS)[number]) => (line[slot] ?? []).map(part).join("");
  const spacing = '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/>';
  const paragraph = (before: string, after: string, xml: string) =>
    `<w:p><w:pPr>${before}${spacing}${after}</w:pPr>${xml}</w:p>`;
  if (slots.length < 2) {
    const [slot = "left"] = slots;
    return paragraph("", `<w:jc w:val="${slot}"/>`, text(slot));
  }
  const stops = slots.filter((slot) => slot !== "left");
  const tabs = stops.map(
    (slot) =>
      `<w:tab w:val="${slot}" w:pos="${slot === "right" ? width : Math.round(width / 2)}"/>`,
  );
  return paragraph(
    `<w:tabs>${tabs.join("")}</w:tabs>`,
    "",
    text("left") + stops.map((slot) => `<w:r><w:tab/></w:r>${text(slot)}`).join(""),
  );
}

/** The height of the tallest header or footer, estimated from above as the rows of a table are. */
export function runningHeight(
  running: RunningPages | undefined,
  width: number,
  size: number,
  longestChapter: string,
): number {
  const textOf = (p: RunningPart) =>
    p.type === "text" ? p.text : p.type === "chapter" ? longestChapter : "00000";
  const lines = Object.values(running ?? {}).map((line: RunningLine) => {
    const texts = RUNNING_SLOTS.flatMap((slot) => line[slot]?.map(textOf).join("") ?? []);
    // A text past the next tab can move it to a line of its own.
    return texts.reduce((all, text) => all + linesOf(text, width / size), 0);
  });
  return Math.max(0, ...lines) * size * FONT_LINE;
}

export type SectionParts = ReturnType<typeof sectionParts>;

/** The header and footer files of the sections; equal ones are one file. */
export function sectionParts({
  evens,
  chapters,
  parent,
}: Pick<SectionPlan, "evens" | "chapters"> & {
  /** ED-POB-53-SRV: the chapter name as text, for a file without the chapter's heading. */
  readonly parent?: string;
}) {
  const files = new Map<
    string,
    { id: string; kind: "header" | "footer"; n: number; xml: string }
  >();
  const count = { header: 0, footer: 1 };
  const fileId = (kind: "header" | "footer", xml: string): string => {
    const known = files.get(kind + xml);
    if (known) return known.id;
    // footer1.xml is the one of the faculty's profile.
    const n = ++count[kind];
    const id = `rId${kind === "header" ? "H" : "Ft"}${n}`;
    files.set(kind + xml, { id, kind, n, xml });
    return id;
  };
  return {
    evens,
    files: () => [...files.values()],
    /**
     * The references of one section of Word. `opens`: its first page is the first of the student's
     * section, not of a landscape table inside it. `profile`: the faculty's own footer, if it has one.
     */
    references(state: DocumentSection, width: number, opens: boolean, profile: string | null) {
      const first =
        opens && (state.headers?.first !== undefined || state.footers?.first !== undefined);
      const pages = ["default", ...(first ? ["first"] : []), ...(evens ? ["even"] : [])] as const;
      const of = (kind: "header" | "footer", running: RunningPages | undefined) =>
        pages
          .map((page) => {
            const line = running?.[page as keyof RunningPages] ?? running?.default ?? {};
            const id = running ? fileId(kind, runningXml(line, width, chapters, parent)) : null;
            const target = id ?? (kind === "footer" ? profile : null);
            return target && `<w:${kind}Reference w:type="${page}" r:id="${target}"/>`;
          })
          .join("");
      return {
        xml: of("header", state.headers) + of("footer", state.footers),
        titlePage: first ? "<w:titlePg/>" : "",
      };
    },
  };
}
