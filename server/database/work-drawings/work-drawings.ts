// The port of a work's drawings (PRILOG-CRTEZ-VERZIJE-SRV; migration
// 20261225280000): DWG, DXF, SVG, PDF or PNG as versioned attachments, each
// version with the image shown for it. The student of the work records a new
// drawing with its first version and records later versions; the student and
// a reader of the work list the drawing versions available to them and read one
// version by id. Every write goes through an RPC, never the tables, and the
// student and institution come only from the session; the RPC also writes
// the evidence record of each version. Drawings and versions are append-only.
//
// The input is checked here before the database checks it again (the domain's
// rules in server/domain/work-drawings). Refusals are outcomes, never thrown:
// ZD401 unauthorized, ZD403 not_found (one answer for every refusal, C-23),
// ZD409 conflict (a version that is not the newest), ZD422 invalid_input (also
// a bound: 50 drawings and 512 MiB per work, 100 versions per drawing), ZD423
// already_submitted (the work has a live submission). Anything else is thrown.
import {
  isWorkDrawingFileName,
  isWorkDrawingMediaType,
  isWorkDrawingPreviewType,
  isWorkDrawingText,
  WORK_DRAWING_MAX_BYTES,
  WORK_DRAWING_MAX_VERSIONS,
  WORK_DRAWING_SUMMARY_MAX,
  WORK_DRAWING_TITLE_MAX,
  type WorkDrawingMediaType,
  type WorkDrawingPreviewType,
} from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { namesWithheld, withStudent } from "../work-ref/index.ts";

/** One stored file: a drawing's file or the image shown for it. */
export type WorkDrawingStored<T extends string> = {
  readonly mediaType: T;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageRef: string;
};

export type WorkDrawingVersion = {
  readonly versionId: string;
  readonly version: number;
  readonly summary: string | null;
  readonly authorId: string;
  readonly createdAt: string;
  readonly fileName: string;
  readonly file: WorkDrawingStored<WorkDrawingMediaType>;
  readonly preview: WorkDrawingStored<WorkDrawingPreviewType>;
};

export type WorkDrawing = {
  readonly drawingId: string;
  readonly title: string;
  readonly createdAt: string;
  /** Newest first, at least one. */
  readonly versions: WorkDrawingVersion[];
};

/** One version read by id, with its drawing and the work it belongs to. */
export type WorkDrawingVersionRecord = {
  readonly drawingId: string;
  readonly assignmentId: string;
  readonly studentId: string;
  readonly version: WorkDrawingVersion;
};

/** A new version: the file and its image already stored (the image is the file when both are the same). */
export type WorkDrawingUpload = {
  readonly summary: string | null;
  readonly fileName: string;
  readonly file: WorkDrawingStored<WorkDrawingMediaType>;
  readonly preview: WorkDrawingStored<WorkDrawingPreviewType>;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
type WriteRefusal =
  Refusal | { readonly status: "invalid_input" | "already_submitted" | "conflict" };
export type WorkDrawingWrite =
  | { readonly status: "recorded"; readonly drawing: WorkDrawing; readonly created: boolean }
  | WriteRefusal;
export type WorkDrawingList =
  { readonly status: "read"; readonly drawings: WorkDrawing[] } | Refusal;
export type WorkDrawingRead =
  { readonly status: "read"; readonly record: WorkDrawingVersionRecord } | Refusal;

const FIELDS =
  'drawing_id AS "drawingId", title, drawing_created_at AS "drawingCreatedAt", version_id AS "versionId", ' +
  'version, summary, author_id AS "authorId", file_name AS "fileName", media_type AS "mediaType", ' +
  'byte_size AS "byteSize", sha256, storage_ref AS "storageRef", preview_media_type AS "previewMediaType", ' +
  'preview_byte_size AS "previewByteSize", preview_sha256 AS "previewSha256", ' +
  'preview_storage_ref AS "previewStorageRef", created_at AS "createdAt"';
const UPLOAD_PARAMS =
  "$4::text, $5::text, $6::integer, $7::text, $8::text, $9::text, $10::integer, $11::text, $12::text";
const ADD_SQL = `SELECT ${FIELDS}, created
  FROM institution.add_work_drawing($1::uuid, $2::text, $3::text, ${UPLOAD_PARAMS})`;
const NEXT_SQL = `SELECT ${FIELDS}, created
  FROM institution.add_work_drawing_version($1::uuid, $2::integer, $3::text, ${UPLOAD_PARAMS})`;
const LIST_SQL = `SELECT ${FIELDS} FROM institution.work_drawings($1::uuid, $2::uuid)`;
const READ_SQL = `SELECT ${FIELDS}, assignment_id AS "assignmentId", student_id AS "studentId"
  FROM institution.read_work_drawing_version($1::uuid)`;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const STORAGE_REF = /^[!-~]{1,1024}$/u;

type Row = Record<string, unknown>;

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);

const isWhole = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

function instantOf(value: unknown): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new Error("invalid work drawing timestamp");
  }
  return date.toISOString();
}

function storedOf<T extends string>(
  isType: (value: unknown) => value is T,
  mediaType: unknown,
  byteSize: unknown,
  sha256: unknown,
  storageRef: unknown,
): WorkDrawingStored<T> {
  if (
    !isType(mediaType) ||
    !isWhole(byteSize, 1, WORK_DRAWING_MAX_BYTES) ||
    typeof sha256 !== "string" ||
    !SHA256.test(sha256) ||
    typeof storageRef !== "string" ||
    !STORAGE_REF.test(storageRef)
  ) {
    throw new Error("invalid work drawing row");
  }
  return { mediaType, byteSize, sha256, storageRef };
}

function versionOf(row: Row): WorkDrawingVersion {
  if (
    typeof row.versionId !== "string" ||
    !UUID_V4.test(row.versionId) ||
    !isWhole(row.version, 1, WORK_DRAWING_MAX_VERSIONS) ||
    (row.summary !== null && !isWorkDrawingText(row.summary, WORK_DRAWING_SUMMARY_MAX)) ||
    !isId(row.authorId) ||
    !isWorkDrawingFileName(row.fileName)
  ) {
    throw new Error("invalid work drawing row");
  }
  return {
    versionId: row.versionId,
    version: row.version,
    summary: row.summary,
    authorId: row.authorId,
    createdAt: instantOf(row.createdAt),
    fileName: row.fileName,
    file: storedOf(isWorkDrawingMediaType, row.mediaType, row.byteSize, row.sha256, row.storageRef),
    preview: storedOf(
      isWorkDrawingPreviewType,
      row.previewMediaType,
      row.previewByteSize,
      row.previewSha256,
      row.previewStorageRef,
    ),
  };
}

/** Rows of one drawing per version, grouped in the database's order (drawing, then newest version first). */
function drawingsOf(rows: Row[], publishedOnly = false): WorkDrawing[] {
  const drawings: Array<{
    drawingId: string;
    title: string;
    createdAt: string;
    versions: WorkDrawingVersion[];
  }> = [];
  for (const row of rows) {
    if (
      typeof row.drawingId !== "string" ||
      !UUID_V4.test(row.drawingId) ||
      !isWorkDrawingText(row.title, WORK_DRAWING_TITLE_MAX)
    ) {
      throw new Error("invalid work drawing row");
    }
    let drawing = drawings.at(-1);
    if (drawing?.drawingId !== row.drawingId) {
      if (drawings.some((seen) => seen.drawingId === row.drawingId)) {
        throw new Error("work drawing rows out of order");
      }
      drawing = {
        drawingId: row.drawingId,
        title: row.title,
        createdAt: instantOf(row.drawingCreatedAt),
        versions: [],
      };
      drawings.push(drawing);
    }
    const version = versionOf(row);
    const previous = drawing.versions.at(-1);
    if (
      previous !== undefined &&
      (previous.version <= version.version ||
        (!publishedOnly && previous.version !== version.version + 1))
    ) {
      throw new Error("work drawing versions out of order");
    }
    drawing.versions.push(version);
  }
  if (!publishedOnly && drawings.some((drawing) => drawing.versions.at(-1)?.version !== 1)) {
    throw new Error("work drawing without version 1");
  }
  return drawings;
}

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function refusalOf(code: unknown): Refusal | undefined {
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  return undefined;
}

function writeRefusalOf(error: unknown): WriteRefusal | undefined {
  const code = codeOf(error);
  if (code === "ZD422") return { status: "invalid_input" };
  if (code === "ZD423") return { status: "already_submitted" };
  if (code === "ZD409") return { status: "conflict" };
  return refusalOf(code);
}

function uploadOk(upload: WorkDrawingUpload): boolean {
  const stored = (item: WorkDrawingStored<string>) =>
    isWhole(item.byteSize, 1, WORK_DRAWING_MAX_BYTES) &&
    SHA256.test(item.sha256) &&
    STORAGE_REF.test(item.storageRef);
  return (
    (upload.summary === null || isWorkDrawingText(upload.summary, WORK_DRAWING_SUMMARY_MAX)) &&
    isWorkDrawingFileName(upload.fileName) &&
    isWorkDrawingMediaType(upload.file.mediaType) &&
    isWorkDrawingPreviewType(upload.preview.mediaType) &&
    stored(upload.file) &&
    stored(upload.preview)
  );
}

const uploadParams = (upload: WorkDrawingUpload): unknown[] => [
  upload.fileName,
  upload.file.mediaType,
  upload.file.byteSize,
  upload.file.sha256,
  upload.file.storageRef,
  upload.preview.mediaType,
  upload.preview.byteSize,
  upload.preview.sha256,
  upload.preview.storageRef,
];

/** The one drawing a write answers, confirmed inside the transaction so a wrong answer rolls the write back. */
function writtenOf(rows: Row[], upload: WorkDrawingUpload, drawingId?: string): WorkDrawingWrite {
  const drawings = drawingsOf(rows);
  const drawing = drawings[0];
  const created = rows[0]?.created;
  if (
    drawings.length !== 1 ||
    drawing === undefined ||
    (drawingId !== undefined && drawing.drawingId !== drawingId) ||
    typeof created !== "boolean" ||
    rows.some((row) => row.created !== created)
  ) {
    throw new Error("unconfirmed work drawing");
  }
  const newest = drawing.versions[0]!;
  // A new drawing answers its first version; a next version (or its retry) the newest.
  const answered = drawingId === undefined ? drawing.versions.at(-1)! : newest;
  if (
    answered.file.sha256 !== upload.file.sha256 ||
    answered.preview.sha256 !== upload.preview.sha256
  ) {
    throw new Error("unconfirmed work drawing");
  }
  return { status: "recorded", drawing, created };
}

async function listOf(
  tx: ActorTransaction,
  assignmentId: string,
  studentId: string | null,
): Promise<WorkDrawingList> {
  const { rows } = await tx.query<Row>(LIST_SQL, [assignmentId, studentId]);
  return { status: "read", drawings: drawingsOf(rows, studentId !== null) };
}

export function createWorkDrawings(withActor: WithActor) {
  return {
    /** The student of the work records a new drawing whose bytes are stored, with its first version. */
    async add(
      token: string,
      assignmentId: string,
      title: string,
      upload: WorkDrawingUpload,
    ): Promise<WorkDrawingWrite> {
      if (!isId(assignmentId)) return { status: "not_found" };
      if (!isWorkDrawingText(title, WORK_DRAWING_TITLE_MAX) || !uploadOk(upload)) {
        return { status: "invalid_input" };
      }
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(ADD_SQL, [
            assignmentId,
            title,
            upload.summary,
            ...uploadParams(upload),
          ]);
          return writtenOf(rows, upload);
        });
      } catch (error) {
        const refusal = writeRefusalOf(error);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** The student records the next version of an own drawing; expectedVersion must be the newest. */
    async addVersion(
      token: string,
      drawingId: string,
      expectedVersion: number,
      upload: WorkDrawingUpload,
    ): Promise<WorkDrawingWrite> {
      if (!isId(drawingId)) return { status: "not_found" };
      if (
        !isWhole(expectedVersion, 1, WORK_DRAWING_MAX_VERSIONS - 1) ||
        upload.summary === null ||
        !uploadOk(upload)
      ) {
        return { status: "invalid_input" };
      }
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(NEXT_SQL, [
            drawingId,
            expectedVersion,
            upload.summary,
            ...uploadParams(upload),
          ]);
          const written = writtenOf(rows, upload, drawingId);
          if (
            written.status === "recorded" &&
            written.drawing.versions[0]!.version !== expectedVersion + 1
          ) {
            throw new Error("unconfirmed work drawing version");
          }
          return written;
        });
      } catch (error) {
        const refusal = writeRefusalOf(error);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** The drawings of one work: the caller's own (studentId null) or, for a reader, a student's; not found for a reader who is not told the names. */
    async list(
      token: string,
      assignmentId: string,
      studentId: string | null,
    ): Promise<WorkDrawingList> {
      if (!isId(assignmentId) || (studentId !== null && !isId(studentId))) {
        return { status: "not_found" };
      }
      try {
        if (studentId === null) {
          return await withActor(token, (tx) => listOf(tx, assignmentId, null));
        }
        return await withStudent(
          withActor,
          token,
          { assignmentId, ref: studentId },
          async (tx, student): Promise<WorkDrawingList> =>
            (await namesWithheld(tx, assignmentId))
              ? { status: "not_found" }
              : listOf(tx, assignmentId, student.id),
        );
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** One version by id, for the student of its work or a reader of it who may be told the names. */
    async read(token: string, versionId: string): Promise<WorkDrawingRead> {
      if (!isId(versionId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(READ_SQL, [versionId]);
          const row = rows[0];
          if (
            rows.length !== 1 ||
            row === undefined ||
            row.versionId !== versionId ||
            typeof row.drawingId !== "string" ||
            !UUID_V4.test(row.drawingId) ||
            !isId(row.assignmentId) ||
            !isId(row.studentId)
          ) {
            throw new Error("invalid work drawing row");
          }
          if (await namesWithheld(tx, row.assignmentId)) return { status: "not_found" };
          return {
            status: "read",
            record: {
              drawingId: row.drawingId,
              assignmentId: row.assignmentId,
              studentId: row.studentId,
              version: versionOf(row),
            },
          };
        });
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
  };
}

export type WorkDrawings = ReturnType<typeof createWorkDrawings>;
