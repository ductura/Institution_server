// SRV-PDF-CITAC: the rules of an annotation on the PDF of a source (a marked
// passage: the page, optionally the paragraph on that page and the range of
// the page's text layer, the marked text and an optional note). Pure checks,
// no I/O. The database repeats every bound
// (db/main/migrations/20261222190000_source_annotation.sql).
import type { Result } from "../index.ts";

/** Bounds shared by the contract, this check and the table's CHECKs. */
export const SOURCE_ANNOTATION_LIMITS = Object.freeze({
  page: 100_000,
  paragraph: 10_000,
  textEnd: 10_000_000,
  text: 4_000,
  perSource: 500,
});

export type SourceAnnotationInput = {
  readonly page?: number;
  readonly paragraph?: number | null;
  readonly textStart?: number | null;
  readonly textEnd?: number | null;
  readonly quote?: string;
  readonly note?: string | null;
};

const INVALID = { code: "SOURCE_ANNOTATION_INVALID", messageKey: "errors.invalidInput" } as const;
const KEYS: ReadonlySet<string> = new Set([
  "page",
  "paragraph",
  "textStart",
  "textEnd",
  "quote",
  "note",
]);
const VISIBLE = /[^ \t\r\n]/u;

const isCount = (value: unknown, min: number, max: number): boolean =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

const isText = (value: unknown): boolean =>
  typeof value === "string" &&
  VISIBLE.test(value) &&
  [...value].length <= SOURCE_ANNOTATION_LIMITS.text;

/**
 * Checks a new annotation (POST) or a change (PATCH). A new annotation needs
 * the page and the marked text; neither is ever null. The range comes whole:
 * a new annotation has both ends or none, and a change that names one end
 * names the other too, with the start before the end.
 */
export function checkSourceAnnotationInput(
  method: "POST" | "PATCH",
  input: unknown,
): Result<SourceAnnotationInput> {
  const refuse = { ok: false, error: INVALID } as const;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return refuse;
  const fields = input as Record<string, unknown>;
  const keys = Object.keys(fields);
  if (keys.length === 0 || keys.some((key) => !KEYS.has(key))) return refuse;
  if (method === "POST" && (!("page" in fields) || !("quote" in fields))) return refuse;
  const { page, paragraph, textStart, textEnd, quote, note } = fields;
  const { page: maxPage, paragraph: maxParagraph, textEnd: maxEnd } = SOURCE_ANNOTATION_LIMITS;
  if ("page" in fields && !isCount(page, 1, maxPage)) return refuse;
  if ("quote" in fields && !isText(quote)) return refuse;
  if (paragraph != null && !isCount(paragraph, 1, maxParagraph)) return refuse;
  if (note != null && !isText(note)) return refuse;
  if ("textStart" in fields !== "textEnd" in fields) return refuse;
  if ((textStart == null) !== (textEnd == null)) return refuse;
  if (textStart != null) {
    if (!isCount(textStart, 0, maxEnd - 1) || !isCount(textEnd, 1, maxEnd)) return refuse;
    if ((textStart as number) >= (textEnd as number)) return refuse;
  }
  return { ok: true, value: fields as SourceAnnotationInput };
}
