// ED-POB-39-SRV, ED-POB-40-SRV: the forms of a cross reference (v5 §2.34) and references to
// footnotes. The bookmarks here exist only when a reference of the work needs them, so a work
// without the new fields keeps the bytes of its export.
import type { CanonicalDocumentV5, CrossReferenceNodeV5 } from "../../domain/index.ts";

/** What can be referred to: its full name, and its number when it has one apart from the name. */
export type ReferenceTarget = {
  readonly kind:
    "heading" | "appendix" | "box" | "table" | "image" | "formula" | "listing" | "footnote";
  readonly full: string;
  readonly number?: string;
  /** The number has a bookmark of its own inside that of the full name. */
  readonly apart?: true;
};

/** Words before the number in the short form and before a page; a kind left out keeps its full form. */
export type ReferenceWords = {
  readonly footnote: string;
  readonly page: string;
  readonly short: Readonly<Partial<Record<ReferenceTarget["kind"], string>>>;
};

/** A reference as it is printed: plain words, then the part a field can renew. */
export type PrintedReference = {
  readonly before?: string;
  readonly text: string;
  readonly ref?: string;
  /** The word before a page; `text` is the full form, for a writer that has no pages. */
  readonly page?: string;
  /** The number of the footnote this refers to. */
  readonly note?: number;
};

// Hidden bookmarks in ranges of their own: `_Ref<n>` of a whole name begins at 1.
const NUMBERS = 500_000;
const NOTES = 700_000;
const HEADINGS = 900_000;

/** Which targets the work refers to by the number alone, by the page, and at all. */
export function referenceUse(doc: CanonicalDocumentV5) {
  const numbers = new Set<string>();
  const pages = new Set<string>();
  const all = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    if ("type" in value && value.type === "crossReference") {
      const { targetId, form } = value as CrossReferenceNodeV5;
      all.add(targetId);
      if (form === "page") pages.add(targetId);
      else if (form !== undefined) numbers.add(targetId);
      return;
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(doc.nodes);
  return { numbers, pages, all };
}

/** Whether a reference of the work points to one of these footnotes. */
export const refersTo = (
  doc: CanonicalDocumentV5,
  notes: { readonly size: number; has(id: string): boolean },
): boolean =>
  notes.size > 0 && [...referenceUse(doc).all].some((id) => notes.has(id.toLowerCase()));

export const numberAnchor = (anchor: string): string =>
  `_Ref${NUMBERS + Number(anchor.slice("_Ref".length))}`;
export const headingAnchor = (anchor: string): string =>
  `_Ref${HEADINGS + Number(anchor.slice("_Ref".length))}`;
export const noteAnchor = (number: number): string => `_Ref${NOTES + number}`;

export function printReference(
  form: CrossReferenceNodeV5["form"],
  target: ReferenceTarget | undefined,
  anchor: string | undefined,
  words: ReferenceWords | undefined,
): PrintedReference {
  if (target === undefined) return { text: "[?]" };
  const { kind, full, number } = target;
  if (kind === "footnote") {
    const note = Number(number);
    const at = { ref: noteAnchor(note), note };
    if (form === "page" && words) return { ...at, text: full, page: words.page };
    const word =
      form === "number" ? undefined : form === "short" ? words?.short.footnote : words?.footnote;
    return { ...at, ...(word === undefined ? {} : { before: `${word} ` }), text: String(note) };
  }
  const whole = { text: full, ...(anchor === undefined ? {} : { ref: anchor }) };
  if (form === undefined || anchor === undefined) return whole;
  if (form === "page")
    return words
      ? {
          text: full,
          ref: kind === "heading" || kind === "appendix" ? headingAnchor(anchor) : anchor,
          page: words.page,
        }
      : whole;
  const word = words?.short[kind];
  if (number === undefined || (form === "short" && word === undefined)) return whole;
  return {
    ...(form === "short" ? { before: `${word} ` } : {}),
    text: number,
    ref: target.apart ? numberAnchor(anchor) : anchor,
  };
}
