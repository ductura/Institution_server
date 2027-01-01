// ED-POB-123-SRV (docs/contracts/document-schema-v5.md §2.22): the sections of the student in ODT.
// A section is a page style of its own, with its header, footer, page numbers, orientation and
// gutter; what holds where comes from the same plan as in Word.
import {
  RUNNING_SLOTS,
  type DocumentSection,
  type PageSetup,
  type RunningLine,
  type RunningPages,
  type RunningPart,
} from "../../domain/index.ts";
import { sidesOf, textWidthOf } from "./docx.ts";
import type { SectionPlan } from "./docx-sections.ts";
import type { ExportBlock } from "./model.ts";
import { inches } from "./odt-format.ts";

const NUMBER_FORMATS = { decimal: "1", lowerRoman: "i", upperRoman: "I" } as const;

/** As in Word: a running line stands halfway in a narrow margin, otherwise 709 twips from the edge. */
const edgeOf = (margin: number) => Math.min(709, Math.round(margin / 2));

export type SectionPages = ReturnType<typeof sectionPages>;

/** The page styles of the sections. A work without sections has none and keeps its bytes. */
export function sectionPages(
  plan: SectionPlan,
  page: PageSetup,
  textParts: (text: string) => string,
) {
  const layouts = new Map<string, string>();
  const paragraphs = new Map<string, string>();
  const masters = new Map<string, string>();
  const numbers = new Map(
    [...new Set(plan.opened.values())].map((state, i): [DocumentSection, number] => [state, i + 1]),
  );

  /** One style for equal content, numbered by first use. */
  const named = (
    book: Map<string, string>,
    prefix: string,
    key: string,
    xml: (name: string) => string,
  ) => {
    const known = book.get(key);
    if (known !== undefined) return known.slice(0, known.indexOf("|"));
    const name = `${prefix}${book.size + 1}`;
    book.set(key, `${name}|${xml(name)}`);
    return name;
  };
  const xmlOf = (book: Map<string, string>) =>
    [...book.values()].map((entry) => entry.slice(entry.indexOf("|") + 1)).join("");

  const part = (p: RunningPart): string => {
    switch (p.type) {
      case "text":
        return textParts(p.text);
      case "chapter":
        return plan.chapters ? '<text:chapter text:display="name" text:outline-level="1"/>' : "";
      case "pageNumber":
        return '<text:page-number text:select-page="current"/>';
      case "pageCount":
        return "<text:page-count/>";
    }
  };

  /** A lone place is an alignment, so a long text wraps; more of them stand on tabs. */
  function runningXml(line: RunningLine, width: number): string {
    const slots = RUNNING_SLOTS.filter((slot) => line[slot]?.length);
    const text = (slot: (typeof RUNNING_SLOTS)[number]) => (line[slot] ?? []).map(part).join("");
    const stops = slots.length < 2 ? [] : slots.filter((slot) => slot !== "left");
    const align =
      slots.length === 1 ? { left: "start", center: "center", right: "end" }[slots[0]!] : "start";
    const tabs = stops
      .map(
        (slot) =>
          `<style:tab-stop style:type="${slot}" style:position="${inches(slot === "right" ? width : width / 2)}"/>`,
      )
      .join("");
    const style = named(
      paragraphs,
      "Running",
      align + tabs,
      (name) =>
        `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:margin-top="0in" fo:margin-bottom="0in" fo:line-height="100%" fo:text-align="${align}"${tabs ? `><style:tab-stops>${tabs}</style:tab-stops></style:paragraph-properties>` : "/>"}</style:style>`,
    );
    const inner =
      stops.length === 0
        ? slots.map(text).join("")
        : text("left") + stops.map((slot) => `<text:tab/>${text(slot)}`).join("");
    return `<text:p text:style-name="${style}">${inner}</text:p>`;
  }

  function layoutName(state: DocumentSection, landscape: boolean): string {
    const s = sidesOf(page);
    const gutter = state.gutter ?? 0;
    const [w, h] = landscape
      ? [page.heightTwips, page.widthTwips]
      : [page.widthTwips, page.heightTwips];
    // As in Word: a turned page is bound at its top.
    const [top, right, bottom, left] = landscape
      ? [s.left + gutter, s.top, s.right, s.bottom]
      : [s.top, s.right, s.bottom, s.left + gutter];
    // ODF puts the header between the margin and the text, so the margin gives it its own space.
    const running = (kind: "header" | "footer", pages: RunningPages | undefined, margin: number) =>
      pages === undefined
        ? { margin, xml: "" }
        : {
            margin: edgeOf(margin),
            xml: `<style:${kind}-style><style:header-footer-properties fo:min-height="${inches(margin - edgeOf(margin))}" fo:margin-${kind === "header" ? "bottom" : "top"}="0in"/></style:${kind}-style>`,
          };
    const header = running("header", state.headers, top);
    const footer = running("footer", state.footers, bottom);
    const body =
      `<style:page-layout-properties fo:page-width="${inches(w)}" fo:page-height="${inches(h)}" style:num-format="${NUMBER_FORMATS[state.pageNumbering?.format ?? "decimal"]}" style:print-orientation="${landscape ? "landscape" : "portrait"}" fo:margin-top="${inches(header.margin)}" fo:margin-bottom="${inches(footer.margin)}" fo:margin-left="${inches(left)}" fo:margin-right="${inches(right)}"/>` +
      header.xml +
      footer.xml;
    return named(
      layouts,
      "pmSection",
      body,
      (name) => `<style:page-layout style:name="${name}">${body}</style:page-layout>`,
    );
  }

  const width = (state: DocumentSection, landscape: boolean) =>
    textWidthOf(page, landscape) - (landscape ? 0 : (state.gutter ?? 0));

  function masterOf(state: DocumentSection, landscape: boolean, opens: boolean): string {
    const first =
      opens && (state.headers?.first !== undefined || state.footers?.first !== undefined);
    const base = `Section${numbers.get(state)}${landscape ? "Landscape" : ""}`;
    const name = first ? `${base}First` : base;
    if (masters.has(name)) return name;
    // The first page has a style of its own, and the usual one follows it.
    const next = first ? masterOf(state, landscape, false) : undefined;
    const content = (kind: "header" | "footer", pages: RunningPages | undefined): string => {
      if (pages === undefined) return "";
      const line = (own: RunningLine | undefined) =>
        runningXml(own ?? pages.default ?? {}, width(state, landscape));
      const element = (tag: string, xml: string) => `<style:${tag}>${xml}</style:${tag}>`;
      return first
        ? element(kind, line(pages.first))
        : element(kind, line(undefined)) +
            (pages.even ? element(`${kind}-left`, line(pages.even)) : "");
    };
    masters.set(
      name,
      `<style:master-page style:name="${name}" style:page-layout-name="${layoutName(state, landscape)}"${next ? ` style:next-style-name="${next}"` : ""}>${content("header", state.headers)}${content("footer", state.footers)}</style:master-page>`,
    );
    return name;
  }

  let state: DocumentSection | undefined;
  return {
    /**
     * The page style of the next block, in the order of the work; undefined before the first
     * section. `turned`: a landscape table or image.
     */
    place(b: ExportBlock, turned: boolean) {
      const opened = plan.opened.get(b);
      state = opened ?? state;
      if (state === undefined) return undefined;
      const landscape = turned || state.orientation === "landscape";
      const start = b.kind === "heading" ? b.section?.pageNumbering?.start : undefined;
      return {
        landscape,
        width: width(state, landscape),
        opens: opened !== undefined,
        master: masterOf(state, landscape, opened !== undefined),
        ...(start === undefined ? {} : { pageNumber: start }),
      };
    },
    styles: () => xmlOf(layouts) + xmlOf(paragraphs),
    masters: () => [...masters.values()].join(""),
  };
}
