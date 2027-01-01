// The citations Zotero and Mendeley leave in a DOCX (ED-POB-34-SRV): the instruction of a Word
// field (`ADDIN ZOTERO_ITEM CSL_CITATION {...}`, `ADDIN CSL_CITATION {...}`) or the tag of a
// content control (`MENDELEY_CITATION_v3_<base64>`) holds the cited records as CSL JSON.
// Everything here comes from the file and is not trusted: its length and depth are checked before
// it is parsed, an address in it is only compared as text and never opened, and the citation is
// taken only when it says exactly what document v5 can say. Otherwise the answer is null and the
// caller keeps the text Word shows, so no word of the student is lost.
import {
  type CitationLocatorKind,
  type CitationNodeV5,
  type CitedSourceV5,
  type DocumentSourceV5,
  MAX_CITATION_ALSO,
  MAX_DOCUMENT_SOURCES,
  normalizeDoi,
  parseBibliographyRecords,
  type SourceRecordDraft,
  titleKey,
  validateRichDocument,
} from "../../domain/index.ts";

import { cleanText, MENDELEY_TAG } from "./convert.ts";

/** The longest field instruction or tag that is read, in UTF-16 units. */
export const MAX_CITATION_CODE_LENGTH = 256 * 1024;
/** The deepest JSON that is parsed; a citation of either program needs about seven levels. */
export const MAX_CITATION_JSON_DEPTH = 16;
/** More addresses of one record, or a longer one, are not looked at. */
const MAX_URIS = 10;
const MAX_URI_LENGTH = 2048;

const FIELD = /^\s*ADDIN\s+(?:ZOTERO_ITEM\s+)?CSL_CITATION\s+(?=\{)/u;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;
/** Markup of the citation processor inside a prefix or a suffix, which document v5 cannot show. */
const MARKUP = /<\/?[a-z]/iu;
const LOCATOR_KINDS: ReadonlyMap<string, CitationLocatorKind> = new Map([
  ["page", "page"],
  ["chapter", "chapter"],
  ["article", "article"],
  ["article-locator", "article"],
  ["paragraph", "paragraph"],
  ["point", "point"],
]);
/** Valid ids that only stand in while a citation is checked; never in the content. */
const CHECK_ID = "00000000-0000-4000-8000-000000000000";

type Json = { readonly [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const own = (object: Json, key: string): unknown =>
  Object.hasOwn(object, key) ? object[key] : undefined;
const objectAt = (object: Json, key: string): Json => {
  const value = own(object, key);
  return isObject(value) ? value : {};
};
const isOn = (value: unknown) => value === true || value === 1;
const tidy = (text: string) => cleanText(text).replace(/\s+/gu, " ").trim();

/** Whether brackets outside strings nest no deeper than the bound; one pass, nothing is built. */
function isShallow(json: string): boolean {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < json.length; i += 1) {
    const char = json[i];
    if (quoted) {
      if (char === "\\") i += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{" || char === "[") {
      depth += 1;
      if (depth > MAX_CITATION_JSON_DEPTH) return false;
    } else if (char === "}" || char === "]") depth -= 1;
  }
  return true;
}

/** The JSON text of a field instruction or a tag, or null when it is no citation. */
function jsonOf(code: string): string | null {
  if (code.length > MAX_CITATION_CODE_LENGTH) return null;
  if (code.startsWith(MENDELEY_TAG)) {
    const base64 = code.slice(MENDELEY_TAG.length);
    if (!BASE64.test(base64)) return null;
    const bytes = Buffer.from(base64, "base64");
    const text = bytes.toString("utf8");
    return Buffer.from(text, "utf8").equals(bytes) ? text : null;
  }
  const field = FIELD.exec(code);
  return field === null ? null : code.slice(field[0].length).trim();
}

function parse(code: string): Json | null {
  const json = jsonOf(code);
  if (json === null || !isShallow(json)) return null;
  try {
    const value: unknown = JSON.parse(json);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Whether the student may have changed the words of the citation by hand: the program says so, the
 * text in the document is no longer the one it wrote, or the record does not say what it wrote.
 * Those words stay as text.
 */
function isEdited(citation: Json, shown: string): boolean {
  const properties = objectAt(citation, "properties");
  const mendeley = objectAt(citation, "mendeley");
  const manual = objectAt(citation, "manualOverride");
  if (
    isOn(own(properties, "dontUpdate")) ||
    (own(properties, "custom") ?? null) !== null ||
    (own(mendeley, "manualFormatting") ?? null) !== null ||
    isOn(own(manual, "isManuallyOverridden"))
  )
    return true;
  const written = [
    own(properties, "plainCitation"),
    own(mendeley, "plainTextFormattedCitation"),
    own(manual, "citeprocText"),
  ].find((text) => typeof text === "string" && text !== "");
  return typeof written !== "string" || tidy(written) !== tidy(shown);
}

/** Whether the author stands in the sentence or alone, which document v5 cannot show. */
const namesAuthor = (how: Json): boolean => {
  const mode = own(how, "mode") ?? own(how, "displayAs");
  return (
    isOn(own(how, "author-only")) ||
    isOn(own(how, "composite")) ||
    mode === "author-only" ||
    mode === "composite"
  );
};

type Cited = {
  readonly draft: SourceRecordDraft;
  /** The names that make two records surely the same: its addresses, and its DOI with its title. */
  readonly names: readonly string[];
  /** Everything the file says of the record, also what the draft has no field for. */
  readonly print: string;
};
type Shown = Omit<CitedSourceV5, "sourceId">;

/** How one source is shown, or null when document v5 cannot show it so. */
function shownOf(item: Json): Shown | null {
  if (namesAuthor(item)) return null;
  const shown: Shown = {};
  const locator = own(item, "locator");
  if (typeof locator === "string" || typeof locator === "number") {
    const text = tidy(String(locator));
    if (text !== "") {
      const label = own(item, "label") ?? "page";
      const kind = typeof label === "string" ? LOCATOR_KINDS.get(label) : undefined;
      // A volume or a line shown as a page would point the reader to the wrong place.
      if (kind === undefined) return null;
      shown.locator = text;
      shown.locatorKind = kind;
    }
  } else if ((locator ?? null) !== null) return null;
  for (const field of ["prefix", "suffix"] as const) {
    const value = own(item, field) ?? "";
    if (typeof value !== "string" || MARKUP.test(value)) return null;
    const text = tidy(value);
    if (text !== "") shown[field] = text;
  }
  if (isOn(own(item, "suppress-author"))) shown.suppressAuthor = true;
  return shown;
}

function recordOf(item: Json): Cited | null {
  const data = own(item, "itemData");
  if (!isObject(data)) return null;
  const read = parseBibliographyRecords("csl-json", JSON.stringify([data]));
  const entry = read.ok ? read.entries[0] : undefined;
  if (entry === undefined) return null;
  const uris = [own(item, "uris"), own(item, "uri")]
    .flatMap((list) => (Array.isArray(list) ? list.slice(0, MAX_URIS) : []))
    .filter((uri): uri is string => typeof uri === "string" && uri.length <= MAX_URI_LENGTH);
  const { draft } = entry;
  const doi = normalizeDoi(draft.doi);
  // A chapter may carry the DOI of its book, so the DOI joins two records only under one title.
  const names = doi === null ? uris : [...uris, JSON.stringify([doi, titleKey(draft.title)])];
  const fields = Object.entries(data).filter(([key]) => key !== "id");
  return { draft, names, print: JSON.stringify([fields, uris]) };
}

export type CitationReader = {
  /** The citation of a field instruction or tag whose text in the document is `shown`, or null. */
  cite(code: string, shown: string): CitationNodeV5 | null;
  /** The cited records, each once, in the order they are first cited. */
  readonly sources: DocumentSourceV5[];
};

/**
 * Reads the citations of one document. `sourceId` names a record and must give the same id for the
 * same record, so a file read again gives the same sources. `charge` counts their bytes.
 */
export function createCitationReader(
  sourceId: (record: string) => string,
  charge: (source: DocumentSourceV5) => void,
): CitationReader {
  const sources: DocumentSourceV5[] = [];
  const byName = new Map<string, string>();
  const ids = new Set<string>();

  return {
    sources,
    cite(code, shown) {
      const citation = parse(code);
      if (citation === null || isEdited(citation, shown)) return null;
      if (namesAuthor(citation) || namesAuthor(objectAt(citation, "properties"))) return null;
      const items = own(citation, "citationItems");
      if (!Array.isArray(items) || items.length === 0 || items.length > 1 + MAX_CITATION_ALSO)
        return null;

      // Nothing is kept until the whole citation stands: a refused one leaves no source behind.
      const added: DocumentSourceV5[] = [];
      const addedNames = new Map<string, string>();
      const cited: CitedSourceV5[] = [];
      for (const item of items as unknown[]) {
        if (!isObject(item)) return null;
        const how = shownOf(item);
        const record = recordOf(item);
        if (how === null || record === null) return null;
        const { draft, names, print } = record;
        const known = names
          .map((name) => byName.get(name) ?? addedNames.get(name))
          .find((id) => id !== undefined);
        // Two issues of one column may look alike here and still be 2019a and 2019b in the text, so
        // a record that differs in anything the file says stays a source of its own.
        const id = known ?? sourceId(print);
        if (!ids.has(id) && !added.some((source) => source.id === id))
          added.push({ ...draft, id } as DocumentSourceV5);
        for (const name of names) if (!byName.has(name)) addedNames.set(name, id);
        cited.push({ sourceId: id as CitedSourceV5["sourceId"], ...how });
      }
      if (sources.length + added.length > MAX_DOCUMENT_SOURCES) return null;
      const [first, ...also] = cited;
      const node = { type: "citation", ...first, ...(also.length === 0 ? {} : { also }) };
      // The document's own rules decide, so a citation can never make the whole import fail.
      const checked = validateRichDocument(
        {
          schemaVersion: 5,
          nodes: [{ type: "paragraph", id: CHECK_ID, children: [node] }],
          sources: added,
        },
        5,
      );
      if (!checked.ok) return null;
      for (const source of added) {
        charge(source);
        sources.push(source);
        ids.add(source.id);
      }
      for (const [name, id] of addedNames) byName.set(name, id);
      return node as CitationNodeV5;
    },
  };
}
