import { Type } from "@sinclair/typebox";

import {
  ImportConfirmBodyV1,
  ImportConfirmResponseV1,
  ImportFileNameV1,
  ImportOmittedV2,
  ImportTraceV1,
  IMPORT_COMMENT_UNREAD,
  IMPORT_OMITTED_KINDS_V2,
  IMPORT_TRACE_KINDS_V1,
  MAX_IMPORT_COMMENT_QUOTE,
  MAX_IMPORT_COMMENT_TEXT,
  MAX_IMPORT_COMMENTS,
  MAX_IMPORT_RAW_BYTES,
  SHA256_HEX_PATTERN,
  UUID_V4_PATTERN,
} from "../import/index.ts";
import { closed, defineRoute, error } from "../schema/index.ts";

import { RequestKeyKeptWithRecord } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-1803 (M8.2 and M8.2b, DAN-396; D-282, D-290 to D-292; contract
// docs/adr/import-contract.md, SRV-1801): a DOCX or PDF import into a work. The
// student owner sends the file; the server reads it (limits, package rules,
// no macro, embedded object or external resource), builds the manifest
// ductus-import-manifest-v1 with its three hashes and answers a preview: the
// content as document v2, marked evidenceKind "imported" and source "import",
// never "observed". Nothing enters the work until the student confirms the
// reviewed manifest hash; the confirmation is idempotent and gives the one
// event of the import. Only while the current version of the assignment has
// "Dopušten uvoz" on (off by default; a new version may only turn it off) and
// the work is not submitted. Identity, role, institution, revision and time
// never come from the body. Written through collaboration.import_gate,
// prepare_import and confirm_import (server/database/import).

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const END = "(?![\\s\\S])";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as live.ts). */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
export const ImportId = Type.String({ pattern: UUID_V4_PATTERN });
export const Sha256 = Type.String({ pattern: SHA256_HEX_PATTERN });
export const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});

/** Standard Base64 of at most MAX_IMPORT_RAW_BYTES bytes. */
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_IMPORT_RAW_BYTES / 3);
const FileBase64 = Type.String({
  minLength: 4,
  maxLength: MAX_BASE64_LENGTH,
  pattern: "^[A-Za-z0-9+/]+={0,2}(?![\\s\\S])",
});
/** The name as the client had it; the server keeps only its normalised form (D-292). */
const MAX_RAW_FILE_NAME_LENGTH = 1024;

// Document v2 as an import builds it: paragraphs, headings 1 to 3, list items
// and quotes of text with bold and italic; no citation and no source.
export const NodeId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});
const Text = closed({
  type: Type.Literal("text"),
  text: Type.String({ minLength: 1 }),
  /** Canonical order: bold before italic, each at most once. */
  marks: Type.Array(Type.Union([Type.Literal("bold"), Type.Literal("italic")]), {
    maxItems: 2,
    uniqueItems: true,
  }),
});
const children = Type.Array(Text);
const Block = Type.Union([
  closed({ type: Type.Literal("paragraph"), id: NodeId, children }),
  closed({
    type: Type.Literal("heading"),
    id: NodeId,
    level: Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)]),
    children,
  }),
  closed({ type: Type.Literal("bulletItem"), id: NodeId, children }),
  closed({ type: Type.Literal("quote"), id: NodeId, children }),
]);
/** Document v2 as an import builds it (also the content of a milestone version, PROC-KT-SRV). */
export const ImportContentV2 = closed({
  schemaVersion: Type.Literal(2),
  nodes: Type.Array(Block, { minItems: 1 }),
  sources: Type.Array(closed({}), { maxItems: 0 }),
});

const params = closed({ documentId: WorkId });
const confirmParams = closed({ documentId: WorkId, importId: ImportId });

/** What the import and both previews take; only the import, which stores a row, takes a key too. */
const fileFields = {
  fileBase64: FileBase64,
  fileName: Type.Union([Type.String({ maxLength: MAX_RAW_FILE_NAME_LENGTH }), Type.Null()]),
};
const FILE_BODY_BYTES = MAX_BASE64_LENGTH + MAX_RAW_FILE_NAME_LENGTH * 6 + 64;
export const previewRequest = {
  params,
  contentType: "application/json",
  maxBodyBytes: FILE_BODY_BYTES,
  body: closed(fileFields),
} as const;

/**
 * ED-POB-36-SRV: the comments of the DOCX for the student who sent it, in the answers to
 * the file alone: the import, the reviews and the previews with lists. No other route carries them and
 * nothing stores them. No author, initials or date (K8).
 */
export const importComments = {
  comments: Type.Optional(
    Type.Array(
      closed({
        nodeId: Type.Union([Type.String({ pattern: UUID_V4_PATTERN }), Type.Null()], {
          description:
            "the id of the block of content the comment starts in (the table for a comment in a cell); null when it stands in none, as in a header or a footnote",
        }),
        quote: Type.Union(
          [Type.String({ minLength: 1, maxLength: MAX_IMPORT_COMMENT_QUOTE }), Type.Null()],
          { description: "the commented text; null when the comment has none" },
        ),
        text: Type.String({
          minLength: 1,
          maxLength: MAX_IMPORT_COMMENT_TEXT,
          description: "plain text, paragraphs joined by a line feed; never markup",
        }),
        shortened: Type.Boolean({ description: "whether text or quote was cut" }),
      }),
      {
        maxItems: MAX_IMPORT_COMMENTS,
        description:
          "Since API 1.594.0: the open comments of the DOCX, in the order of the text, those without a block last. Without the author, the initials and the date, and not stored. Absent for a PDF and from an older server.",
      },
    ),
  ),
  commentsUnread: Type.Optional(
    Type.Array(
      closed({
        reason: Type.Union(IMPORT_COMMENT_UNREAD.map((reason) => Type.Literal(reason))),
        count: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
      }),
      {
        maxItems: IMPORT_COMMENT_UNREAD.length,
        description:
          "Since API 1.594.0: the comments of the DOCX not in comments, by reason, each at most once: without text, past a bound of the list or of a text, a reply, or marked as resolved in Word. Absent for a PDF and from an older server.",
      },
    ),
  ),
};

export const workImportsPost = defineRoute({
  id: "work.imports.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports",
  inventory: "app/api/works/[documentId]/imports/route.ts",
  access: "student_owner",
  summary:
    "The student owner sends a DOCX or PDF as standard Base64, at most 2 MiB (2 097 152 bytes), with the file name or null, as application/json. The server reads the DOCX or the PDF text layer within the import limits. Active content is refused. 201 is a preview: importId, SHA-256 of the canonical manifest ductus-import-manifest-v1, source import, evidenceKind imported, fileFormat, content as document v2, DOCX traces (empty for PDF), rawByteLength, the normalised file name or null, baseRevision and expiresAt (60 minutes). Confirm it with work.imports.confirm.post. A file above the limit is 413 body_too_large, a PDF without text is 422 pdf_no_text_layer, other reader refusals are 422 invalid_document, and an assignment without import allowed or a submitted work is 403 import_not_allowed. A teacher, another's, an unknown or a malformed work is 404.",
  request: {
    params,
    contentType: "application/json",
    // ARH-S9b: unchanged, a new limit breaks clients. The key's 52 bytes fit in the room for a
    // file name, which counts six bytes for every character.
    maxBodyBytes: FILE_BODY_BYTES,
    body: closed({ ...fileFields, requestKey: RequestKeyKeptWithRecord }),
  },
  responses: [
    {
      status: 201,
      description: "the preview of the import, waiting for the student's confirmation",
      body: closed({
        importId: ImportId,
        manifestSha256: Sha256,
        source: Type.Literal("import"),
        evidenceKind: Type.Literal("imported"),
        fileFormat: Type.Union([Type.Literal("docx"), Type.Literal("pdf")]),
        content: ImportContentV2,
        traces: Type.Array(ImportTraceV1, { maxItems: IMPORT_TRACE_KINDS_V1.length }),
        ...importComments,
        rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
        fileName: ImportFileNameV1,
        baseRevision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        expiresAt: Instant,
      }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(422, "invalid_document"),
    error(422, "pdf_no_text_layer"),
    error(403, "import_not_allowed"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const workImportsConfirmPost = defineRoute({
  id: "work.imports.confirm.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/{importId}/confirm",
  inventory: "app/api/works/[documentId]/imports/[importId]/confirm/route.ts",
  access: "student_owner",
  summary:
    "The student owner confirms a reviewed import: {importId, manifestSha256} as application/json, at most 1 KiB, the importId equal to the one in the path. The first confirmation and every retry answer the same 200 {importId, eventId}: one import gives exactly one event, also when two tabs confirm at once. Another's, a teacher's, an unknown or a malformed import is 404 import_not_found; another reviewed hash 409 import_manifest_mismatch; after 60 minutes 410 import_expired; an assignment that no longer allows import or a submitted work 403 import_not_allowed; a revision committed since the preview 409 import_revision_changed. A confirmed import stays confirmed.",
  request: {
    params: confirmParams,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: ImportConfirmBodyV1,
  },
  responses: [
    {
      status: 200,
      description: "confirmed, or the same confirmation again",
      body: ImportConfirmResponseV1,
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "import_not_found"),
    error(409, "import_manifest_mismatch"),
    error(410, "import_expired"),
    error(403, "import_not_allowed"),
    error(409, "import_revision_changed"),
    error(503, "unavailable"),
  ],
});

// Document v4 as the DOCX import builds it (UVOZ-DOCX-FUSNOTE-SRV): the v2
// blocks with footnote atoms beside the text, and tables of plain text cells.
// Every text carries the mark "imported" (document v4 §3.1).
const TextV4 = closed({
  type: Type.Literal("text"),
  text: Type.String({ minLength: 1 }),
  /** Canonical order: bold, italic, imported; imported always last and always there. */
  marks: Type.Array(
    Type.Union([Type.Literal("bold"), Type.Literal("italic"), Type.Literal("imported")]),
    { minItems: 1, maxItems: 3, uniqueItems: true },
  ),
});
/** Plain text of the footnote, 1 to 2000 code points, no white space at either end. */
export const FootnoteV4 = closed({
  type: Type.Literal("footnote"),
  text: Type.String({ minLength: 1, maxLength: 4000 }),
});
const inlineV4 = Type.Array(Type.Union([TextV4, FootnoteV4]));
const CellIndex = Type.Integer({ minimum: 0, maximum: 2999 });
const CellSpan = Type.Integer({ minimum: 1, maximum: 3000 });
const BlockV4 = Type.Union([
  closed({ type: Type.Literal("paragraph"), id: NodeId, children: inlineV4 }),
  closed({
    type: Type.Literal("heading"),
    id: NodeId,
    level: Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)]),
    children: Type.Array(TextV4),
  }),
  closed({ type: Type.Literal("bulletItem"), id: NodeId, children: inlineV4 }),
  closed({ type: Type.Literal("quote"), id: NodeId, children: inlineV4 }),
  closed({
    type: Type.Literal("table"),
    id: NodeId,
    /** At most 3000 cells, every row as wide as the first; a cell is "" or 1 to 1000 code points. */
    rows: Type.Array(Type.Array(Type.String({ maxLength: 2000 }), { minItems: 1 }), {
      minItems: 1,
    }),
    header: Type.Boolean(),
    stripes: Type.Boolean(),
    landscape: Type.Boolean(),
    merges: Type.Optional(
      Type.Array(
        closed({ column: CellIndex, columnSpan: CellSpan, row: CellIndex, rowSpan: CellSpan }),
        { minItems: 1 },
      ),
    ),
  }),
]);
const ContentV4 = closed({
  schemaVersion: Type.Literal(4),
  nodes: Type.Array(BlockV4, { minItems: 1 }),
  sources: Type.Array(closed({}), { maxItems: 0 }),
});

/**
 * UVOZ-SLIKA: a picture of the DOCX stored as an attachment of the work (PNG or JPEG), as the
 * v4 image block; the alt text of the DOCX is not carried (document v4 has no alt field). No crop, title or source.
 */
export const ImageV4 = closed({
  type: Type.Literal("image"),
  id: NodeId,
  attachmentId: NodeId,
  attachmentSha256: Sha256,
  widthPercent: Type.Integer({ minimum: 20, maximum: 100 }),
  align: Type.Literal("center"),
  landscape: Type.Boolean(),
});
const ContentV4Images = closed({
  schemaVersion: Type.Literal(4),
  nodes: Type.Array(Type.Union([ImageV4, ...BlockV4.anyOf]), { minItems: 1 }),
  sources: Type.Array(closed({}), { maxItems: 0 }),
});

/**
 * ED-POB-120-SRV: document v5 as the DOCX import builds it: the blocks above with the lists of the
 * file (document-schema-v5.md §2.16 and §2.17), and everything the reader makes of the text: the
 * underline and the equations as formula atoms and blocks. The styles and the largest start are
 * those of server/domain (contracts import nothing; the test of this route holds them together).
 */
export const literalsOf = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));
const TextV5 = closed({
  type: Type.Literal("text"),
  text: Type.String({ minLength: 1 }),
  /** Canonical order: bold, italic, underline, imported; imported always last and always there. */
  marks: Type.Array(literalsOf(["bold", "italic", "underline", "imported"]), {
    minItems: 1,
    maxItems: 4,
    uniqueItems: true,
  }),
});
export const InlineFormulaV5 = closed({
  type: Type.Literal("inlineFormula"),
  tex: Type.String({ minLength: 1 }),
});
const inlineV5 = Type.Array(Type.Union([TextV5, FootnoteV4, InlineFormulaV5]));
const listItem = {
  id: NodeId,
  level: Type.Optional(Type.Integer({ minimum: 0, maximum: 8 })),
  children: inlineV5,
};
export const TableV4 = BlockV4.anyOf[4];
const ContentV5Lists = closed({
  schemaVersion: Type.Literal(5),
  nodes: Type.Array(
    Type.Union([
      closed({ type: Type.Literal("paragraph"), id: NodeId, children: inlineV5 }),
      closed({
        type: Type.Literal("heading"),
        id: NodeId,
        level: Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)]),
        children: Type.Array(TextV5),
      }),
      closed({
        ...listItem,
        type: Type.Literal("bulletItem"),
        listStyle: Type.Optional(literalsOf(["disc", "circle", "square", "dash"])),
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
          ]),
        ),
        start: Type.Optional(Type.Integer({ minimum: 1, maximum: 32_767 })),
      }),
      closed({ type: Type.Literal("quote"), id: NodeId, children: inlineV5 }),
      closed({
        type: Type.Literal("formula"),
        id: NodeId,
        tex: Type.String({ minLength: 1 }),
      }),
      TableV4,
      ImageV4,
    ]),
    { minItems: 1 },
  ),
  sources: Type.Array(closed({}), { maxItems: 0 }),
});

// UVOZ-DOCX-FUSNOTE-SRV (Daniel's decision of 30. 11. 2026, Ductus#2063; ADR
// docs/adr/import-manifest-v2.md §5): an additive route beside
// work.imports.post, which stays as it is. The student owner sends a DOCX;
// the server reads it into document v4 with footnotes and tables, builds the
// manifest ductus-import-manifest-v2 and answers what the content left out,
// by kind and number, for review before an import. Nothing is stored: the
// database takes only manifest v1 until its own step (ADR §5), so this
// preview cannot be confirmed yet. The same gate as work.imports.post.
export const workImportsPreviewPost = defineRoute({
  id: "work.imports.preview.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/preview",
  inventory: "app/api/works/[documentId]/imports/preview/route.ts",
  access: "student_owner",
  summary:
    "The student owner sends a DOCX as standard Base64, at most 2 MiB (2 097 152 bytes), with the file name or null, as application/json, the same body as work.imports.post. The server reads it within the import limits into document v4: footnotes as footnote atoms, tables as tables, every text marked imported. 200 is a review that stores nothing: importId and SHA-256 of the canonical manifest ductus-import-manifest-v2, source import, evidenceKind imported, fileFormat docx, content as document v4, the traces, what the content left out as {omittedKind, count} in canonical order (comment, endnote, equation, field, footnote, headerFooter, image, table, textBox), rawByteLength and the normalised file name or null. It cannot be confirmed yet; an import still goes through work.imports.post. A file above the limit is 413 body_too_large, a PDF, an ODT and every other reader refusal 422 invalid_document, an assignment without import allowed or a submitted work 403 import_not_allowed. A teacher, another's, an unknown or a malformed work is 404.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description: "the review of a DOCX read as document v4, nothing stored",
      body: closed({
        importId: ImportId,
        manifestSha256: Sha256,
        source: Type.Literal("import"),
        evidenceKind: Type.Literal("imported"),
        fileFormat: Type.Literal("docx"),
        content: ContentV4,
        traces: Type.Array(ImportTraceV1, { maxItems: IMPORT_TRACE_KINDS_V1.length }),
        omitted: Type.Array(ImportOmittedV2, { maxItems: IMPORT_OMITTED_KINDS_V2.length }),
        rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
        fileName: ImportFileNameV1,
      }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(422, "invalid_document"),
    error(403, "import_not_allowed"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// UVOZ-SLIKA-SRV (Daniel 18. 12. 2026.: "slike se više ne gube"): the same review as
// work.imports.preview.post, which stays as it is (widening its content is breaking), but the
// PNG and JPEG pictures of the file are stored as attachments of the work, through the path and
// bounds of the attachment upload, and come back as image blocks after their paragraph (the alt
// text of the DOCX is not carried: document v4 has no alt field). A picture the store does not take (another type, over 5 MiB,
// over 50 pictures or 20 MiB in the file, a bound of the work) stays counted as `image` in omitted.
// The only write is the attachment, which is append-only; the same bytes again are the same row.
export const workImportsPreviewImagesPost = defineRoute({
  id: "work.imports.preview-images.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/preview-images",
  inventory: "app/api/works/[documentId]/imports/preview-images/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.preview.post (the same body, gate, limits and refusals), but the PNG and JPEG pictures of the DOCX, each up to 5 MiB, at most 50 different ones and 20 MiB in all, are stored as attachments of the work through the path of the attachment upload (metadata removed, the quota of the work held), and content has an image block after the paragraph that held each: attachmentId, attachmentSha256, widthPercent, align center; the alt text of the DOCX is not carried, as document v4 has no alt field (a decision of the owner). A picture the store does not take stays counted as image in omitted. The only write is the append-only attachment; the same bytes again are the same attachment. Still nothing of the import itself is stored and it cannot be confirmed yet.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description:
        "the review of a DOCX read as document v4 with its pictures stored as attachments of the work",
      body: closed({
        importId: ImportId,
        manifestSha256: Sha256,
        source: Type.Literal("import"),
        evidenceKind: Type.Literal("imported"),
        fileFormat: Type.Literal("docx"),
        content: ContentV4Images,
        traces: Type.Array(ImportTraceV1, { maxItems: IMPORT_TRACE_KINDS_V1.length }),
        omitted: Type.Array(ImportOmittedV2, { maxItems: IMPORT_OMITTED_KINDS_V2.length }),
        rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
        fileName: ImportFileNameV1,
      }),
    },
  ],
  errors: workImportsPreviewPost.errors,
});

// ED-POB-120-SRV: the review of work.imports.preview-images.post with the lists of the DOCX, as
// document v5. A route of its own: widening the content of the routes above is breaking, and the
// editor must know the list fields before it asks. The same gate, bounds and picture store.
export const workImportsPreviewListsPost = defineRoute({
  id: "work.imports.preview-lists.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/preview-lists",
  inventory: "app/api/works/[documentId]/imports/preview-lists/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.preview-images.post (the same body, gate, limits, refusals and pictures stored as attachments), but content is document v5 and keeps the lists of the DOCX: a numbered paragraph is an orderedItem and a bulleted one a bulletItem, each with its level 0 to 8 (absent is 0), listStyle when its marker is not the usual one of the level, and start on a numbered item where the number Word shows is not the next one of the list. Underline stays a mark and an equation a formula, inline or a block. A number format document v5 does not have takes the nearest marker, a bullet it does not have the usual one of the level, and a list from 0 begins at 1. The manifest names content schema version 5. Nothing of the import itself is stored and it cannot be confirmed yet.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description:
        "the review of a DOCX read as document v5 with its lists, its pictures stored as attachments of the work",
      body: closed({
        importId: ImportId,
        manifestSha256: Sha256,
        source: Type.Literal("import"),
        evidenceKind: Type.Literal("imported"),
        fileFormat: Type.Literal("docx"),
        content: ContentV5Lists,
        traces: Type.Array(ImportTraceV1, { maxItems: IMPORT_TRACE_KINDS_V1.length }),
        omitted: Type.Array(ImportOmittedV2, { maxItems: IMPORT_OMITTED_KINDS_V2.length }),
        rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
        fileName: ImportFileNameV1,
        ...importComments,
      }),
    },
  ],
  errors: workImportsPreviewPost.errors,
});

/** The most kinds one review lists in formattingOmitted. */
export const MAX_FORMATTING_OMITTED = 32;
/**
 * UVOZ-IZOSTAVLJENO-SRV: one kind of formatting the content leaves out. `kind` is a code and not a
 * closed list, so the server can name a new kind without a change of the contract; a client shows
 * one it does not know under a general name. The kinds are in docs/contracts/import-preview-v4.md.
 */
export const FormattingOmitted = closed({
  kind: Type.String({ pattern: "^[a-z][A-Za-z0-9]{0,63}$" }),
  count: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
});

// UVOZ-PREGLED-BEZ-SLIKA-SRV: the review of work.imports.preview-lists.post before the student
// decides, so it writes nothing at all: the pictures are only counted. The same request and answer.
export const workImportsReviewPost = defineRoute({
  id: "work.imports.review.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/review",
  inventory: "app/api/works/[documentId]/imports/review/route.ts",
  access: "student_owner",
  summary:
    "As work.imports.preview-lists.post (the same body, gate, limits, refusals and shape of the answer, content as document v5 with the lists of the DOCX), but nothing is stored, no attachment either: content has no image block and every picture of the DOCX is counted as image in omitted, also one that work.imports.preview-lists.post would store. It is the review to show before the student decides; work.imports.preview-lists.post then answers the content with its pictures. Every call gives a new importId and new block ids. It cannot be confirmed.",
  request: previewRequest,
  responses: [
    {
      status: 200,
      description:
        "the review of a DOCX read as document v5 with its lists, its pictures counted as left out, nothing stored",
      body: closed({
        ...workImportsPreviewListsPost.responses[0].body.properties,
        formattingOmitted: Type.Optional(
          Type.Array(FormattingOmitted, {
            maxItems: MAX_FORMATTING_OMITTED,
            description:
              "Since API 1.511.0: the formatting of the DOCX the content does not carry, each kind at most once, in code unit order of kind; [] when there is none. Absent from an older server.",
          }),
        ),
      }),
    },
  ],
  errors: workImportsPreviewPost.errors,
});

/** The most imports of one work the list returns (the newest). */
export const MAX_LISTED_IMPORTS = 200;

// SRV-F4-PM2-R14-SRV (F4 row PM2-R14, M8.13 "Povijest dokumenta"; Daniel's
// decision of 26. 11. 2026, Ductus#2059 c.7202802486): the list of the imports
// of a work, only their metadata and never a manifest, a hash or any content.
// The same answer for both roles (D-198 item 6): the student who owns the work
// and a teacher of its assignment, decided from the relation (C-23).
export const workImportsGet = defineRoute({
  id: "work.imports.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/imports",
  inventory: "app/api/works/[documentId]/imports/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The imports prepared into a work, newest first, at most 200: for each the importId, importKind, fileFormat, rawByteLength, the normalised file name or null, baseRevision, preparedAt and its state (pending, confirmed or expired after 60 minutes); confirmedAt and the one eventId only for a confirmed import, else null. Never the content, the manifest or a hash of the file. The same answer for the student who owns the work and for a teacher of its assignment; another student, a teacher of another course, an unknown or a malformed work all read the same 404. The list is empty while nothing was imported. The read writes nothing in the access log.",
  request: { params },
  responses: [
    {
      status: 200,
      description: "the imports of the work, newest first",
      body: closed({
        imports: Type.Array(
          closed({
            importId: ImportId,
            importKind: Type.Union([Type.Literal("file-upload"), Type.Literal("cloud-version")]),
            fileFormat: Type.Union([Type.Literal("docx"), Type.Literal("pdf")]),
            rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
            fileName: ImportFileNameV1,
            baseRevision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
            preparedAt: Instant,
            state: Type.Union([
              Type.Literal("pending"),
              Type.Literal("confirmed"),
              Type.Literal("expired"),
            ]),
            confirmedAt: Type.Union([Instant, Type.Null()]),
            eventId: Type.Union([ImportId, Type.Null()]),
          }),
          { maxItems: MAX_LISTED_IMPORTS },
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

const StudioBlockId = Type.String({ pattern: "^blk_[a-f0-9]{32}$" });
const StudioReceipt = { importId: ImportId, packageHash: Sha256 };
const StudioIds = Type.Array(StudioBlockId, { maxItems: 500 });
const StudioMoment = closed({
  at: Instant,
  hash: Sha256,
  timing: Type.Union([
    Type.Literal("recorded"),
    Type.Literal("file-mtime"),
    Type.Literal("estimated"),
    Type.Literal("sample"),
  ]),
});
export const workImportsStudioPost = defineRoute({
  id: "work.imports.studio.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/imports/studio",
  inventory: "app/api/works/[documentId]/imports/studio/route.ts",
  access: "student_owner",
  summary:
    "Confirm an explicitly reviewed Studio v1 package in an editable work. Returns a receipt for the package hash and the accepted and skipped block identifiers. A retry in that work returns the same partition. The server stores only provenance, never the ZIP or its attachments.",
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: MAX_BASE64_LENGTH + 256,
    body: closed({ fileBase64: FileBase64, packageHash: Sha256 }),
  },
  responses: [
    {
      status: 200,
      description: "Studio receipt or the same receipt again",
      body: closed({
        ...StudioReceipt,
        acceptedIds: StudioIds,
        skippedIds: StudioIds,
        repeated: Type.Boolean(),
      }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(422, "invalid_document"),
    error(403, "import_not_allowed"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});
export const workImportsStudioGet = defineRoute({
  id: "work.imports.studio.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/imports/studio/blocks/{blockId}",
  inventory: "app/api/works/[documentId]/imports/studio/blocks/[blockId]/route.ts",
  access: "student_owner",
  summary:
    "Read the provenance of a Studio block as the student owner only. Client-reported export time is distinct from the server receipt time. No content or project identifiers are returned.",
  request: { params: closed({ documentId: WorkId, blockId: StudioBlockId }) },
  responses: [
    {
      status: 200,
      description: "Owner-only Studio block receipt",
      body: closed({
        ...StudioReceipt,
        blockId: StudioBlockId,
        kind: Type.Union([
          Type.Literal("text"),
          Type.Literal("sketch"),
          Type.Literal("ink"),
          Type.Literal("model"),
          Type.Literal("code"),
          Type.Literal("image"),
        ]),
        hash: Sha256,
        exportedAt: Instant,
        importedAt: Instant,
        history: Type.Union([Type.Array(StudioMoment, { maxItems: 50000 }), Type.Null()]),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const importRoutes = [
  workImportsPost,
  workImportsConfirmPost,
  workImportsGet,
  workImportsPreviewPost,
  workImportsPreviewImagesPost,
  workImportsPreviewListsPost,
  workImportsReviewPost,
  workImportsStudioPost,
  workImportsStudioGet,
] as const;
