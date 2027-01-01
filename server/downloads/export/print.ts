// ED-POB-161: the query of work.export-pdf-print.get. Whether the PDF has the asked pages is known
// only once it is made, so the export refuses those itself.

/** Physical pages of the PDF from 1, both ends included. */
export type PageRange = Readonly<{ from: number; to: number }>;

export type PdfPrintQuery = Readonly<{
  /** The draft mark on every page; the export never puts it on a submitted version. */
  mark: "draft" | null;
  /** In document order and apart from each other; null is every page. */
  pages: readonly PageRange[] | null;
  pagesPerSheet: 1 | 2;
  /** The comments the reader may read anyway; never another person's private notes. */
  comments: boolean;
}>;

const RANGE = "[1-9][0-9]{0,3}(?:-[1-9][0-9]{0,3})?";
export const PRINT_PAGES_PATTERN = `^${RANGE}(?:,${RANGE}){0,49}$`;
const PAGES = new RegExp(PRINT_PAGES_PATTERN, "u");

/** The asked pages, each once and in document order; a range that ends before it starts is invalid. */
function rangesOf(asked: string): readonly PageRange[] | "invalid" {
  if (!PAGES.test(asked)) return "invalid";
  const ranges = asked.split(",").map((part) => {
    const [from, to] = part.split("-").map(Number);
    return { from: from!, to: to ?? from! };
  });
  if (ranges.some(({ from, to }) => to < from)) return "invalid";
  const joined: { from: number; to: number }[] = [];
  for (const range of ranges.sort((a, b) => a.from - b.from)) {
    const last = joined.at(-1);
    if (last !== undefined && range.from <= last.to + 1) last.to = Math.max(last.to, range.to);
    else joined.push(range);
  }
  return joined;
}

/** Every parameter stands at most once and holds a value of the contract; "invalid" is a 422. */
export function printOptionsOf(query: URLSearchParams): PdfPrintQuery | "invalid" {
  const read = (name: string, allowed: readonly string[]): string | null | "invalid" => {
    const [asked, ...more] = query.getAll(name);
    if (more.length > 0) return "invalid";
    if (asked === undefined) return null;
    return allowed.includes(asked) ? asked : "invalid";
  };
  const mark = read("mark", ["draft"]);
  const perSheet = read("pagesPerSheet", ["1", "2"]);
  const comments = read("comments", ["true", "false"]);
  const [asked, ...more] = query.getAll("pages");
  const pages = asked === undefined ? null : rangesOf(asked);
  if (
    more.length > 0 ||
    mark === "invalid" ||
    perSheet === "invalid" ||
    comments === "invalid" ||
    pages === "invalid"
  )
    return "invalid";
  return {
    mark: mark === null ? null : "draft",
    pages,
    pagesPerSheet: perSheet === "2" ? 2 : 1,
    comments: comments === "true",
  };
}
