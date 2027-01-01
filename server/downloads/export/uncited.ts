// ED-POB-106: the sources nothing cites that the student lists in the exported literature all the
// same, as the query `uncited` of the Word and the PDF that list them names them: "all" or ids.
import {
  validateVersionedDocument,
  type ExportCitations,
  type PrintedStyleId,
  type UncitedSources,
} from "../../domain/index.ts";

export type { UncitedSources };

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const IDS = new RegExp(`^${ID}(?:,${ID}){0,99}$`, "u");

/** The parameter stands exactly once; "invalid" is a 422. */
export function uncitedOf(query: URLSearchParams): UncitedSources | "invalid" {
  const [asked, ...more] = query.getAll("uncited");
  if (asked === undefined || more.length > 0) return "invalid";
  if (asked === "all") return "all";
  return IDS.test(asked) ? asked.split(",") : "invalid";
}

/** ED-POB-115: the query `highlights`: "none" drops the marker colors, "keep" or nothing keeps them. */
export function highlightsOf(query: URLSearchParams): "none" | undefined | "invalid" {
  const [asked, ...more] = query.getAll("highlights");
  if (more.length > 0) return "invalid";
  if (asked === undefined || asked === "keep") return undefined;
  return asked === "none" ? "none" : "invalid";
}

/** The citations of the work in its style, with the sources the student added to the literature. */
export function styledCitations(
  style: PrintedStyleId,
  uncited: UncitedSources | undefined,
  spec?: string,
): ExportCitations {
  return {
    kind: "styled",
    style,
    ...(uncited === undefined ? {} : { uncited }),
    ...(spec === undefined ? {} : { spec }),
  };
}

/**
 * ED-POB-106: whether the stored text has every source the student lists by id. A text the export
 * cannot read is left to the export, which says so itself.
 */
export function hasListedSources(body: string, uncited: UncitedSources | undefined): boolean {
  if (uncited === undefined || uncited === "all") return true;
  let stored: unknown;
  try {
    stored = JSON.parse(body);
  } catch {
    return true;
  }
  const checked = validateVersionedDocument(stored);
  if (!checked.ok) return true;
  const known = new Set(
    "sources" in checked.doc ? checked.doc.sources.map(({ id }) => String(id)) : [],
  );
  return uncited.every((id) => known.has(id));
}
