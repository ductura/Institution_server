// TEH-140: the worker's reads of what a person put into their works beside the
// submitted texts (migration 20261231130000): the pictures, the drawings, the
// research attachments and the saved versions of each individual work. Every
// read takes only the export id and answers only while that self export is
// approved. A row of another form makes the whole read unavailable.
import type { Pool } from "pg";

type Row = Record<string, unknown>;

/** The texts of saved versions one export carries, in bytes; a version past it is listed without its text. */
export const OWN_EXPORT_HISTORY_BYTES = 64 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/;
const REVISION = /^[1-9]\d{0,15}$/;

/** An uploaded file as the database describes it; its bytes are in the attachment storage. */
export type OwnExportFile = {
  mediaType: string;
  byteSize: number;
  sha256: string;
  storageRef: string;
};
export type OwnExportPicture = OwnExportFile & {
  assignmentId: string;
  attachmentId: string;
  pixelWidth: number | null;
  pixelHeight: number | null;
};
export type OwnExportDrawingVersion = OwnExportFile & {
  assignmentId: string;
  drawingId: string;
  title: string;
  version: number;
  summary: string | null;
  savedAt: string;
  fileName: string;
  /** null when the file is its own image. */
  preview: OwnExportFile | null;
};
export type OwnExportResearchAttachment = OwnExportFile & {
  assignmentId: string;
  attachmentId: string;
  kind: string;
  fileName: string;
  version: number;
  title: string;
  authors: string[];
  year: number | null;
  versionLabel: string | null;
  description: string | null;
  license: string | null;
  included: boolean;
  savedAt: string;
};
export type OwnExportVersion = {
  documentId: string;
  revision: number;
  /** To the minute. */
  savedAt: string;
  contentSha256: string;
  name: string | null;
  restoredFromRevision: number | null;
  submitted: boolean;
  /** null past OWN_EXPORT_HISTORY_BYTES. */
  body: string | null;
};
export type OwnExportContents = {
  pictures: OwnExportPicture[];
  drawings: OwnExportDrawingVersion[];
  researchAttachments: OwnExportResearchAttachment[];
  versions: OwnExportVersion[];
};

const MINUTE_SQL = `to_char(saved_minute AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "savedAt"`;
const FILE_SQL = `media_type AS "mediaType", byte_size AS "byteSize", sha256, storage_ref AS "storageRef"`;
const PICTURES_SQL = `SELECT assignment_id::text AS "assignmentId", attachment_id::text AS "attachmentId", ${FILE_SQL},
       pixel_width AS "pixelWidth", pixel_height AS "pixelHeight"
  FROM app.worker_own_student_data_export_pictures($1::uuid)`;
const DRAWINGS_SQL = `SELECT assignment_id::text AS "assignmentId", drawing_id::text AS "drawingId", title, version,
       summary, ${MINUTE_SQL}, file_name AS "fileName", ${FILE_SQL},
       preview_media_type AS "previewMediaType", preview_byte_size AS "previewByteSize",
       preview_sha256 AS "previewSha256", preview_storage_ref AS "previewStorageRef"
  FROM app.worker_own_student_data_export_drawings($1::uuid)`;
const RESEARCH_SQL = `SELECT assignment_id::text AS "assignmentId", attachment_id::text AS "attachmentId", kind,
       file_name AS "fileName", ${FILE_SQL}, version, title, authors, year, version_label AS "versionLabel",
       description, license, included, ${MINUTE_SQL}
  FROM app.worker_own_student_data_export_research_attachments($1::uuid)`;
const VERSIONS_SQL = `SELECT document_id AS "documentId", revision::text AS revision, ${MINUTE_SQL},
       content_sha256 AS "contentSha256", name, restored_from_revision::text AS "restoredFromRevision",
       submitted, body
  FROM app.worker_own_student_data_export_versions($1::uuid, $2::bigint)`;

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isMinute = (value: unknown): value is string =>
  typeof value === "string" && MINUTE.test(value);
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const isCountOrNull = (value: unknown): value is number | null => value === null || isCount(value);
const isRevision = (value: unknown): value is string =>
  typeof value === "string" && REVISION.test(value) && Number.isSafeInteger(Number(value));

function fileOf(
  mediaType: unknown,
  byteSize: unknown,
  sha256: unknown,
  storageRef: unknown,
): OwnExportFile | undefined {
  return isText(mediaType) &&
    isCount(byteSize) &&
    typeof sha256 === "string" &&
    SHA256.test(sha256) &&
    isText(storageRef)
    ? { mediaType, byteSize, sha256, storageRef }
    : undefined;
}

function pictureOf(row: Row): OwnExportPicture | undefined {
  const file = fileOf(row.mediaType, row.byteSize, row.sha256, row.storageRef);
  const { assignmentId, attachmentId, pixelWidth, pixelHeight } = row;
  return file &&
    isUuid(assignmentId) &&
    isUuid(attachmentId) &&
    isCountOrNull(pixelWidth) &&
    isCountOrNull(pixelHeight)
    ? { assignmentId, attachmentId, pixelWidth, pixelHeight, ...file }
    : undefined;
}

function drawingOf(row: Row): OwnExportDrawingVersion | undefined {
  const file = fileOf(row.mediaType, row.byteSize, row.sha256, row.storageRef);
  const { assignmentId, drawingId, title, version, summary, savedAt, fileName } = row;
  const preview =
    row.previewStorageRef === null
      ? null
      : fileOf(row.previewMediaType, row.previewByteSize, row.previewSha256, row.previewStorageRef);
  return file &&
    preview !== undefined &&
    isUuid(assignmentId) &&
    isUuid(drawingId) &&
    isText(title) &&
    isCount(version) &&
    isTextOrNull(summary) &&
    isMinute(savedAt) &&
    isText(fileName)
    ? { assignmentId, drawingId, title, version, summary, savedAt, fileName, preview, ...file }
    : undefined;
}

function researchOf(row: Row): OwnExportResearchAttachment | undefined {
  const file = fileOf(row.mediaType, row.byteSize, row.sha256, row.storageRef);
  const { assignmentId, attachmentId, kind, fileName, version, title, authors, year } = row;
  const { versionLabel, description, license, included, savedAt } = row;
  return file &&
    isUuid(assignmentId) &&
    isUuid(attachmentId) &&
    isText(kind) &&
    isText(fileName) &&
    isCount(version) &&
    isText(title) &&
    Array.isArray(authors) &&
    authors.every(isText) &&
    isCountOrNull(year) &&
    isTextOrNull(versionLabel) &&
    isTextOrNull(description) &&
    isTextOrNull(license) &&
    typeof included === "boolean" &&
    isMinute(savedAt)
    ? {
        ...{ assignmentId, attachmentId, kind, fileName, version, title, authors, year },
        ...{ versionLabel, description, license, included, savedAt },
        ...file,
      }
    : undefined;
}

function versionOf(row: Row): OwnExportVersion | undefined {
  const { documentId, revision, savedAt, contentSha256, name, restoredFromRevision } = row;
  const { submitted, body } = row;
  return isText(documentId) &&
    isRevision(revision) &&
    isMinute(savedAt) &&
    typeof contentSha256 === "string" &&
    SHA256.test(contentSha256) &&
    isTextOrNull(name) &&
    (restoredFromRevision === null || isRevision(restoredFromRevision)) &&
    typeof submitted === "boolean" &&
    (body === null || typeof body === "string")
    ? {
        documentId,
        revision: Number(revision),
        savedAt,
        contentSha256,
        name,
        restoredFromRevision: restoredFromRevision === null ? null : Number(restoredFromRevision),
        submitted,
        body,
      }
    : undefined;
}

/** The four reads, or undefined when one fails or a row has another form. */
export async function ownExportContents(
  db: Pick<Pool, "query">,
  exportId: string,
): Promise<OwnExportContents | undefined> {
  async function read<T>(sql: string, of: (row: Row) => T | undefined, ...more: unknown[]) {
    const rows = (await db.query<Row>(sql, [exportId, ...more])).rows.map(of);
    if (rows.includes(undefined)) throw new Error("student data export: malformed row");
    return rows as T[];
  }
  try {
    const [pictures, drawings, researchAttachments, versions] = await Promise.all([
      read(PICTURES_SQL, pictureOf),
      read(DRAWINGS_SQL, drawingOf),
      read(RESEARCH_SQL, researchOf),
      read(VERSIONS_SQL, versionOf, OWN_EXPORT_HISTORY_BYTES),
    ]);
    return { pictures, drawings, researchAttachments, versions };
  } catch {
    // The driver's message can carry the connection string; nothing of it leaves.
    return undefined;
  }
}
