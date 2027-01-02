/**
 * The citation of a document, inline and in the cells of a table (v5 §2.38). Apart from
 * `validate.ts`, so that the rules of a table can read it without an import cycle.
 */
import { isPlainObject } from "../json/index.ts";
import { isAllowedText, isAllowedTrimmedText } from "./forbidden.ts";
import {
  CITATION_ADDED_FIELDS_V5,
  CITATION_LOCATOR_KINDS,
  CITATION_PURPOSES,
  DOCUMENT_SCHEMA_VERSION_V3,
  DOCUMENT_SCHEMA_VERSION_V5,
  MAX_CITATION_AFFIX_CODE_POINTS,
  MAX_CITATION_ALSO,
  MAX_CITATION_LOCATOR_CODE_POINTS,
  MAX_CITATION_VIA_CODE_POINTS,
  isRequestId,
  isSourceId,
  type CitationNodeV5,
  type CitedSourceV5,
  type DocumentSchemaVersion,
} from "./schema.ts";
import { checkUnknownFields } from "./validate-sources.ts";
import type { ValidationError } from "./validate.ts";

const CITATION_FIELDS = new Set(["type", "sourceId", "locator"]);
const CITATION_FIELDS_V3 = new Set(["type", "sourceId", "locator", "via", "rq"]);
const CITATION_FIELDS_V5 = new Set([...CITATION_FIELDS_V3, ...CITATION_ADDED_FIELDS_V5]);
/** An item of `also` (v5 §2.13): a cited source, which cites nothing further. */
export const CITED_SOURCE_FIELDS_V5 = new Set(
  [...CITATION_FIELDS_V5].filter((field) => !["type", "rq", "also"].includes(field)),
);

/**
 * A citation atom (contract v2 §3.1, v3 §3.2). The copy holds an optional
 * field only when the input has it as an own key: absent means "none", and
 * `""` is refused so one meaning has one form. `via` and `rq` are fields of
 * v3 on; in v2 they are UNKNOWN_FIELD, and so are those of v5 §2.13 before v5.
 */
export function validateCitation(
  raw: Record<string, unknown>,
  path: string,
  rules: DocumentSchemaVersion,
  errors: ValidationError[],
): CitationNodeV5 | null {
  const v3 = rules >= DOCUMENT_SCHEMA_VERSION_V3;
  const v5 = rules === DOCUMENT_SCHEMA_VERSION_V5;
  const known = v5 ? CITATION_FIELDS_V5 : v3 ? CITATION_FIELDS_V3 : CITATION_FIELDS;
  checkUnknownFields(raw, known, path, errors);

  let ok = true;
  const sourceId = raw.sourceId;
  if (!isSourceId(sourceId)) {
    errors.push({ path: `${path}.sourceId`, code: "CITATION_SOURCE_ID_INVALID" });
    ok = false;
  }
  const hasLocator = Object.hasOwn(raw, "locator");
  const locator = raw.locator;
  if (hasLocator && !isAllowedText(locator, MAX_CITATION_LOCATOR_CODE_POINTS)) {
    errors.push({ path: `${path}.locator`, code: "CITATION_LOCATOR_INVALID" });
    ok = false;
  }

  const hasVia = v3 && Object.hasOwn(raw, "via");
  if (hasVia && !isAllowedTrimmedText(raw.via, MAX_CITATION_VIA_CODE_POINTS)) {
    errors.push({ path: `${path}.via`, code: "CITATION_VIA_INVALID" });
    ok = false;
  }
  const hasRq = v3 && Object.hasOwn(raw, "rq");
  if (hasRq && !isRequestId(raw.rq)) {
    errors.push({ path: `${path}.rq`, code: "CITATION_REQUEST_INVALID" });
    ok = false;
  }

  const shown = v5 ? validateShownV5(raw, path, errors) : {};
  const also = v5 && Object.hasOwn(raw, "also") ? validateAlso(raw.also, path, errors) : undefined;

  if (!ok || shown === null || also === null || !isSourceId(sourceId)) {
    return null;
  }
  return {
    type: "citation",
    sourceId,
    ...(hasLocator ? { locator: locator as string } : {}),
    ...(hasVia ? { via: raw.via as string } : {}),
    ...(hasRq && isRequestId(raw.rq) ? { rq: raw.rq } : {}),
    ...shown,
    ...(also === undefined ? {} : { also }),
  };
}

/**
 * How one source of a v5 citation is shown (v5 §2.13). A kind says what a
 * locator counts, so it needs one, tidy at both ends. `suppressAuthor` is
 * `true` or absent: `false` would be a second form of the same citation.
 */
function validateShownV5(
  raw: Record<string, unknown>,
  path: string,
  errors: ValidationError[],
): Omit<CitedSourceV5, "sourceId"> | null {
  const before = errors.length;
  const own = (field: string) => Object.hasOwn(raw, field);
  if (
    own("locatorKind") &&
    (!(CITATION_LOCATOR_KINDS as readonly unknown[]).includes(raw.locatorKind) ||
      !own("locator") ||
      (isAllowedText(raw.locator, MAX_CITATION_LOCATOR_CODE_POINTS) &&
        !isAllowedTrimmedText(raw.locator, MAX_CITATION_LOCATOR_CODE_POINTS)))
  ) {
    errors.push({ path: `${path}.locatorKind`, code: "CITATION_LOCATOR_KIND_INVALID" });
  }
  for (const [field, code] of [
    ["prefix", "CITATION_PREFIX_INVALID"],
    ["suffix", "CITATION_SUFFIX_INVALID"],
  ] as const) {
    if (own(field) && !isAllowedTrimmedText(raw[field], MAX_CITATION_AFFIX_CODE_POINTS)) {
      errors.push({ path: `${path}.${field}`, code });
    }
  }
  if (own("purpose") && !(CITATION_PURPOSES as readonly unknown[]).includes(raw.purpose)) {
    errors.push({ path: `${path}.purpose`, code: "CITATION_PURPOSE_INVALID" });
  }
  if (own("suppressAuthor") && raw.suppressAuthor !== true) {
    errors.push({ path: `${path}.suppressAuthor`, code: "CITATION_SUPPRESS_AUTHOR_INVALID" });
  }
  if (errors.length > before) return null;
  return Object.fromEntries(
    ["locatorKind", "prefix", "purpose", "suffix", "suppressAuthor"]
      .filter(own)
      .map((f) => [f, raw[f]]),
  );
}

/** The other sources of a v5 citation (v5 §2.13): 1 to 19, each by the rules of the first. */
function validateAlso(
  raw: unknown,
  path: string,
  errors: ValidationError[],
): CitedSourceV5[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CITATION_ALSO) {
    errors.push({ path: `${path}.also`, code: "CITATION_ALSO_INVALID" });
    return null;
  }
  const before = errors.length;
  const also: CitedSourceV5[] = [];
  Array.from(raw as unknown[]).forEach((item, index) => {
    const at = `${path}.also[${index}]`;
    if (!isPlainObject(item)) {
      errors.push({ path: at, code: "CITATION_ALSO_INVALID" });
      return;
    }
    checkUnknownFields(item, CITED_SOURCE_FIELDS_V5, at, errors);
    const own = Object.fromEntries(
      Object.entries(item).filter(([field]) => CITED_SOURCE_FIELDS_V5.has(field)),
    );
    const read = validateCitation(own, at, DOCUMENT_SCHEMA_VERSION_V5, errors);
    if (read === null) return;
    const { type, ...source } = read;
    void type;
    also.push(source);
  });
  return errors.length > before ? null : also;
}
