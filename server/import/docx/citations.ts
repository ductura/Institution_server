// The citations Zotero and Mendeley leave in a DOCX (ED-POB-34-SRV): the instruction of a Word
// field (`ADDIN ZOTERO_ITEM CSL_CITATION {...}`, `ADDIN CSL_CITATION {...}`) or the tag of a
// content control (`MENDELEY_CITATION_v3_<base64>`) holds the cited records as CSL JSON.
// Everything here comes from the file and is not trusted: its length and depth are checked before
// it is parsed, an address in it is only compared as text and never opened, and the citation is
// taken only when it says exactly what document v5 can say. Otherwise the answer is null and the
// caller keeps the text Word shows, so no word of the student is lost.
import {
  canonicalizeJcs,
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
 * Whether the student changed the words of the citation by hand: the program says so, or the text
 * in the document is no longer the one it wrote. Those words stay as text.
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
  return typeof written === "string" && tidy(written) !== tidy(shown);
}

type Cited = { readonly draft: SourceRecordDraft; readonly uris: readonly string[] };
type Shown = Omit<CitedSourceV5, "sourceId">;

/** How one source is shown, or null when document v5 cannot show it so. */
function shownOf(item: Json): Shown | null {
  if (isOn(own(item, "author-only"))) return null;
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
  return { draft: entry.draft, uris };
}

/** The same work by its title only when its type, year and first author agree too. */
function workKey(draft: SourceRecordDraft): string | null {
  const title = titleKey(draft.title);
  const [author] = draft.authors ?? [];
  if (title === "" || draft.year === undefined || author === undefined) return null;
  const name = titleKey(author.kind === "person" ? author.family : author.name);
  return JSON.stringify([draft.type, draft.year, name, title]);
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
  const byId = new Set<string>();
  const byUri = new Map<string, string>();
  const byDoi = new Map<string, string>();
  const byWork = new Map<string, { readonly id: string; readonly doi: string | null }>();

  return {
    sources,
    cite(code, shown) {
      const citation = parse(code);
      if (citation === null || isEdited(citation, shown)) return null;
      const items = own(citation, "citationItems");
      if (!Array.isArray(items) || items.length === 0 || items.length > 1 + MAX_CITATION_ALSO)
        return null;

      // Nothing is kept until the whole citation stands: a refused one leaves no source behind.
      const added: DocumentSourceV5[] = [];
      const keys: (() => void)[] = [];
      const pending = new Map<string, string>();
      const cited: CitedSourceV5[] = [];
      for (const item of items as unknown[]) {
        if (!isObject(item)) return null;
        const how = shownOf(item);
        const record = recordOf(item);
        if (how === null || record === null) return null;
        const { draft, uris } = record;
        const doi = normalizeDoi(draft.doi);
        const work = workKey(draft);
        const sameWork = work === null ? undefined : byWork.get(work);
        const fresh = sourceId(canonicalizeJcs(draft));
        const id =
          uris.map((uri) => byUri.get(uri) ?? pending.get(uri)).find((known) => known) ??
          (doi === null ? undefined : (byDoi.get(doi) ?? pending.get(doi))) ??
          // Two different DOIs are two works, however alike their titles are.
          (sameWork !== undefined && (doi === null || sameWork.doi === null)
            ? sameWork.id
            : undefined) ??
          fresh;
        if (id === fresh && !byId.has(id) && !added.some((source) => source.id === id))
          added.push({ ...draft, id } as DocumentSourceV5);
        for (const uri of uris) pending.set(uri, id);
        if (doi !== null) pending.set(doi, id);
        keys.push(() => {
          for (const uri of uris) if (!byUri.has(uri)) byUri.set(uri, id);
          if (doi !== null && !byDoi.has(doi)) byDoi.set(doi, id);
          if (work !== null && !byWork.has(work)) byWork.set(work, { id, doi });
        });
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
        byId.add(source.id);
      }
      for (const keep of keys) keep();
      return node as CitationNodeV5;
    },
  };
}
