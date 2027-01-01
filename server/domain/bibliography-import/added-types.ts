// ED-FAK-04-SRV: how each source type only v5 has (contract v5 §2.12.1) is written in a file of a
// reference manager. One table for the three formats, so no format forgets a type or a field. Pure.
import type {
  DocumentSourceV5,
  SourcePerson,
  SourceType,
  SourceTypeV5,
} from "../document/index.ts";

export type AddedSourceType = Exclude<SourceTypeV5, SourceType>;

/**
 * Where one field of the record goes: a BibTeX field, a RIS tag and a CSL variable. A format with
 * no place for it (null) gets the line "bibtexName: value" in its note, so nothing is left out
 * without a word.
 */
export type FieldSlot = {
  readonly field: keyof DocumentSourceV5;
  readonly bibtex: string;
  readonly ris: string | null;
  readonly csl: string | null;
};

export type AddedTypeForm = {
  readonly bibtex: string;
  readonly ris: string;
  readonly csl: string;
  /** The formats whose type above says less than ours; there the type is named beside it. */
  readonly named: readonly ("bibtex" | "ris" | "csl")[];
  readonly slots: readonly FieldSlot[];
};

const slot = (
  field: FieldSlot["field"],
  bibtex: string,
  ris: string | null,
  csl: string | null,
): FieldSlot => ({ field, bibtex, ris, csl });

const PUBLISHER = slot("publisher", "publisher", "PB", "publisher");
const VERSION = slot("version", "version", null, "version");
const MEDIUM = slot("medium", "medium", "M3", "medium");

export const ADDED_TYPE_FORMS: Readonly<Record<AddedSourceType, AddedTypeForm>> = {
  thesis: {
    bibtex: "thesis",
    ris: "THES",
    csl: "thesis",
    named: [],
    slots: [
      slot("thesisKind", "type", "M3", "genre"),
      slot("institution", "institution", "PB", "publisher"),
      slot("place", "address", "CY", "publisher-place"),
    ],
  },
  legislation: {
    bibtex: "legislation",
    ris: "STAT",
    csl: "legislation",
    named: [],
    slots: [
      slot("gazette", "journal", "T2", "container-title"),
      slot("gazetteIssue", "number", "IS", "issue"),
      slot("celex", "celex", null, null),
      slot("eli", "eli", null, null),
    ],
  },
  caseLaw: {
    bibtex: "jurisdiction",
    ris: "CASE",
    csl: "legal_case",
    named: [],
    slots: [
      slot("court", "institution", "PB", "authority"),
      slot("caseNumber", "number", "M1", "number"),
      slot("decisionDate", "date", "DA", "issued"),
      slot("ecli", "ecli", null, null),
    ],
  },
  archival: {
    bibtex: "misc",
    ris: "GEN",
    csl: "document",
    named: ["bibtex", "ris", "csl"],
    slots: [
      slot("archive", "library", "DB", "archive"),
      slot("collection", "collection", null, "archive_collection"),
      slot("signature", "number", "CN", "archive_location"),
    ],
  },
  standard: {
    bibtex: "standard",
    ris: "STAND",
    csl: "standard",
    named: [],
    slots: [slot("standardNumber", "number", "M1", "number"), PUBLISHER],
  },
  patent: {
    bibtex: "patent",
    ris: "PAT",
    csl: "patent",
    named: [],
    slots: [
      slot("patentNumber", "number", "M1", "number"),
      slot("office", "institution", "PB", "authority"),
    ],
  },
  dataset: {
    bibtex: "dataset",
    ris: "DATA",
    csl: "dataset",
    named: [],
    slots: [slot("repository", "publisher", "PB", "publisher"), VERSION],
  },
  software: {
    bibtex: "software",
    ris: "COMP",
    csl: "software",
    named: [],
    slots: [PUBLISHER, VERSION],
  },
  interview: {
    bibtex: "misc",
    ris: "PCOMM",
    csl: "interview",
    named: ["bibtex", "ris"],
    slots: [
      slot("interviewer", "interviewer", "A2", "interviewer"),
      slot("interviewDate", "date", "DA", "issued"),
    ],
  },
  artwork: {
    bibtex: "artwork",
    ris: "ART",
    csl: "graphic",
    named: [],
    slots: [MEDIUM, slot("holder", "institution", "DB", "archive")],
  },
  audiovisual: {
    bibtex: "misc",
    ris: "ADVS",
    csl: "document",
    named: ["bibtex", "csl"],
    slots: [MEDIUM, PUBLISHER, slot("duration", "duration", null, "dimensions")],
  },
};

/** The form of a type, or undefined for the four every version of the document has. */
export const addedFormOf = (type: SourceTypeV5): AddedTypeForm | undefined =>
  Object.hasOwn(ADDED_TYPE_FORMS, type) ? ADDED_TYPE_FORMS[type as AddedSourceType] : undefined;

/** The fields of the type's own the record has, each with its slot, in the order of the table. */
export function ownFields(
  record: DocumentSourceV5,
): { readonly slot: FieldSlot; readonly value: string | readonly SourcePerson[] }[] {
  return (addedFormOf(record.type)?.slots ?? []).flatMap((one) => {
    const value = record[one.field] as string | readonly SourcePerson[] | undefined;
    return value === undefined ? [] : [{ slot: one, value }];
  });
}
