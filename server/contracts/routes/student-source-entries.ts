import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import {
  AccessedDate,
  ArchiveUrl,
  BIBLIOGRAPHY_TEXT_MAX,
  BibliographyFormat,
  importAnswer,
  People,
  READ_ERRORS,
  recordV5,
  sourceParams,
  Text,
  Url,
  WorkSourceRecordV5,
  WorkSourceV5,
} from "./student-sources.ts";
import { END } from "./teacher.ts";

// ED-FAK-04-SRV, ED-FAK-05-SRV: the source list of a work with every type of document v5 (v5
// section 2.12.1). The routes of student-sources.ts keep to book, article, chapter and web: a
// source of another type is not in their answers and they do not write over it, so a page that
// knows the four types alone never meets one it cannot read. Every source is removed with
// student.work-sources.delete.

const added = {
  ...recordV5,
  url: Type.Optional(Url),
  archiveUrl: Type.Optional(ArchiveUrl),
};
const text = (max: number) => Type.Optional(Text(max));

/** A source of any type of document v5, one shape per type; id, type and title must be there. */
export const WorkSourceEntryRecord = Type.Union([
  ...WorkSourceRecordV5.anyOf,
  closed({
    ...added,
    type: Type.Literal("thesis"),
    institution: text(300),
    place: text(200),
    thesisKind: Type.Optional(
      Type.Union([
        Type.Literal("undergraduate"),
        Type.Literal("graduate"),
        Type.Literal("specialist"),
        Type.Literal("doctoral"),
      ]),
    ),
  }),
  closed({
    ...added,
    type: Type.Literal("legislation"),
    gazette: text(300),
    gazetteIssue: text(100),
    celex: Type.Optional(
      Type.String({ pattern: `^(?:[0-9]|C|E)[0-9]{4}[A-Z/][0-9A-Z()/-]{0,30}${END}` }),
    ),
    eli: Type.Optional(
      Type.String({
        pattern: `^(?:https?://[\\x21-\\x7e]+?)?/eli/[\\x21-\\x7e]+${END}`,
        maxLength: 2048,
      }),
    ),
  }),
  closed({
    ...added,
    type: Type.Literal("caseLaw"),
    court: text(300),
    /** The number of the case alone, never the names of the parties. */
    caseNumber: text(100),
    decisionDate: Type.Optional(AccessedDate),
    ecli: Type.Optional(
      Type.String({
        pattern: `^ECLI:[A-Z]{2}:[A-Z][A-Z0-9]{0,6}:[0-9]{4}:[A-Z0-9.]{1,25}${END}`,
      }),
    ),
  }),
  closed({
    ...added,
    type: Type.Literal("archival"),
    archive: text(300),
    collection: text(300),
    signature: text(100),
  }),
  closed({
    ...added,
    type: Type.Literal("standard"),
    standardNumber: text(100),
    publisher: text(300),
  }),
  closed({ ...added, type: Type.Literal("patent"), patentNumber: text(100), office: text(300) }),
  closed({ ...added, type: Type.Literal("dataset"), repository: text(300), version: text(100) }),
  closed({ ...added, type: Type.Literal("software"), publisher: text(300), version: text(100) }),
  closed({
    ...added,
    type: Type.Literal("interview"),
    interviewer: Type.Optional(People(20)),
    interviewDate: Type.Optional(AccessedDate),
  }),
  closed({ ...added, type: Type.Literal("artwork"), medium: text(200), holder: text(300) }),
  closed({
    ...added,
    type: Type.Literal("audiovisual"),
    medium: text(200),
    publisher: text(300),
    duration: text(100),
  }),
]);

export const WorkSourceEntry = closed({
  ...WorkSourceV5.properties,
  record: WorkSourceEntryRecord,
  /** The fields a complete source of its type has and this one lacks; empty for a complete one. */
  missing: Type.Array(
    Type.Union([
      ...WorkSourceV5.properties.missing.items.anyOf,
      Type.Literal("institution"),
      Type.Literal("gazette"),
      Type.Literal("court"),
      Type.Literal("caseNumber"),
      Type.Literal("decisionDate"),
    ]),
    { maxItems: 9 },
  ),
  /**
   * Whether the citation styles have a rule of their own for the type. False: the source is
   * printed as a general description, which follows no rule of a style or of a faculty, and
   * whoever shows it must not say that it does.
   */
  hasStyleRule: Type.Boolean(),
});

export const studentWorkSourceEntriesGet = defineRoute({
  id: "student.work-source-entries.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/source-entries",
  inventory: "app/api/student/assignments/[assignmentId]/source-entries/route.ts",
  access: "student_enrolled",
  summary:
    "Every source of the caller's work on an accessible assignment, of every type document v5 has, oldest first, then by id: as student.work-source-records.get, which leaves out the types beyond book, article, chapter and web. hasStyleRule is false for a type the citation styles have no rule for: its printed reference is a general description and follows no rule of a style or a faculty. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "sources, possibly empty",
      body: closed({ sources: Type.Array(WorkSourceEntry, { maxItems: 500 }) }),
    },
  ],
  errors: READ_ERRORS,
});

export const studentWorkSourceEntryPut = defineRoute({
  id: "student.work-source-entries.put",
  method: "PUT",
  path: "/api/v1/student/assignments/{assignmentId}/source-entries/{sourceId}",
  inventory: "app/api/student/assignments/[assignmentId]/source-entries/[sourceId]/route.ts",
  access: "student_enrolled",
  summary:
    "Adds the caller's source of any type document v5 has, complete or not, or changes one the caller added, as student.work-source-records.put does (only id, type and title must be there). A type under sourceTypesNotWritten of the document format is not taken yet and answers 422. Removed with student.work-sources.delete. A work holds at most 500 sources of all types. A source with a requirement is a teacher's: it is not changed here and answers 404, as does an inaccessible work.",
  request: {
    params: sourceParams,
    contentType: "application/json",
    maxBodyBytes: 65536,
    body: closed({
      /** An object of the shape of WorkSourceEntryRecord, checked by the server as in SourceInput. */
      record: Type.Object({}, { additionalProperties: true }),
    }),
  },
  responses: [{ status: 200, description: "the saved source", body: WorkSourceEntry }],
  errors: [
    ...MUTATION_GUARD,
    ...READ_ERRORS,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

export const studentWorkSourceEntriesImportPost = defineRoute({
  id: "student.work-source-entries.import.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/bibliography-entries",
  inventory: "app/api/student/assignments/[assignmentId]/bibliography-entries/route.ts",
  access: "student_enrolled",
  summary:
    "Adds the entries of a BibTeX, RIS or CSL JSON file as student.work-source-records.import.post does, and an entry of another type document v5 has (a thesis, a law, a judgment, a standard, a data set and the rest) becomes a source of that type with what the file has for it. An entry of a type under sourceTypesNotWritten of the document format is read as in that route until the type is taken. hasStyleRule is as in student.work-source-entries.get. Duplicates, rejected entries, the bound of 500 sources, a file that cannot be read (422), an inaccessible assignment (404) and a repeat after a 503 are as in that route.",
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
      body: importAnswer(WorkSourceEntry),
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

export const studentSourceEntriesRoutes = [
  studentWorkSourceEntriesGet,
  studentWorkSourceEntryPut,
  studentWorkSourceEntriesImportPost,
] as const;
