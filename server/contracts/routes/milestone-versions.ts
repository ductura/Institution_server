import { Type } from "@sinclair/typebox";

import {
  ImportFileFactsV1,
  MAX_IMPORT_RAW_BYTES,
  SHA256_HEX_PATTERN,
  UUID_V4_PATTERN,
} from "../import/index.ts";
import { closed, defineRoute, error } from "../schema/index.ts";

import { ImportContentV2 } from "./import.ts";
import { RequestKeyWithoutConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { WorkId } from "./versions.ts";
import { CompareBlock } from "./work-compare.ts";
import { WorkMilestoneId } from "./work-milestones.ts";

// PROC-KT-SRV kontrolne-tocke-uvoz-verzije (Daniel 8. 12. 2026.; contract
// docs/contracts/milestone-versions-v1.md, migration
// 20261221780000_milestone_import_version.sql): checkpoints for a work written
// outside Ductura (Word, LibreOffice). The student who owns a work uploads a
// version of it as DOCX or ODT against a milestone of its assignment; the
// server reads it with the existing readers (server/import) into document v2
// and answers a preview, which the student confirms (as work.imports.*). A
// confirmed version stays the student's own until the student sends it for
// review; only then may a teacher of the assignment see it (C-19, D-202). Both
// see the same list and the same block comparison of two versions (C-4), built
// with the comparison of SRV-9E (server/evidence/compare). Every version is an
// import (C-45: source "import", evidenceKind "imported"), never a revision of
// the record, never replayed and never reconstructed. The file name and every
// other metadata of the file are never read or kept (manifest M1, M16). No
// mark, threshold, colour or percentage (C-6 to C-8). Identity, role,
// institution and time never come from the body.

/** The most versions the list returns (the newest). */
export const MAX_LISTED_MILESTONE_VERSIONS = 200;

const VersionId = Type.String({ pattern: UUID_V4_PATTERN });
const Sha256 = Type.String({ pattern: SHA256_HEX_PATTERN });
const END = "(?![\\s\\S])";
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
/** A whole UTC minute (D-24). */
const Minute = Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z${END}` });
const FileFormat = Type.Union([Type.Literal("docx"), Type.Literal("odt")]);
/** Standard Base64 of at most MAX_IMPORT_RAW_BYTES bytes. */
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_IMPORT_RAW_BYTES / 3);
const FileBase64 = Type.String({
  minLength: 4,
  maxLength: MAX_BASE64_LENGTH,
  pattern: "^[A-Za-z0-9+/]+={0,2}(?![\\s\\S])",
});

const milestoneParams = closed({ documentId: WorkId, milestoneId: WorkMilestoneId });
const versionParams = closed({
  documentId: WorkId,
  milestoneId: WorkMilestoneId,
  versionId: VersionId,
});
const workParams = closed({ documentId: WorkId });

export const workMilestoneVersionsPost = defineRoute({
  id: "work.milestone-versions.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/milestones/{milestoneId}/versions",
  inventory: "app/api/works/[documentId]/milestones/[milestoneId]/versions/route.ts",
  access: "student_owner",
  summary:
    "The student owner uploads a version of the work written outside Ductura against a milestone of its assignment: exactly {fileBase64}, a DOCX or ODT as standard Base64, at most 2 MiB (2 097 152 bytes), as application/json; no file name is sent or read. The server reads it with the import readers into document v2 and keeps it for review. 201 is a preview: versionId, milestoneId, SHA-256 of the content, source import, evidenceKind imported, fileFormat, content as document v2, rawByteLength and expiresAt (60 minutes). Confirm it with work.milestone-versions.confirm.post. A file above the limit is 413 body_too_large, a PDF or another reader refusal 422 invalid_document, a submitted work 403 import_not_allowed. A teacher, another's, an unknown or a malformed work and a milestone of another assignment are 404.",
  request: {
    params: milestoneParams,
    contentType: "application/json",
    // ARH-S9b: unchanged, a new limit breaks clients. With a request key the body of a file within
    // the last five bytes of the 2 MiB limit is five bytes too long and is refused as too large.
    maxBodyBytes: MAX_BASE64_LENGTH + 64,
    body: closed({ fileBase64: FileBase64, requestKey: RequestKeyWithoutConflict }),
  },
  responses: [
    {
      status: 201,
      description: "the preview of the version, waiting for the student's confirmation",
      body: closed({
        versionId: VersionId,
        milestoneId: WorkMilestoneId,
        contentSha256: Sha256,
        source: Type.Literal("import"),
        evidenceKind: Type.Literal("imported"),
        fileFormat: FileFormat,
        content: ImportContentV2,
        rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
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
    error(403, "import_not_allowed"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const workMilestoneVersionsConfirmPost = defineRoute({
  id: "work.milestone-versions.confirm.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/milestones/{milestoneId}/versions/{versionId}/confirm",
  inventory:
    "app/api/works/[documentId]/milestones/[milestoneId]/versions/[versionId]/confirm/route.ts",
  access: "student_owner",
  summary:
    "The student owner confirms a reviewed version: exactly {contentSha256} as application/json, at most 1 KiB. The first confirmation and every retry answer the same 200 {versionId, confirmedMinute}. Another's, a teacher's, an unknown or a malformed version, or one under another milestone, is 404 import_not_found; another reviewed hash 409 import_manifest_mismatch; after 60 minutes 410 import_expired; a submitted work 403 import_not_allowed. A confirmed version stays confirmed and is the student's own until it is sent for review.",
  request: {
    params: versionParams,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ contentSha256: Sha256 }),
  },
  responses: [
    {
      status: 200,
      description: "confirmed, or the same confirmation again",
      body: closed({ versionId: VersionId, confirmedMinute: Minute }),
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
    error(503, "unavailable"),
  ],
});

export const workMilestoneVersionsSharePost = defineRoute({
  id: "work.milestone-versions.share.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/milestones/{milestoneId}/versions/{versionId}/share",
  inventory:
    "app/api/works/[documentId]/milestones/[milestoneId]/versions/[versionId]/share/route.ts",
  access: "student_owner",
  summary:
    "The student owner sends a confirmed version for review: exactly {} as application/json. From then on a teacher of the assignment sees it in work.milestone-versions.get and may compare it; a version once sent stays sent. 200 {versionId, sharedMinute}, the same on every retry. Another's, a teacher's, an unknown, a malformed or an unconfirmed version, or one under another milestone, is 404.",
  request: {
    params: versionParams,
    contentType: "application/json",
    maxBodyBytes: 64,
    body: Type.Object({}, { maxProperties: 0 }),
  },
  responses: [
    {
      status: 200,
      description: "sent for review, or sent before",
      body: closed({ versionId: VersionId, sharedMinute: Minute }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const workMilestoneVersionsGet = defineRoute({
  id: "work.milestone-versions.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/milestone-versions",
  inventory: "app/api/works/[documentId]/milestone-versions/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The confirmed versions of a work uploaded against its milestones, newest first, at most 200: for each the versionId, milestoneId, source import, evidenceKind imported, fileFormat, rawByteLength, confirmedMinute and sharedMinute (null while not sent for review). The student owner sees every confirmed version; a teacher of the assignment only those sent for review, each with the same fields as the owner sees. Never the content or a hash. Another student, a teacher of another course, an unknown or a malformed work all read the same 404. The list is empty while nothing is there.",
  request: { params: workParams },
  responses: [
    {
      status: 200,
      description: "the versions the caller may see, newest first",
      body: closed({
        versions: Type.Array(
          closed({
            versionId: VersionId,
            milestoneId: WorkMilestoneId,
            source: Type.Literal("import"),
            evidenceKind: Type.Literal("imported"),
            fileFormat: FileFormat,
            rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
            confirmedMinute: Minute,
            sharedMinute: Type.Union([Minute, Type.Null()]),
          }),
          { maxItems: MAX_LISTED_MILESTONE_VERSIONS },
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workMilestoneVersionsCompareGet = defineRoute({
  id: "work.milestone-versions.compare.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/milestone-versions/compare",
  inventory: "app/api/works/[documentId]/milestone-versions/compare/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The difference by blocks between two uploaded versions of a work, from and to (two different versionIds), with the comparison of work.compare.get: every block of both versions once as unchanged, removed or added, in order, at most 5000 blocks per version. Both versions are imports, never rebuilt from the record. The student owner may compare any two confirmed versions; a teacher of the assignment only two sent for review, and gets the same answer as the owner. A work or version the caller may not see returns 404; equal versions and a missing or extra query parameter return 422; a comparison too large returns 503.",
  request: {
    params: workParams,
    query: closed({ from: VersionId, to: VersionId }),
  },
  responses: [
    {
      status: 200,
      description: "the difference between the two versions",
      body: closed({
        from: VersionId,
        to: VersionId,
        blocks: Type.Array(CompareBlock, { maxItems: 10_000 }),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

// PROC-META-SRV cinjenice-metapodataka-uvoza (Daniel 8. 12. 2026., c.7529298726; Ustav v1.13
// C-14 t. 1, C-45, N-1; contract docs/contracts/import-file-facts-v1.md, migration
// 20261221870000_milestone_version_file_facts.sql): the technical facts an uploaded version
// states about itself, apart from the report "Podrijetlo teksta" and from the manifest.
export const workMilestoneVersionsFileFactsGet = defineRoute({
  id: "work.milestone-versions.file-facts.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/milestone-versions/{versionId}/file-facts",
  inventory: "app/api/works/[documentId]/milestone-versions/[versionId]/file-facts/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The technical facts an uploaded version of a work states about itself, exactly as the file states them (statedBy file: they may be wrong or altered, C-45): createdAt and modifiedAt to the minute (with Z when the file gave a time zone), editingMinutes and revisionCount, application (one name of a closed list or other) and applicationVersion, trackedChangeCount and rsidCount (DOCX only; a number, never an rsid value). Each is null when the file does not state it. Never a person's name, an e-mail or the file name. No fact is proof of a tool or of authorship and none is a score, threshold, colour, percentage or mark (N-1, C-6 to C-9). The student owner reads them for every own version, also before confirming or sending it; a teacher of the assignment only for a version sent for review, with the same fields (C-4). Off by default per institution until the legal opinion and the DPIA: then, and for a version without facts, another's, an unknown or a malformed work or version, the answer is the same 404.",
  request: { params: closed({ documentId: WorkId, versionId: VersionId }) },
  responses: [
    {
      status: 200,
      description: "the facts the file states about itself",
      body: closed({
        versionId: VersionId,
        source: Type.Literal("import"),
        statedBy: Type.Literal("file"),
        facts: ImportFileFactsV1,
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const milestoneVersionRoutes = [
  workMilestoneVersionsPost,
  workMilestoneVersionsConfirmPost,
  workMilestoneVersionsSharePost,
  workMilestoneVersionsGet,
  workMilestoneVersionsCompareGet,
  workMilestoneVersionsFileFactsGet,
] as const;
