import { Type, type TSchema } from "@sinclair/typebox";

import {
  ImportFileNameV1,
  ImportOmittedV2,
  ImportTraceV1,
  IMPORT_OMITTED_KINDS_V2,
  IMPORT_TRACE_KINDS_V1,
  MAX_IMPORT_RAW_BYTES,
} from "../import/index.ts";
import { closed, defineRoute } from "../schema/index.ts";

import {
  FootnoteV4,
  FormattingOmitted,
  ImageV4,
  importComments,
  ImportId,
  InlineFormulaV5,
  Instant,
  literalsOf,
  MAX_FORMATTING_OMITTED,
  NodeId,
  previewRequest,
  Sha256,
  TableV4,
  workImportsPreviewPost,
} from "./import.ts";
import { RequestKeyKeptWithRecord } from "./request-key.ts";
import { SourceId, Text as SourceText, WorkSourceRecordV5 } from "./student-sources.ts";

// ED-POB-120-SRV: the import review with the whole form of the text in document v5
// (document-schema-v5.md §2 and §3). The preview-lists and review routes keep their answer, so
// these two publish every field of a text block at once: a later widening of an answer is breaking.
// Tables, pictures and footnotes keep their v4 shape, as the reader makes no more of them. The
// lists of values are those of server/domain (contracts import nothing; a test holds them together).

const flag = Type.Optional(Type.Boolean());
const integer = (minimum: number, maximum: number) => Type.Integer({ minimum, maximum });
const Color = literalsOf([
  "yellow",
  "orange",
  "red",
  "pink",
  "purple",
  "blue",
  "lightBlue",
  "teal",
  "green",
  "lime",
  "brown",
  "gold",
  "grey",
]);

const plain = literalsOf([
  "bold",
  "italic",
  "underline",
  "strike",
  "smallCaps",
  "sup",
  "sub",
  "imported",
]);
/** Canonical order MARK_V5_ORDER, each type at most once, "imported" last and always there. */
const Marks = Type.Array(
  Type.Union([
    plain,
    closed({
      type: Type.Literal("underlineStyle"),
      style: literalsOf(["single", "double", "dotted", "dashed", "wavy"]),
      color: Type.Optional(Color),
    }),
    closed({ type: Type.Literal("textColor"), color: Color }),
    closed({ type: Type.Literal("letterSpacing"), twips: integer(-40, 200) }),
    closed({ type: Type.Literal("highlight"), color: Type.String({ minLength: 1 }) }),
    closed({ type: Type.Literal("lang"), lang: Type.String({ minLength: 1 }) }),
    closed({ type: Type.Literal("link"), href: Type.String({ minLength: 1, maxLength: 4096 }) }),
  ]),
  { minItems: 1, uniqueItems: true },
);
const Text = closed({
  type: Type.Literal("text"),
  text: Type.String({ minLength: 1 }),
  marks: Marks,
});
const inline = Type.Array(Type.Union([Text, FootnoteV4, InlineFormulaV5]));

const layoutFields = {
  lineSpacing: Type.Optional(integer(50, 500)),
  spaceBefore: Type.Optional(integer(0, 2880)),
  spaceAfter: Type.Optional(integer(0, 2880)),
  firstLineIndent: Type.Optional(integer(-2835, 2835)),
  keepTogether: flag,
  keepWithNext: flag,
  pageBreakBefore: flag,
  widowControl: flag,
  border: Type.Optional(
    closed({
      sides: Type.Array(literalsOf(["top", "right", "bottom", "left"]), {
        minItems: 1,
        maxItems: 4,
        uniqueItems: true,
      }),
      style: literalsOf(["single", "double", "dotted", "dashed"]),
      width: integer(2, 48),
      color: Type.Optional(Color),
    }),
  ),
  shading: Type.Optional(Color),
};
const layoutOf = (fields: Record<string, TSchema>) =>
  Type.Optional(Type.Object(fields, { additionalProperties: false, minProperties: 1 }));
const layoutV5 = layoutOf(layoutFields);

const RunningPart = Type.Union([
  closed({ type: Type.Literal("text"), text: Type.String({ minLength: 1, maxLength: 400 }) }),
  closed({ type: literalsOf(["chapter", "pageNumber", "pageCount"]) }),
]);
const optionalKeys = <T extends TSchema>(keys: readonly string[], value: T) =>
  Type.Object(Object.fromEntries(keys.map((key) => [key, Type.Optional(value)])), {
    additionalProperties: false,
  });
const RunningPages = optionalKeys(
  ["default", "first", "even"],
  optionalKeys(["left", "center", "right"], Type.Array(RunningPart, { minItems: 1, maxItems: 8 })),
);
const section = Type.Optional(
  Type.Object(
    {
      headers: Type.Optional(RunningPages),
      footers: Type.Optional(RunningPages),
      pageNumbering: Type.Optional(
        closed({
          format: literalsOf(["decimal", "lowerRoman", "upperRoman"]),
          start: Type.Optional(integer(1, 32_767)),
        }),
      ),
      orientation: Type.Optional(literalsOf(["portrait", "landscape"])),
      gutter: Type.Optional(integer(0, 2268)),
    },
    { additionalProperties: false, minProperties: 1 },
  ),
);

// ED-POB-117-SRV: the custom paragraph styles of the DOCX (document-schema-v5.md §2.24).
const paragraphStyleOf = (layout: TSchema) =>
  closed({
    id: NodeId,
    name: Type.String({ minLength: 1, maxLength: 60 }),
    align: Type.Optional(literalsOf(["left", "center", "right", "justify"])),
    indent: Type.Optional(integer(0, 5)),
    layout,
    marks: Type.Optional(
      Type.Array(
        Type.Union([
          literalsOf(["bold", "italic", "underline", "smallCaps"]),
          closed({ type: Type.Literal("textColor"), color: Color }),
          closed({ type: Type.Literal("letterSpacing"), twips: integer(-40, 200) }),
        ]),
        { minItems: 1, uniqueItems: true },
      ),
    ),
  });

/** What the file routes add to the content of the cited ones. */
type Form = {
  /** What stands in a heading beside its text. */
  readonly heading: TSchema;
  readonly layout: TSchema;
  readonly blocks: readonly TSchema[];
  /** What a picture and a table have beside their own fields. */
  readonly figure: Readonly<Record<string, TSchema>>;
};

/** The content with what stands in a line of the body and its sources. */
function contentOf<I extends TSchema, S extends TSchema>(
  inline: I,
  sources: S,
  { heading, layout, blocks, figure }: Form = {
    heading: Text,
    layout: layoutV5,
    blocks: [],
    figure: {},
  },
) {
  const paragraph = closed({
    type: Type.Literal("paragraph"),
    id: NodeId,
    align: Type.Optional(literalsOf(["left", "center", "right", "justify"])),
    indent: Type.Optional(integer(0, 5)),
    layout,
    style: Type.Optional(NodeId),
    definition: Type.Optional(literalsOf(["term", "description"])),
    children: inline,
  });
  const listItem = { id: NodeId, level: Type.Optional(integer(0, 8)), layout, children: inline };
  return closed({
    schemaVersion: Type.Literal(5),
    nodes: Type.Array(
      Type.Union([
        paragraph,
        closed({
          type: Type.Literal("heading"),
          id: NodeId,
          level: Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)]),
          layout,
          section,
          children: Type.Array(heading),
        }),
        closed({
          ...listItem,
          type: Type.Literal("bulletItem"),
          listStyle: Type.Optional(literalsOf(["disc", "circle", "square", "dash"])),
          marker: Type.Optional(Type.String({ minLength: 1, maxLength: 2 })),
          checked: flag,
        }),
        closed({
          ...listItem,
          type: Type.Literal("orderedItem"),
          listStyle: Type.Optional(
            literalsOf([
              "decimalDot",
              "decimalParen",
              "lowerLetterParen",
              "upperLetterDot",
              "lowerRomanDot",
              "upperRomanDot",
              "lowerRomanParens",
              "decimalMultilevel",
            ]),
          ),
          start: Type.Optional(integer(1, 32_767)),
        }),
        closed({ type: Type.Literal("quote"), id: NodeId, layout, children: inline }),
        closed({ type: Type.Literal("formula"), id: NodeId, tex: Type.String({ minLength: 1 }) }),
        closed({ ...TableV4.properties, ...figure }),
        closed({ ...ImageV4.properties, ...figure }),
        ...blocks,
      ]),
      { minItems: 1 },
    ),
    sources,
    paragraphStyles: Type.Optional(
      Type.Array(paragraphStyleOf(layout), { minItems: 1, maxItems: 50 }),
    ),
  });
}

export const ImportContentV5 = contentOf(inline, Type.Array(closed({}), { maxItems: 0 }));

const answerFields = <C extends TSchema>(
  content: C,
  fileFormat: TSchema = Type.Literal("docx"),
) => ({
  importId: ImportId,
  manifestSha256: Sha256,
  source: Type.Literal("import"),
  evidenceKind: Type.Literal("imported"),
  fileFormat,
  content,
  traces: Type.Array(ImportTraceV1, { maxItems: IMPORT_TRACE_KINDS_V1.length }),
  omitted: Type.Array(ImportOmittedV2, { maxItems: IMPORT_OMITTED_KINDS_V2.length }),
  formattingOmitted: Type.Array(FormattingOmitted, { maxItems: MAX_FORMATTING_OMITTED }),
  ...importComments,
  rawByteLength: integer(1, MAX_IMPORT_RAW_BYTES),
  fileName: ImportFileNameV1,
});
const answerOf = <C extends TSchema>(content: C, fileFormat?: TSchema) =>
  closed(answerFields(content, fileFormat));
const answer = answerOf(ImportContentV5);

export const workImportsReviewFullPost = defineRoute({
  id: "work.imports.review-full.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/review-full",
  inventory: "app/api/works/[documentId]/imports/review-full/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.review.post (the same body, gate, limits and refusals, nothing stored), but content is document v5 with the form of the text the reader makes of the DOCX (paragraph align and indent; the marks strike, sup and sub), in the shapes of document-schema-v5.md §2 and §3; a field the reader does not make yet is absent. formattingOmitted lists what the content leaves out.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description: "the review of a DOCX as document v5, nothing stored",
      body: answer,
    },
  ],
  errors: workImportsPreviewPost.errors,
});

export const workImportsPreviewFullPost = defineRoute({
  id: "work.imports.preview-full.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/preview-full",
  inventory: "app/api/works/[documentId]/imports/preview-full/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.review-full.post, but the PNG and JPEG pictures of the DOCX are stored as attachments of the work and come back as image blocks, as work.imports.preview-lists.post does.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description: "the review of a DOCX as document v5, its pictures stored as attachments",
      body: answer,
    },
  ],
  errors: workImportsPreviewPost.errors,
});

// ED-POB-34-SRV: the same with the citations Zotero and Mendeley left in the DOCX
// (document-schema-v5.md §2.12 and §2.13). New routes, as the answers above are closed.

const cited = {
  sourceId: SourceId,
  locator: Type.Optional(SourceText(100)),
  locatorKind: Type.Optional(literalsOf(["page", "chapter", "article", "paragraph", "point"])),
  prefix: Type.Optional(SourceText(200)),
  suffix: Type.Optional(SourceText(200)),
  suppressAuthor: Type.Optional(Type.Literal(true)),
};
const Citation = closed({
  type: Type.Literal("citation"),
  ...cited,
  also: Type.Optional(Type.Array(closed(cited), { minItems: 1, maxItems: 19 })),
});

export const ImportContentCitedV5 = contentOf(
  Type.Array(Type.Union([Text, FootnoteV4, InlineFormulaV5, Citation])),
  Type.Array(WorkSourceRecordV5, { maxItems: 500 }),
);
const citedAnswer = answerOf(ImportContentCitedV5);

export const workImportsReviewCitedPost = defineRoute({
  id: "work.imports.review-cited.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/review-cited",
  inventory: "app/api/works/[documentId]/imports/review-cited/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.review-full.post (the same body, gate, limits and refusals, nothing stored), but a citation that Zotero or Mendeley left in the text of the DOCX is a citation node, and content.sources holds each cited record once. The id of a source depends only on the work and the record, so the same file gives the same ids. A citation that cannot be read whole, that the student edited by hand, or that stands in a heading, a cell or a footnote stays text and is counted in omitted as field. Before the content enters the work the client adds the sources to the list of the work and does not overwrite one that is already there under the same id.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description: "the review of a DOCX as document v5, nothing stored",
      body: citedAnswer,
    },
  ],
  errors: workImportsPreviewPost.errors,
});

export const workImportsPreviewCitedPost = defineRoute({
  id: "work.imports.preview-cited.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/preview-cited",
  inventory: "app/api/works/[documentId]/imports/preview-cited/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.review-cited.post, but the PNG and JPEG pictures of the DOCX are stored as attachments of the work and come back as image blocks, as work.imports.preview-lists.post does.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description: "the review of a DOCX as document v5, its pictures stored as attachments",
      body: citedAnswer,
    },
  ],
  errors: workImportsPreviewPost.errors,
});

// ED-POB-101-SRV and ED-POB-121-SRV: the same with the line breaks, tabs, tab stops and horizontal
// rules of the file (document-schema-v5.md §2.1, §2.18 and §2.36).

const HardBreak = closed({ type: Type.Literal("hardBreak") });
const tabStops = Type.Optional(
  Type.Array(
    closed({
      position: integer(1, 31_680),
      align: literalsOf(["left", "center", "right", "decimal"]),
      leader: Type.Optional(literalsOf(["dots", "dashes", "line"])),
    }),
    { minItems: 1, maxItems: 20 },
  ),
);

export const ImportContentFileV5 = contentOf(
  Type.Array(Type.Union([Text, FootnoteV4, InlineFormulaV5, Citation, HardBreak])),
  Type.Array(WorkSourceRecordV5, { maxItems: 500 }),
  {
    heading: Type.Union([Text, HardBreak]),
    layout: layoutOf({ ...layoutFields, tabStops }),
    blocks: [closed({ type: Type.Literal("horizontalRule"), id: NodeId })],
    // ED-POB-35-SRV: the caption of the file, without its label and number.
    figure: { title: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })) },
  },
);
const fileAnswer = answerOf(ImportContentFileV5, literalsOf(["docx", "odt"]));

export const workImportsReviewFilePost = defineRoute({
  id: "work.imports.review-file.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/review-file",
  inventory: "app/api/works/[documentId]/imports/review-file/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.review-cited.post (the same body, gate, limits and refusals, nothing stored), but a line break in the text of the body is a hardBreak node, a tab stays a tab character, layout.tabStops holds the tab stops of a paragraph or of a custom style, and an empty paragraph of the style Horizontal Line or the line Word draws is a horizontalRule block. Page and column breaks inside a paragraph, and breaks in a cell or a footnote, are still a space and are counted in traces. fileFormat names the format of the file; the server reads only DOCX so far and answers 422 invalid_document for an ODT.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description: "the review of a file as document v5, nothing stored",
      body: fileAnswer,
    },
  ],
  errors: workImportsPreviewPost.errors,
});

export const workImportsPreviewFilePost = defineRoute({
  id: "work.imports.preview-file.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/preview-file",
  inventory: "app/api/works/[documentId]/imports/preview-file/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.review-file.post, but the PNG and JPEG pictures of the file are stored as attachments of the work and come back as image blocks, as work.imports.preview-lists.post does.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description: "the review of a file as document v5, its pictures stored as attachments",
      body: fileAnswer,
    },
  ],
  errors: workImportsPreviewPost.errors,
});

// ED-POB-114-SRV, 116 and 117: an ODT as document v5. Its own path, because the routes above are
// published as routes that refuse an ODT.
export const workImportsReviewOdtPost = defineRoute({
  id: "work.imports.review-odt.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/review-odt",
  inventory: "app/api/works/[documentId]/imports/review-odt/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.review-file.post (the same body, gate, limits, refusals and answer, nothing stored), but the file is an ODT and fileFormat is odt. Its comments are only counted, its pictures are left out and its citations stay text; any other file is 422 invalid_document.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description: "the review of an ODT as document v5, nothing stored",
      body: fileAnswer,
    },
  ],
  errors: workImportsPreviewPost.errors,
});

// ED-POB-62-SRV: the same file prepared for confirmation, with everything preview-file reads.
export const workImportsFilePost = defineRoute({
  id: "work.imports.file.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/file",
  inventory: "app/api/works/[documentId]/imports/file/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.preview-file.post (the same body, gate, limits, refusals and content, the pictures stored as attachments), but the import waits for the student's confirmation, as the one of work.imports.post does: the answer is 201 with baseRevision and expiresAt (60 minutes) too, and work.imports.confirm.post confirms it with its importId and manifestSha256. A repeat with the same requestKey gives the same import and the same content. citations: false leaves every citation as the text Word shows, without sources. Only a DOCX; any other file is 422 invalid_document.",
  request: {
    ...previewRequest,
    body: closed({
      ...previewRequest.body.properties,
      requestKey: RequestKeyKeptWithRecord,
      citations: flag,
    }),
  },
  responses: [
    {
      status: 201,
      description: "the import of a DOCX as document v5, waiting for the student's confirmation",
      body: closed({
        ...answerFields(ImportContentFileV5),
        baseRevision: integer(0, Number.MAX_SAFE_INTEGER),
        expiresAt: Instant,
      }),
    },
  ],
  errors: workImportsPreviewPost.errors,
});

export const importV5Routes = [
  workImportsReviewFullPost,
  workImportsPreviewFullPost,
  workImportsReviewCitedPost,
  workImportsPreviewCitedPost,
  workImportsReviewFilePost,
  workImportsPreviewFilePost,
  workImportsReviewOdtPost,
  workImportsFilePost,
] as const;
