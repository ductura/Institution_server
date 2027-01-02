/**
 * Validation of the `sources` of a document v2
 * (docs/contracts/document-schema-v2.md §1 and §2), and of a document v5
 * (document-schema-v5.md §2.12), where a source may lack a field its type asks
 * for and has more optional fields. v2 to v4 keep the rules of v2.
 *
 * Same rules as the node validator: nothing is trusted, unknown fields are
 * refused, nothing is trimmed or repaired, every error is collected, and the
 * result is a fresh copy built only from known fields. The order of `sources`
 * is part of the hash, so it is kept and never sorted.
 *
 * Only a type import from `./validate`, so there is no import cycle at run
 * time: `checkUnknownFields` lives here and the node validator imports it.
 */

import { isAllowedTrimmedText } from "./forbidden.ts";
import {
  DOCUMENT_SCHEMA_VERSION_V5,
  MAX_DOCUMENT_SOURCES,
  MAX_SOURCE_AUTHORS,
  MAX_SOURCE_DOI_LENGTH,
  MAX_SOURCE_EDITORS,
  MAX_SOURCE_URL_LENGTH,
  SOURCE_TEXT_FIELD_MAX_V5,
  SOURCE_TYPES,
  SOURCE_FIELDS_NOT_WRITTEN,
  SOURCE_TYPES_NOT_WRITTEN,
  SOURCE_TYPES_V5,
  THESIS_KINDS,
  isSourceId,
  type DocumentSource,
  type DocumentSourceV5,
  type SourceAuthor,
  type SourceId,
  type SourcePerson,
  type SourceType,
  type SourceTypeV5,
} from "./schema.ts";
import type { ValidationError, ValidationErrorCode } from "./validate.ts";
import { isPlainObject } from "../json/index.ts";

export function checkUnknownFields(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  errors: ValidationError[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      errors.push({ path: `${path}.${key}`, code: "UNKNOWN_FIELD" });
    }
  }
}

type TextField = keyof typeof SOURCE_TEXT_FIELD_MAX_V5;

const COMMON_REQUIRED = ["id", "type", "authors", "year", "title"] as const;

/** Required and optional fields of each type, beyond the common ones (§2.1). */
const TYPE_FIELDS: Readonly<
  Record<SourceType, { required: readonly string[]; optional: readonly string[] }>
> = {
  book: { required: ["place", "publisher"], optional: [] },
  article: { required: ["journal"], optional: ["volume", "issue", "pages"] },
  chapter: { required: ["editors", "bookTitle", "place", "publisher"], optional: ["pages"] },
  web: { required: ["url", "accessed"], optional: [] },
};

/**
 * The types only v5 has (v5 §2.12.1): `complete` are the fields a complete source has besides
 * `title`, authors and year among them only where the type asks for them.
 */
const ADDED_TYPE_FIELDS: Readonly<
  Record<
    Exclude<SourceTypeV5, SourceType>,
    { complete: readonly string[]; optional: readonly string[] }
  >
> = {
  thesis: { complete: ["authors", "year", "institution"], optional: ["place", "thesisKind"] },
  legislation: { complete: ["gazette"], optional: ["gazetteIssue", "celex", "eli"] },
  caseLaw: { complete: ["court", "caseNumber", "decisionDate"], optional: ["ecli"] },
  archival: { complete: [], optional: ["archive", "collection", "signature"] },
  standard: { complete: ["standardNumber"], optional: ["publisher"] },
  patent: { complete: [], optional: ["patentNumber", "office"] },
  dataset: { complete: [], optional: ["repository", "version"] },
  software: { complete: [], optional: ["publisher", "version"] },
  interview: { complete: [], optional: ["interviewer", "interviewDate"] },
  artwork: { complete: [], optional: ["medium", "holder"] },
  audiovisual: { complete: [], optional: ["medium", "publisher", "duration"] },
};

const SOURCE_FIELDS: ReadonlyMap<SourceType, ReadonlySet<string>> = new Map(
  SOURCE_TYPES.map((type) => [
    type,
    new Set([...COMMON_REQUIRED, ...TYPE_FIELDS[type].required, ...TYPE_FIELDS[type].optional]),
  ]),
);

/** What every source of v5 must have; the rest of its type's fields may be absent (v5 §2.12). */
export const SOURCE_REQUIRED_V5 = ["id", "type", "title"] as const;
/** The optional fields of every source of v5, whatever its type. */
export const SOURCE_COMMON_OPTIONAL_V5 = [
  "accessed",
  "doi",
  "edition",
  "isbn",
  "pages",
  "series",
  "translator",
] as const;

const SOURCE_FIELDS_V5: ReadonlyMap<SourceTypeV5, ReadonlySet<string>> = new Map(
  SOURCE_TYPES_V5.map((type) => {
    const own = isSourceType(type)
      ? [...SOURCE_FIELDS.get(type)!]
      : [
          ...COMMON_REQUIRED,
          ...ADDED_TYPE_FIELDS[type].complete,
          ...ADDED_TYPE_FIELDS[type].optional,
          "url",
        ];
    const added = own.includes("url") ? ["archiveUrl"] : [];
    return [type, new Set([...own, ...added, ...SOURCE_COMMON_OPTIONAL_V5])];
  }),
);

/** The fields a complete source of the type has, in the order of the contract. */
export function completeSourceFields(type: SourceTypeV5): readonly string[] {
  if (isSourceType(type)) return ["authors", "year", "title", ...TYPE_FIELDS[type].required];
  const { complete } = ADDED_TYPE_FIELDS[type];
  const named = complete.filter((field) => field === "authors" || field === "year");
  return [...named, "title", ...complete.slice(named.length)];
}

/**
 * The fields a complete source of its type has and this one lacks, in the
 * order of the contract; empty for a complete source, so for every source of
 * v2 to v4. The mark "incomplete" is always derived from this, never stored.
 */
export function missingSourceFields(source: {
  readonly type: SourceTypeV5;
  readonly [field: string]: unknown;
}): string[] {
  return completeSourceFields(source.type).filter((field) => source[field] === undefined);
}

/** Whether a new state of a work may hold the source (`SOURCE_TYPES_NOT_WRITTEN`). */
export function isWrittenSourceType(type: SourceTypeV5): boolean {
  return !SOURCE_TYPES_NOT_WRITTEN.includes(type);
}

/** Whether a source, checked or not, has a field no new state may hold (`SOURCE_FIELDS_NOT_WRITTEN`). */
export function hasUnwrittenSourceField(source: object): boolean {
  return SOURCE_FIELDS_NOT_WRITTEN.some((field) => Object.hasOwn(source, field));
}

/** Whether every source of a valid document may be in a new state of a work. */
export function holdsOnlyWrittenSources(document: {
  readonly schemaVersion: number;
  readonly sources?: readonly { readonly type: SourceTypeV5 }[];
}): boolean {
  return (document.sources ?? []).every(
    (source) => isWrittenSourceType(source.type) && !hasUnwrittenSourceField(source),
  );
}

const COMMON_FIELDS: ReadonlySet<string> = new Set(COMMON_REQUIRED);
const SOURCE_RECORD_TEXT_FIELDS: readonly TextField[] = [
  "title",
  "journal",
  "volume",
  "issue",
  "pages",
  "bookTitle",
  "place",
  "publisher",
  "edition",
  "series",
  "institution",
  "gazette",
  "gazetteIssue",
  "court",
  "caseNumber",
  "archive",
  "collection",
  "signature",
  "standardNumber",
  "patentNumber",
  "office",
  "repository",
  "version",
  "medium",
  "holder",
  "duration",
];

const PERSON_FIELDS = new Set(["kind", "family", "given"]);
const ORGANIZATION_FIELDS = new Set(["kind", "name", "acronym"]);

/** 1 to 2048 printable ASCII characters, `http://` or `https://` first (§2.1). */
const URL_PATTERN = /^https?:\/\/[\x21-\x7e]*$/;
/**
 * `https://`, a lowercase host name with a dot and no user, port or IP address, then nothing or a
 * path (v5 §2.12). Only the spelling is checked: the server never opens the address.
 */
const ARCHIVE_URL_PATTERN =
  /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])(?:\/[\x21-\x7e]*)?$/;
const ACCESSED_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** One of the four types every version has. */
export function isSourceType(value: unknown): value is SourceType {
  return typeof value === "string" && (SOURCE_TYPES as readonly string[]).includes(value);
}

function isSourceTypeV5(value: unknown): value is SourceTypeV5 {
  return typeof value === "string" && (SOURCE_TYPES_V5 as readonly string[]).includes(value);
}

/** The fields of an added type with a spelling of their own (v5 §2.12.1). */
const SPELLED_FIELDS: Readonly<Record<string, (value: string) => boolean>> = {
  thesisKind: (value) => (THESIS_KINDS as readonly string[]).includes(value),
  celex: (value) => /^(?:[0-9]|C|E)[0-9]{4}[A-Z/][0-9A-Z()/-]{0,30}$/u.test(value),
  eli: (value) =>
    value.length <= MAX_SOURCE_URL_LENGTH &&
    /^(?:https?:\/\/[\x21-\x7e]+?)?\/eli\/[\x21-\x7e]+$/u.test(value),
  ecli: (value) => /^ECLI:[A-Z]{2}:[A-Z][A-Z0-9]{0,6}:[0-9]{4}:[A-Z0-9.]{1,25}$/u.test(value),
};

function isSourceYear(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1000 && value <= 9999;
}

function isSourceUrl(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= MAX_SOURCE_URL_LENGTH && URL_PATTERN.test(value)
  );
}

function isArchiveUrl(value: unknown): value is string {
  return isSourceUrl(value) && ARCHIVE_URL_PATTERN.test(value);
}

/**
 * A calendar date, checked exactly as `formatAccessed` in
 * `src/domain/citation/format.ts` checks it, without its `trim`: a value the
 * validator accepts never makes the formatter throw.
 */
function isAccessedDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = ACCESSED_PATTERN.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!));
  return date.getUTCMonth() === +match[2]! - 1 && date.getUTCDate() === +match[3]!;
}

const DOI = /^10\.[0-9]{4,9}\/[\x21-\x7e]+$/u;
const ISBN = /^(?:[0-9]{9}[0-9X]|97[89][0-9]{10})$/u;

/** A DOI in its one spelling: lowercase, printable ASCII, at most 300. */
export function isSourceDoi(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_SOURCE_DOI_LENGTH &&
    DOI.test(value) &&
    value === value.toLowerCase()
  );
}

/** An ISBN-10 or ISBN-13 as its digits, with a valid check digit. */
export function isSourceIsbn(value: unknown): value is string {
  if (typeof value !== "string" || !ISBN.test(value)) return false;
  const digits = [...value].map((c) => (c === "X" ? 10 : Number(c)));
  if (digits.length === 10) return digits.reduce((sum, d, i) => sum + d * (10 - i), 0) % 11 === 0;
  return digits.reduce((sum, d, i) => sum + d * (i % 2 === 0 ? 1 : 3), 0) % 10 === 0;
}

/**
 * Validates `value`, the `sources` of a document of `version` (`undefined`
 * when the key is absent). Errors go to `errors`; the copy is meaningful only
 * when none were added.
 */
export function validateSources(
  value: unknown,
  errors: ValidationError[],
  version?: 2 | 3 | 4,
): DocumentSource[];
export function validateSources(
  value: unknown,
  errors: ValidationError[],
  version: 1 | 2 | 3 | 4 | 5,
): DocumentSourceV5[];
export function validateSources(
  value: unknown,
  errors: ValidationError[],
  version: number = 2,
): DocumentSourceV5[] {
  if (!Array.isArray(value)) {
    errors.push({ path: "$.sources", code: "SOURCES_NOT_ARRAY" });
    return [];
  }
  if (value.length > MAX_DOCUMENT_SOURCES) {
    errors.push({ path: "$.sources", code: "SOURCES_TOO_MANY" });
  }

  const seenIds = new Set<string>();
  const sources: DocumentSourceV5[] = [];
  // Array.from turns holes into `undefined`, so a sparse array is refused.
  Array.from(value).forEach((raw, index) => {
    const source = validateSource(raw, `$.sources[${index}]`, seenIds, errors, version);
    if (source) sources.push(source);
  });
  return sources;
}

function validateSource(
  raw: unknown,
  path: string,
  seenIds: Set<string>,
  errors: ValidationError[],
  version: number,
): DocumentSourceV5 | null {
  const v5 = version === DOCUMENT_SCHEMA_VERSION_V5;
  const fieldsOf: ReadonlyMap<SourceTypeV5, ReadonlySet<string>> = v5
    ? SOURCE_FIELDS_V5
    : SOURCE_FIELDS;
  if (!isPlainObject(raw)) {
    errors.push({ path, code: "SOURCE_NOT_OBJECT" });
    return null;
  }

  const start = errors.length;
  const type = raw.type;
  const isKnownType: (value: unknown) => value is SourceTypeV5 = v5 ? isSourceTypeV5 : isSourceType;
  let required: readonly string[] = v5 ? SOURCE_REQUIRED_V5 : COMMON_REQUIRED;
  if (!Object.hasOwn(raw, "type")) {
    errors.push({ path: `${path}.type`, code: "SOURCE_FIELD_MISSING" });
  } else if (!isKnownType(type)) {
    // The field set depends on the type, so with no known type only the
    // common fields are checked and no field is reported as unknown.
    errors.push({ path: `${path}.type`, code: "SOURCE_TYPE_INVALID" });
  } else {
    checkUnknownFields(raw, fieldsOf.get(type)!, path, errors);
    if (!v5 && isSourceType(type)) required = [...COMMON_REQUIRED, ...TYPE_FIELDS[type].required];
  }

  for (const field of required) {
    if (field !== "type" && !Object.hasOwn(raw, field)) {
      errors.push({ path: `${path}.${field}`, code: "SOURCE_FIELD_MISSING" });
    }
  }
  const has = (field: string) => Object.hasOwn(raw, field);

  let id: SourceId | null = null;
  if (has("id")) {
    if (!isSourceId(raw.id)) {
      errors.push({ path: `${path}.id`, code: "SOURCE_ID_INVALID" });
    } else if (seenIds.has(raw.id)) {
      errors.push({ path: `${path}.id`, code: "SOURCE_ID_DUPLICATE" });
    } else {
      seenIds.add(raw.id);
      id = raw.id;
    }
  }

  if (has("year") && !isSourceYear(raw.year)) {
    errors.push({ path: `${path}.year`, code: "SOURCE_YEAR_INVALID" });
  }

  // Text fields of the source itself; those of a person or an organization
  // are checked with the author. A field of another type is UNKNOWN_FIELD only.
  const fields: ReadonlySet<string> = isKnownType(type) ? fieldsOf.get(type)! : COMMON_FIELDS;
  for (const field of SOURCE_RECORD_TEXT_FIELDS) {
    if (fields.has(field) && has(field)) {
      checkText(raw[field], field, `${path}.${field}`, errors);
    }
  }

  const authors = has("authors") ? validateAuthors(raw.authors, `${path}.authors`, errors) : null;

  let editors: SourcePerson[] | null = null;
  if (type === "chapter" && has("editors")) {
    editors = validateEditors(raw.editors, `${path}.editors`, errors);
  }
  if (fields.has("url") && has("url") && !isSourceUrl(raw.url)) {
    errors.push({ path: `${path}.url`, code: "SOURCE_URL_INVALID" });
  }
  if (fields.has("archiveUrl") && has("archiveUrl") && !isArchiveUrl(raw.archiveUrl)) {
    errors.push({ path: `${path}.archiveUrl`, code: "SOURCE_ARCHIVE_URL_INVALID" });
  }
  if (fields.has("accessed") && has("accessed") && !isAccessedDate(raw.accessed)) {
    errors.push({ path: `${path}.accessed`, code: "SOURCE_ACCESSED_INVALID" });
  }
  for (const field of ["decisionDate", "interviewDate"]) {
    if (fields.has(field) && has(field) && !isAccessedDate(raw[field])) {
      errors.push({ path: `${path}.${field}`, code: "SOURCE_DATE_INVALID" });
    }
  }
  for (const [field, spelled] of Object.entries(SPELLED_FIELDS)) {
    const value = raw[field];
    if (fields.has(field) && has(field) && !(typeof value === "string" && spelled(value))) {
      errors.push({ path: `${path}.${field}`, code: "SOURCE_FIELD_INVALID" });
    }
  }
  let interviewer: SourcePerson[] | null = null;
  if (fields.has("interviewer") && has("interviewer")) {
    interviewer = validateEditors(
      raw.interviewer,
      `${path}.interviewer`,
      errors,
      "SOURCE_INTERVIEWER_INVALID",
    );
  }
  let translator: SourcePerson[] | null = null;
  if (v5 && isKnownType(type)) {
    if (has("doi") && !isSourceDoi(raw.doi)) {
      errors.push({ path: `${path}.doi`, code: "SOURCE_DOI_INVALID" });
    }
    if (has("isbn") && !isSourceIsbn(raw.isbn)) {
      errors.push({ path: `${path}.isbn`, code: "SOURCE_ISBN_INVALID" });
    }
    if (has("translator")) {
      translator = validateEditors(
        raw.translator,
        `${path}.translator`,
        errors,
        "SOURCE_TRANSLATOR_INVALID",
      );
    }
  }

  if (errors.length > start || id === null || !isKnownType(type)) return null;
  if (v5) return copySourceV5(raw, fields, { id, type, authors, editors, translator, interviewer });
  return authors === null || !isSourceType(type)
    ? null
    : copySource(raw, type, id, authors, editors);
}

function checkText(
  value: unknown,
  field: TextField,
  path: string,
  errors: ValidationError[],
): boolean {
  if (isAllowedTrimmedText(value, SOURCE_TEXT_FIELD_MAX_V5[field])) return true;
  errors.push({ path, code: "SOURCE_FIELD_INVALID" });
  return false;
}

/** Called only when the source has no error, so every field is valid. */
function copySource(
  raw: Record<string, unknown>,
  type: SourceType,
  id: SourceId,
  authors: SourceAuthor[],
  editors: SourcePerson[] | null,
): DocumentSource {
  const base = { id, authors, year: raw.year as number, title: raw.title as string };
  const text = (field: string) => raw[field] as string;
  const optional = (field: string) => (Object.hasOwn(raw, field) ? { [field]: text(field) } : {});
  switch (type) {
    case "book":
      return { ...base, type, place: text("place"), publisher: text("publisher") };
    case "article":
      return {
        ...base,
        type,
        journal: text("journal"),
        ...optional("volume"),
        ...optional("issue"),
        ...optional("pages"),
      };
    case "chapter":
      return {
        ...base,
        type,
        editors: editors!,
        bookTitle: text("bookTitle"),
        place: text("place"),
        publisher: text("publisher"),
        ...optional("pages"),
      };
    case "web":
      return { ...base, type, url: text("url"), accessed: text("accessed") };
  }
}

/** The fields of v5 that are there and no other; called, as `copySource`, only without errors. */
function copySourceV5(
  raw: Record<string, unknown>,
  fields: ReadonlySet<string>,
  read: { id: SourceId; type: SourceTypeV5 } & Record<
    "authors" | "editors" | "translator" | "interviewer",
    unknown[] | null
  >,
): DocumentSourceV5 {
  const copy: Record<string, unknown> = {};
  for (const field of fields) {
    if (Object.hasOwn(raw, field)) copy[field] = raw[field];
  }
  for (const [field, value] of Object.entries(read)) {
    if (value !== null) copy[field] = value;
  }
  return copy as DocumentSourceV5;
}

/** `authors` (§2.2): 1 to 50 persons or organizations. */
function validateAuthors(
  value: unknown,
  path: string,
  errors: ValidationError[],
): SourceAuthor[] | null {
  if (!Array.isArray(value)) {
    errors.push({ path, code: "AUTHORS_INVALID" });
    return null;
  }
  let ok = true;
  if (value.length < 1 || value.length > MAX_SOURCE_AUTHORS) {
    errors.push({ path, code: "AUTHORS_INVALID" });
    ok = false;
  }
  const authors: SourceAuthor[] = [];
  Array.from(value).forEach((raw, index) => {
    const author = validateAuthor(raw, `${path}[${index}]`, errors);
    if (author) authors.push(author);
    else ok = false;
  });
  return ok ? authors : null;
}

/** `editors` of a chapter (§2.2), `translator` and `interviewer` of v5: 1 to 20 persons, never an organization. */
function validateEditors(
  value: unknown,
  path: string,
  errors: ValidationError[],
  code: ValidationErrorCode = "EDITORS_INVALID",
): SourcePerson[] | null {
  if (!Array.isArray(value)) {
    errors.push({ path, code });
    return null;
  }
  let ok = true;
  if (value.length < 1 || value.length > MAX_SOURCE_EDITORS) {
    errors.push({ path, code });
    ok = false;
  }
  const editors: SourcePerson[] = [];
  Array.from(value).forEach((raw, index) => {
    const itemPath = `${path}[${index}]`;
    if (isPlainObject(raw) && raw.kind === "organization") {
      errors.push({ path: itemPath, code });
      ok = false;
      return;
    }
    const editor = validateAuthor(raw, itemPath, errors);
    if (editor && editor.kind === "person") editors.push(editor);
    else ok = false;
  });
  return ok ? editors : null;
}

/**
 * One person or organization. The shape (an object, a known `kind`, the
 * closed field set, every required field) gives `AUTHOR_INVALID` at the exact
 * path; a text field of the right shape but a bad value `SOURCE_FIELD_INVALID`.
 */
function validateAuthor(
  raw: unknown,
  path: string,
  errors: ValidationError[],
): SourceAuthor | null {
  if (!isPlainObject(raw)) {
    errors.push({ path, code: "AUTHOR_INVALID" });
    return null;
  }
  const isPerson = raw.kind === "person";
  if (!isPerson && raw.kind !== "organization") {
    errors.push({ path: `${path}.kind`, code: "AUTHOR_INVALID" });
    return null;
  }
  const allowed = isPerson ? PERSON_FIELDS : ORGANIZATION_FIELDS;
  let ok = true;
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      errors.push({ path: `${path}.${key}`, code: "AUTHOR_INVALID" });
      ok = false;
    }
  }
  const required: readonly TextField[] = isPerson ? ["family", "given"] : ["name"];
  for (const field of required) {
    if (!Object.hasOwn(raw, field)) {
      errors.push({ path: `${path}.${field}`, code: "AUTHOR_INVALID" });
      ok = false;
    } else if (!checkText(raw[field], field, `${path}.${field}`, errors)) {
      ok = false;
    }
  }
  const hasAcronym = !isPerson && Object.hasOwn(raw, "acronym");
  if (hasAcronym && !checkText(raw.acronym, "acronym", `${path}.acronym`, errors)) {
    ok = false;
  }
  if (!ok) return null;
  if (isPerson) {
    return { kind: "person", family: raw.family as string, given: raw.given as string };
  }
  return hasAcronym
    ? { kind: "organization", name: raw.name as string, acronym: raw.acronym as string }
    : { kind: "organization", name: raw.name as string };
}

/**
 * The missing fields a source entry response lists. The designation of a standard (TEH-18) is not
 * one of the values the published contract has, and adding it breaks existing clients, so it is
 * left out here; the client sees it in `record` and export still marks the source incomplete.
 */
export const listedMissing = (record: Parameters<typeof missingSourceFields>[0]): string[] =>
  missingSourceFields(record).filter((field) => field !== "standardNumber");
