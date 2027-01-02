import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// SRV-1310 (plan M8.4, Ductus#2052): the DOCX of one saved version of a work,
// for its owner and the teacher of its assignment (the reader of work.versions.get).
// The bytes are rendered from the frozen export snapshot of that version
// (server/domain/export-snapshot, SRV-1309), so the same version gives the same
// bytes and X-Export-Snapshot-Sha256 while the faculty's rules for the work stay the
// same (ED-PAPIR-WORD-SRV: the page follows them and enters the snapshot; see description). The version is
// named by its revision, as work.versions.get lists it; without versionId the
// newest saved version is exported. Another's, an unknown or a malformed work,
// and an unknown version, are the same 404 as for the versions list (C-23).
// PDF is not ready: format=pdf is a 422 problem until it is.

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as live.ts). */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)(?![\\s\\S])`,
});

const SOURCE = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
/** ED-POB-106: every source of the work that nothing cites, or the ones with these ids. */
export const UncitedInLiterature = Type.String({
  pattern: `^(?:all|${SOURCE}(?:,${SOURCE}){0,99})$`,
  maxLength: 3699,
  description:
    'ED-POB-106: the sources of the work that no citation names and the literature lists all the same: "all", or up to 100 source ids separated by commas. The id of a source the work cites changes nothing; the id of a source the work does not have is 422.',
});

export const workExportGet = defineRoute({
  id: "work.export.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/export",
  inventory: "app/api/works/[documentId]/export/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Download one saved version of a work as a DOCX, rendered from its frozen export snapshot: the same version gives the same bytes and the same X-Export-Snapshot-Sha256 (the SHA-256 of the snapshot, lowercase hex). format is docx; pdf is not ready and returns 422. versionId is a revision from work.versions.get; without it the newest saved version is exported. A teacher's read writes the access log, as the versions list does. Another's, an unknown or a malformed work, and an unknown version, return 404.",
  description:
    "ED-PAPIR-WORD-SRV: the page of the file (paper size, orientation, margins, font, size and line spacing) follows the faculty's verified rules for the work: the student's choice of rules (unit, another profile, or none) and the institution's Lekta profile. The page enters the export snapshot, so the same version gives the same bytes and the same X-Export-Snapshot-Sha256 only while those rules stay the same (a new choice, profile or package version gives new ones); without a rule the bytes and the hash are those of the A4 export as before.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({
      format: Type.Union([Type.Literal("docx"), Type.Literal("pdf")]),
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the DOCX bytes of the version",
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      headers: ["x-export-snapshot-sha256"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

/**
 * ED-POB-106: the same DOCX, whose literature also lists the uncited sources the student picked. A
 * route of its own, so work.export.get and its bytes stay as they are for every client.
 */
export const workExportWithUncitedGet = defineRoute({
  id: "work.export-with-uncited.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/export/with-uncited",
  inventory: "app/api/works/[documentId]/export/with-uncited/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The DOCX of work.export.get, for the same readers and versions, whose literature also lists sources of the work that no citation names, picked in uncited. They are printed in the style of the work: a numeric style numbers them after the cited ones, any other sorts them among the cited ones. When uncited adds nothing, the bytes and X-Export-Snapshot-Sha256 are those of work.export.get.",
  request: {
    params: workExportGet.request.params,
    query: closed({
      uncited: UncitedInLiterature,
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: workExportGet.responses,
  errors: workExportGet.errors,
});

/** ED-POB-115: with the marker colors of the text ("keep", also when absent) or without ("none"). */
export const ExportHighlights = Type.Union([Type.Literal("keep"), Type.Literal("none")]);

/**
 * ED-POB-115: the DOCX with the student's choices. A route of its own, since a new query parameter
 * on a published route breaks its clients.
 */
export const workExportChoiceGet = defineRoute({
  id: "work.export-choice.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/export/choice",
  inventory: "app/api/works/[documentId]/export/choice/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The DOCX of work.export.get, for the same readers and versions, with the choices of the student. highlights=none leaves out the colors of the marker and nothing else; uncited is as in work.export-with-uncited.get. When the choices change nothing, the bytes and X-Export-Snapshot-Sha256 are those of work.export.get.",
  request: {
    params: workExportGet.request.params,
    query: closed({
      highlights: Type.Optional(ExportHighlights),
      uncited: Type.Optional(UncitedInLiterature),
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: workExportGet.responses,
  errors: workExportGet.errors,
});

/**
 * ED-POB-58: the DOCX with the comments of the work at their places. A route of its own: asking
 * for it is the only way to a file with comments, and every other export stays as it is.
 */
export const workExportCommentsGet = defineRoute({
  id: "work.export-comments.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/export/comments",
  inventory: "app/api/works/[documentId]/export/comments/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The DOCX of work.export-choice.get, for the same readers, versions and choices, with the comments of the work as Word comments at their places: exactly the published comments the list action of collaboration.comments.post shows to the same reader, never a draft or a private note. Answers and resolved threads are marked as in Word. A comment whose text is no longer in the version stands on its paragraph and quotes the text; a general one, and one whose paragraph is gone, stands on the title. The author is the role, never a name. X-Export-Snapshot-Sha256 names the text only: the comments change the bytes, not the hash. For a work without comments the bytes are those of work.export-choice.get.",
  request: workExportChoiceGet.request,
  responses: workExportGet.responses,
  errors: workExportGet.errors,
});

/**
 * ED-POB-129-SRV: DOCX or ODT with the lists of captions as real fields. A route of its own:
 * a new query parameter would break the closed query of the published export routes.
 */
export const workExportWithListsGet = defineRoute({
  id: "work.export-with-lists.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/export/with-lists",
  inventory: "app/api/works/[documentId]/export/with-lists/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The DOCX (format=docx) of work.export.get or the ODT (format=odt) of work.export-odt.get, for the same readers and versions, with the lists of captions asked in lists (tables, figures, listings, formulas, separated by commas). Each is a real field the office program can update, under the student's own empty heading of that name, otherwise after the contents or before the text. A list with nothing to count is left out, and a work before document v5 has none. The lists do not enter the export snapshot, so X-Export-Snapshot-Sha256 is that of the same export without them. uncited is that of work.export-with-uncited.get and goes with format=docx only.",
  request: {
    params: workExportGet.request.params,
    query: closed({
      format: Type.Union([Type.Literal("docx"), Type.Literal("odt")]),
      lists: Type.String({
        pattern:
          "^(?:tables|figures|listings|formulas)(?:,(?:tables|figures|listings|formulas)){0,3}$",
        maxLength: 36,
      }),
      uncited: Type.Optional(UncitedInLiterature),
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the DOCX or ODT bytes of the version",
      contentType: [
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.oasis.opendocument.text",
      ],
      headers: ["x-export-snapshot-sha256", "content-disposition"],
    },
  ],
  errors: workExportGet.errors,
});

/**
 * ED-POB-51-SRV: the DOCX with the list of abbreviations. A route of its own, as
 * work.export-with-lists.get: the closed queries and the pattern of lists stay as published.
 */
export const workExportWithAbbreviationsGet = defineRoute({
  id: "work.export-with-abbreviations.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/export/with-abbreviations",
  inventory: "app/api/works/[documentId]/export/with-abbreviations/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The DOCX of work.export.get, for the same readers and versions, with the list of abbreviations as a table: the pairs of kind abbreviation of work.plan.get as they are now, in alphabetical order, under the student's own empty heading of the list, otherwise on a page of its own after the contents or before the text. Only the owner reads the plan, so for another reader, and for a work with no abbreviation, there is no list. The list does not enter the export snapshot, so X-Export-Snapshot-Sha256 is that of the same export without it. lists is that of work.export-with-lists.get and uncited that of work.export-with-uncited.get.",
  request: {
    params: workExportGet.request.params,
    query: closed({
      format: Type.Literal("docx"),
      lists: Type.Optional(workExportWithListsGet.request.query.properties.lists),
      uncited: Type.Optional(UncitedInLiterature),
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: workExportGet.responses,
  errors: workExportGet.errors,
});

/**
 * ED-POB-130: work.export-with-lists.get with the list of appendices. A route of its own, as the
 * published lists query is closed; this one leaves the names to the server, so that a later list
 * needs no further route.
 */
export const workExportWithAllListsGet = defineRoute({
  ...workExportWithListsGet,
  id: "work.export-with-all-lists.get",
  path: "/api/v1/works/{documentId}/export/with-all-lists",
  inventory: "app/api/works/[documentId]/export/with-all-lists/route.ts",
  summary:
    "work.export-with-lists.get, whose lists may also name appendices: the list of the headings that open an appendix. A name the server does not know is refused with 422.",
  request: {
    params: workExportGet.request.params,
    query: closed({
      format: Type.Union([Type.Literal("docx"), Type.Literal("odt")]),
      lists: Type.String({ pattern: "^[a-z]+(?:,[a-z]+){0,11}$", maxLength: 160 }),
      uncited: Type.Optional(UncitedInLiterature),
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
});

/**
 * ED-POB-53-SRV: one chapter of the work. A route of its own, as the published queries are closed.
 */
export const workExportChapterGet = defineRoute({
  ...workExportGet,
  id: "work.export-chapter.get",
  path: "/api/v1/works/{documentId}/export/chapter",
  inventory: "app/api/works/[documentId]/export/chapter/route.ts",
  summary:
    "The DOCX of one chapter of the work, for the same readers and versions as work.export.get. chapter is the id of a heading; the file has that heading and what follows it up to the next heading of its level or a higher one, with the footnotes of that text. It has no cover, no lists and no literature; numbers of headings, captions and footnotes' sources are those of the whole work. A chapter that is not a heading of that version is refused with 422. X-Export-Snapshot-Sha256 is that of the whole version.",
  request: {
    params: workExportGet.request.params,
    query: closed({
      format: Type.Literal("docx"),
      chapter: Type.String({
        pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
      }),
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
});

export const workExportDocxRoutes = [
  workExportChapterGet,
  workExportGet,
  workExportWithUncitedGet,
  workExportChoiceGet,
  workExportCommentsGet,
  workExportWithListsGet,
  workExportWithAbbreviationsGet,
  workExportWithAllListsGet,
] as const;
