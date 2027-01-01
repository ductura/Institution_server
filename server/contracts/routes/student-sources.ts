import { Type, type TSchema } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

// SRV-7C (Ductus#2028, wave 7 "Citati i izvori"): the HTTP face of the work's
// source list (SRV-7B, institution.work_source). One list per work; the
// student adds, changes and removes the sources they added, and reads the
// whole list, which also holds the sources a teacher recommended or required.
// The record is the source record of the document schema (v2 section 2, the
// one source model of D-226); DOI, ISBN and "no year" sit beside it (v3
// contract, "izbor ugovora"), because the record itself has no room for them.
// The list is not evidence: it is outside the document and its hash.

/** A lowercase UUID, as PostgreSQL writes uuid. */
export const LowerUuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
/** The id of a source record: a version 4 UUID (v2 section 2.1). */
export const SourceId = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}${END}`,
});
export const Instant = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$",
});

/**
 * The FORBIDDEN code points of the document schema (v2 section 3.2,
 * server/domain/document/forbidden.ts; contracts import nothing from the
 * server, so the list is repeated here and kept equal by the test).
 */
const FORBIDDEN =
  "\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u206f\\ufeff";

/**
 * A text field of a source record (v2 section 2.3): 1 to `max` code points, no
 * FORBIDDEN code point, no white space at either end. A lone surrogate is refused.
 */
export const Text = (max: number) =>
  Type.String({
    pattern: `^(?!\\s)(?:${CODE_POINT}|[^${FORBIDDEN}\\uD800-\\uDFFF]){1,${max}}(?<!\\s)${END}`,
  });

const Person = closed({
  kind: Type.Literal("person"),
  family: Text(200),
  given: Text(200),
});
const Organization = closed({
  kind: Type.Literal("organization"),
  name: Text(300),
  acronym: Type.Optional(Text(50)),
});
const Authors = Type.Array(Type.Union([Person, Organization]), { minItems: 1, maxItems: 50 });
const Year = Type.Integer({ minimum: 1000, maximum: 9999 });
export const Url = Type.String({ pattern: `^https?://[\\x21-\\x7e]*${END}`, maxLength: 2048 });
/** The validator's isArchiveUrl (v5 section 2.12); the server never opens the address. */
export const ArchiveUrl = Type.String({
  pattern: `^https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])(?:/[\\x21-\\x7e]*)?${END}`,
  maxLength: 2048,
});
// A real calendar date (the validator's isAccessedDate): 30 and 31 day months,
// February to the 28th, and the 29th only in a leap year.
const MULTIPLE_OF_FOUR = "(?:0[48]|[2468][048]|[13579][26])";
const LEAP_YEAR = `(?:\\d{2}${MULTIPLE_OF_FOUR}|${MULTIPLE_OF_FOUR}00)`;
export const AccessedDate = Type.String({
  pattern:
    "^(?:\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|02-(?:0[1-9]|1\\d|2[0-8]))" +
    `|${LEAP_YEAR}-02-29)${END}`,
});

const common = { id: SourceId, authors: Authors, year: Year, title: Text(1000) };

/** The source record of the document schema (v2 section 2.1), one shape per type. */
export const WorkSourceRecord = Type.Union([
  closed({
    ...common,
    type: Type.Literal("book"),
    place: Text(200),
    publisher: Text(300),
  }),
  closed({
    ...common,
    type: Type.Literal("article"),
    journal: Text(500),
    volume: Type.Optional(Text(50)),
    issue: Type.Optional(Text(50)),
    pages: Type.Optional(Text(50)),
  }),
  closed({
    ...common,
    type: Type.Literal("chapter"),
    editors: Type.Array(Person, { minItems: 1, maxItems: 20 }),
    bookTitle: Text(1000),
    place: Text(200),
    publisher: Text(300),
    pages: Type.Optional(Text(50)),
  }),
  closed({ ...common, type: Type.Literal("web"), url: Url, accessed: AccessedDate }),
]);

/** One spelling each: a DOI in lowercase, an ISBN as its digits (ISBN-10 may end in X). */
export const Doi = Type.String({
  pattern: `^10\\.[0-9]{4,9}/[!-@\\[-~]{1,300}${END}`,
  maxLength: 300,
});
export const Isbn = Type.String({ pattern: `^(?:[0-9]{9}[0-9X]|97[89][0-9]{10})${END}` });

export const People = (maxItems: number) => Type.Array(Person, { minItems: 1, maxItems });
export const recordV5 = {
  id: SourceId,
  title: Text(1000),
  authors: Type.Optional(Authors),
  year: Type.Optional(Year),
  pages: Type.Optional(Text(50)),
  accessed: Type.Optional(AccessedDate),
  doi: Type.Optional(Doi),
  isbn: Type.Optional(Isbn),
  edition: Type.Optional(Text(100)),
  translator: Type.Optional(People(20)),
  series: Type.Optional(Text(300)),
};

/**
 * ED-POB-26-SRV: the source record of document v5 (v5 section 2.12), one shape per type. Only
 * id, type and title must be there; the DOI and the ISBN are in the record.
 */
export const WorkSourceRecordV5 = Type.Union([
  closed({
    ...recordV5,
    type: Type.Literal("book"),
    place: Type.Optional(Text(200)),
    publisher: Type.Optional(Text(300)),
  }),
  closed({
    ...recordV5,
    type: Type.Literal("article"),
    journal: Type.Optional(Text(500)),
    volume: Type.Optional(Text(50)),
    issue: Type.Optional(Text(50)),
  }),
  closed({
    ...recordV5,
    type: Type.Literal("chapter"),
    editors: Type.Optional(People(20)),
    bookTitle: Type.Optional(Text(1000)),
    place: Type.Optional(Text(200)),
    publisher: Type.Optional(Text(300)),
  }),
  closed({
    ...recordV5,
    type: Type.Literal("web"),
    url: Type.Optional(Url),
    archiveUrl: Type.Optional(ArchiveUrl),
  }),
]);

/** What the student sends for one source: the record and what the record has no room for. */
export const SourceInput = closed({
  /**
   * An object of the shape of the response's record (WorkSourceRecord). The
   * ahead-of-time input validator compiles one level of nesting only, so the
   * server checks the deep shape against WorkSourceRecord itself; an object
   * of another shape answers 422.
   */
  record: Type.Object({}, { additionalProperties: true }),
  doi: Type.Optional(Type.Union([Doi, Type.Null()])),
  isbn: Type.Optional(Type.Union([Isbn, Type.Null()])),
  /** The source has no year (shown "b. g."); the record still holds one. */
  undated: Type.Optional(Type.Boolean()),
});

export const WorkSource = closed({
  id: SourceId,
  record: WorkSourceRecord,
  doi: Type.Union([Doi, Type.Null()]),
  isbn: Type.Union([Isbn, Type.Null()]),
  undated: Type.Boolean(),
  /** Set by a teacher of the work; a source with a requirement is not the student's to change. */
  requirement: Type.Union([Type.Literal("recommended"), Type.Literal("required"), Type.Null()]),
  createdAt: Instant,
  updatedAt: Instant,
});

export const WorkSourceV5 = closed({
  id: SourceId,
  record: WorkSourceRecordV5,
  /** The fields a complete source of its type has and this one lacks; empty for a complete one. */
  missing: Type.Array(
    Type.Union([
      Type.Literal("authors"),
      Type.Literal("year"),
      Type.Literal("editors"),
      Type.Literal("bookTitle"),
      Type.Literal("place"),
      Type.Literal("publisher"),
      Type.Literal("journal"),
      Type.Literal("url"),
      Type.Literal("accessed"),
    ]),
    { maxItems: 9 },
  ),
  /** Set by a teacher of the work; a source with a requirement is not the student's to change. */
  requirement: Type.Union([Type.Literal("recommended"), Type.Literal("required"), Type.Null()]),
  createdAt: Instant,
  updatedAt: Instant,
});

export const sourceParams = closed({
  assignmentId: Type.String({ minLength: 1 }),
  sourceId: Type.String({ minLength: 1 }),
});
export const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;

export const studentWorkSourcesGet = defineRoute({
  id: "student.work-sources.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/sources",
  inventory: "app/api/student/assignments/[assignmentId]/sources/route.ts",
  access: "student_enrolled",
  summary:
    "The sources of the caller's work on an accessible assignment, oldest first, then by id: the ones the caller added and the ones a teacher recommended or required (requirement). An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "sources, possibly empty",
      body: closed({ sources: Type.Array(WorkSource, { maxItems: 500 }) }),
    },
  ],
  errors: READ_ERRORS,
});

export const studentWorkSourcePut = defineRoute({
  id: "student.work-sources.put",
  method: "PUT",
  path: "/api/v1/student/assignments/{assignmentId}/sources/{sourceId}",
  inventory: "app/api/student/assignments/[assignmentId]/sources/[sourceId]/route.ts",
  access: "student_enrolled",
  summary:
    "Adds the caller's source or changes one the caller added; the source id is chosen by the client and must equal record.id. A work holds at most 500 sources. A source with a requirement is a teacher's: it is not changed here and answers 404, as does an inaccessible work.",
  request: {
    params: sourceParams,
    contentType: "application/json",
    maxBodyBytes: 65536,
    body: SourceInput,
  },
  responses: [{ status: 200, description: "the saved source", body: WorkSource }],
  errors: [
    ...MUTATION_GUARD,
    ...READ_ERRORS,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

export const studentWorkSourceDelete = defineRoute({
  id: "student.work-sources.delete",
  method: "DELETE",
  path: "/api/v1/student/assignments/{assignmentId}/sources/{sourceId}",
  inventory: "app/api/student/assignments/[assignmentId]/sources/[sourceId]/route.ts",
  access: "student_enrolled",
  summary:
    "Removes a source the caller added. A source that is not there, a teacher's source (with a requirement) and an inaccessible work all answer 404.",
  request: { params: sourceParams },
  responses: [{ status: 204, description: "removed" }],
  errors: [...MUTATION_GUARD, ...READ_ERRORS],
});

// ED-POB-26-SRV: the same list with the records of document v5. The two routes above keep the v2
// record; a source v2 cannot hold (an incomplete one, or one with a field only v5 has) is not in
// their answer, and they do not write over it. A record from here belongs in a v5 document only.
export const studentWorkSourceRecordsGet = defineRoute({
  id: "student.work-source-records.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/source-records",
  inventory: "app/api/student/assignments/[assignmentId]/source-records/route.ts",
  access: "student_enrolled",
  summary:
    "Every source of the caller's work on an accessible assignment as document v5 holds it, oldest first, then by id: also the incomplete ones (missing names the fields that are not there) and the ones with fields only v5 has, which student.work-sources.get leaves out. A source without a year has none in its record. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "sources, possibly empty",
      body: closed({ sources: Type.Array(WorkSourceV5, { maxItems: 500 }) }),
    },
  ],
  errors: READ_ERRORS,
});

export const studentWorkSourceRecordPut = defineRoute({
  id: "student.work-source-records.put",
  method: "PUT",
  path: "/api/v1/student/assignments/{assignmentId}/source-records/{sourceId}",
  inventory: "app/api/student/assignments/[assignmentId]/source-records/[sourceId]/route.ts",
  access: "student_enrolled",
  summary:
    "Adds the caller's source, complete or not, or changes one the caller added, given as document v5 holds it (only id, type and title must be there); the source id is chosen by the client and must equal record.id. Removed with student.work-sources.delete. A work holds at most 500 sources. A source with a requirement is a teacher's: it is not changed here and answers 404, as does an inaccessible work.",
  request: {
    params: sourceParams,
    contentType: "application/json",
    maxBodyBytes: 65536,
    body: closed({
      /** An object of the shape of WorkSourceRecordV5, checked by the server as in SourceInput. */
      record: Type.Object({}, { additionalProperties: true }),
    }),
  },
  responses: [{ status: 200, description: "the saved source", body: WorkSourceV5 }],
  errors: [
    ...MUTATION_GUARD,
    ...READ_ERRORS,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

/**
 * NF-IZVORI-PROVJERA: the fact whether a source exists in a public catalogue. A fact only: no
 * verdict and no percentage (C-6..C-9), and the student sees what a teacher would see.
 */
export const SourceExistence = closed({
  sourceId: SourceId,
  /** What the DOI or ISBN of the source was asked of; null when the source has neither. */
  via: Type.Union([Type.Literal("doi"), Type.Literal("isbn"), Type.Null()]),
  status: Type.Union([
    Type.Literal("found"),
    Type.Literal("not_found"),
    Type.Literal("mismatch"),
    Type.Literal("no_identifier"),
  ]),
  /** Which data do not match the catalogue record; empty unless the status is mismatch. */
  differences: Type.Array(
    Type.Union([Type.Literal("title"), Type.Literal("author"), Type.Literal("year")]),
    { maxItems: 3 },
  ),
});

export const studentWorkSourceCheckPost = defineRoute({
  id: "student.work-sources.check.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/sources/{sourceId}/check",
  inventory: "app/api/student/assignments/[assignmentId]/sources/[sourceId]/check/route.ts",
  access: "student_enrolled",
  summary:
    "Asks a public catalogue (Crossref for a DOI, Open Library for an ISBN) whether one source of the caller's work exists, and compares title, author and year with the record: found, not_found, mismatch (with the parts that differ) or no_identifier (the source has neither DOI nor ISBN). Only the DOI or ISBN of the source leaves the server, never the work or its author. Nothing is stored. A caller outside the local development gate (not a student of the demo faculty) answers 403. An inaccessible work, a source that is not there and a malformed id answer 404; a catalogue that does not answer is 503 (unavailable or timeout), and a second call within a second is 429 with Retry-After.",
  request: { params: sourceParams },
  responses: [{ status: 200, description: "the fact about the source", body: SourceExistence }],
  errors: [...MUTATION_GUARD, ...READ_ERRORS, error(403, "forbidden"), error(503, "timeout")],
});

/**
 * SRV-LEKTA-REFERENCA-RUTA: whether a source without a DOI or ISBN is in a public catalogue,
 * searched by its title, family names and year (server/domain/sources). An outcome for a person
 * to read, not a judgement: a miss is "not found", never "fabricated", there is no percentage,
 * and the student sees what a teacher would see. It blocks nothing and grades nothing.
 */
export const ReferenceSearchOutcome = closed({
  sourceId: SourceId,
  /**
   * found or probable (a catalogue record with a close title), not_found, not_indexed (a
   * domestic source the catalogue mostly does not hold: check by hand), unchecked (the title is
   * too short to search) or has_identifier (the source has a DOI or ISBN: use the check route;
   * nothing was sent).
   */
  outcome: Type.Union([
    Type.Literal("found"),
    Type.Literal("probable"),
    Type.Literal("not_found"),
    Type.Literal("not_indexed"),
    Type.Literal("unchecked"),
    Type.Literal("has_identifier"),
  ]),
  /** The title of the closest catalogue record; only with found or probable. */
  matchedTitle: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
});

// Legislation, case law, archival material and interviews answer unchecked too: the catalogue does
// not hold them, and their titles are never sent to it (ED-FAK-04-SRV).
export const studentWorkSourceExistencePost = defineRoute({
  id: "student.work-sources.existence.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/sources/{sourceId}/existence",
  inventory: "app/api/student/assignments/[assignmentId]/sources/[sourceId]/existence/route.ts",
  access: "student_enrolled",
  summary:
    "Searches a public catalogue (Crossref) for one source of the caller's work that has neither DOI nor ISBN, by the title, the family names of its authors and its year from the stored record: found, probable, not_found, not_indexed (a domestic source to check by hand), unchecked (a title too short to search) or has_identifier (no search: the source has a DOI or ISBN). Only that title, those names and that year leave the server, never the text of the work, its author or the publisher. Nothing is stored. A caller outside the local development gate (not a student of the demo faculty) answers 403. An inaccessible work, a source that is not there and a malformed id answer 404; a catalogue that does not answer is 503 (unavailable or timeout), and a second call within a second is 429 with Retry-After.",
  request: { params: sourceParams },
  responses: [
    { status: 200, description: "the outcome for the source", body: ReferenceSearchOutcome },
  ],
  errors: [...MUTATION_GUARD, ...READ_ERRORS, error(403, "forbidden"), error(503, "timeout")],
});

// SRV-LIT-UVOZ: reading and writing the work's literature as a file of a reference manager
// (Zotero, Mendeley): BibTeX, RIS or CSL JSON. No account of a reference manager and no API key:
// the student sends the text of the file. The contracts take nothing from the server, so the closed
// sets are repeated here and kept equal to server/domain/bibliography-import by a test.
const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));
export const BIBLIOGRAPHY_FORMATS = ["bibtex", "ris", "csl-json"] as const;
export const BIBLIOGRAPHY_REJECTIONS = [
  "missing_title",
  "missing_author",
  "missing_field",
  "unsupported_type",
  "invalid_record",
  "list_full",
] as const;
/**
 * The text of one file, in UTF-16 units: the most an import takes and the most an export holds. An
 * export that would pass it is refused (413 too_large) instead of written, so every file this
 * server does write can be imported again. A list of 500 sources of the largest allowed shape is
 * longer than this in every format, and is refused.
 */
export const BIBLIOGRAPHY_TEXT_MAX = 2_000_000;
export const BibliographyFormat = literals(BIBLIOGRAPHY_FORMATS);

export const importAnswer = <Source extends TSchema>(source: Source) =>
  closed({
    imported: Type.Array(source, { maxItems: 500 }),
    duplicates: Type.Array(
      closed({
        index: Type.Integer({ minimum: 0, maximum: 499 }),
        of: SourceId,
        by: Type.Union([Type.Literal("doi"), Type.Literal("title")]),
      }),
      { maxItems: 500 },
    ),
    rejected: Type.Array(
      closed({
        index: Type.Integer({ minimum: 0, maximum: 499 }),
        reason: literals(BIBLIOGRAPHY_REJECTIONS),
        field: Type.Optional(Type.String({ minLength: 1, maxLength: 20 })),
      }),
      { maxItems: 500 },
    ),
  });

export const studentWorkSourcesImportPost = defineRoute({
  id: "student.work-sources.import.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/bibliography",
  inventory: "app/api/student/assignments/[assignmentId]/bibliography/route.ts",
  access: "student_enrolled",
  summary:
    "Adds the entries of a BibTeX, RIS or CSL JSON file (text) to the caller's source list of an accessible assignment. Each entry becomes a source of the caller's (book, article, chapter or web); an entry whose DOI, or else whose title, is already in the list or earlier in the file is a duplicate and is skipped, never overwritten (duplicates: its index in the file, the source it repeats and by). An entry that cannot be a source is rejected with a closed reason and the name of the missing field, never its text (rejected). A work holds at most 500 sources; entries past that are rejected as list_full. A file that cannot be read, is empty or has more than 500 entries is 422 and adds nothing. An inaccessible or unknown assignment is 404. Entries are saved one by one: after a 503 sending the file again skips what was saved as duplicates.",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 6_000_000,
    body: closed({
      format: BibliographyFormat,
      text: Type.String({ minLength: 1, maxLength: BIBLIOGRAPHY_TEXT_MAX }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "what was added, what was skipped as a duplicate and what was rejected",
      body: importAnswer(WorkSource),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    ...READ_ERRORS,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

// ED-POB-26-SRV: the same file, also for a caller that knows the records of document v5.
export const studentWorkSourceRecordsImportPost = defineRoute({
  id: "student.work-source-records.import.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/bibliography-records",
  inventory: "app/api/student/assignments/[assignmentId]/bibliography-records/route.ts",
  access: "student_enrolled",
  summary:
    "Adds the entries of a BibTeX, RIS or CSL JSON file as student.work-sources.import.post does, each as document v5 holds a source: an entry with a title and a known type is kept with what the file has (also its edition, translators, series, pages and access date), nothing is made up for what it lacks, and missing names the fields that are not there. An entry with no title, of an unknown type or with a value that cannot be kept whole is rejected. The sources are read with student.work-source-records.get; the incomplete ones and those with fields only v5 has are not in student.work-sources.get, and student.work-sources.export.get writes them all. Duplicates, the bound of 500 sources, a file that cannot be read (422), an inaccessible assignment (404) and a repeat after a 503 are as in that route.",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 6_000_000,
    body: closed({
      format: BibliographyFormat,
      text: Type.String({ minLength: 1, maxLength: BIBLIOGRAPHY_TEXT_MAX }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "what was added, what was skipped as a duplicate and what was rejected",
      body: importAnswer(WorkSourceV5),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    ...READ_ERRORS,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

// Writes every type student.work-source-entries.get lists (ED-FAK-04-SRV).
export const studentWorkSourcesExportGet = defineRoute({
  id: "student.work-sources.export.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/bibliography",
  inventory: "app/api/student/assignments/[assignmentId]/bibliography/route.ts",
  access: "student_enrolled",
  summary:
    "The caller's source list of an accessible assignment, the teacher's recommended and required sources too, as the text of a BibTeX, RIS or CSL JSON file (query format, required), with the file name to save it under and the number of sources. An empty list is 200 with count 0. A list whose file would be longer than the import takes (2 000 000 characters, only for a list of very many sources with very many authors) is 413 too_large, so no file is written that cannot be imported again. A missing, repeated or unknown query parameter or format is 422; an inaccessible, unknown or malformed assignment id is 404. Read only; nothing is stored.",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    query: closed({ format: BibliographyFormat }),
  },
  responses: [
    {
      status: 200,
      description: "the file as text",
      body: closed({
        format: BibliographyFormat,
        fileName: Type.String({ minLength: 1, maxLength: 40 }),
        count: Type.Integer({ minimum: 0, maximum: 500 }),
        text: Type.String({ maxLength: BIBLIOGRAPHY_TEXT_MAX }),
      }),
    },
  ],
  errors: [...READ_ERRORS, error(413, "too_large"), error(422, "invalid_input")],
});

export const studentSourcesRoutes = [
  studentWorkSourcesGet,
  studentWorkSourcePut,
  studentWorkSourceDelete,
  studentWorkSourceRecordsGet,
  studentWorkSourceRecordPut,
  studentWorkSourceCheckPost,
  studentWorkSourceExistencePost,
  studentWorkSourcesImportPost,
  studentWorkSourceRecordsImportPost,
  studentWorkSourcesExportGet,
] as const;
