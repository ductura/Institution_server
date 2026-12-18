// The port of a work's drawings (PRILOG-CRTEZ-VERZIJE-SRV; migration
// 20261224600000): versioned DWG, DXF, SVG, PDF or PNG files, each version
// with who recorded it, when, a short summary and an optional display image.
// The student of the work records a drawing and its later versions, whose
// bytes the server has already stored; the student and a reader of the work
// list the drawings and read one version. Every write goes through an RPC,
// never the tables, and the student and institution come only from the
// session. Versions are append-only.
//
// The input is checked here before the database checks it again (the domain's
// rules in server/domain/drawing-attachments). Refusals are outcomes, never
// thrown: ZD401 unauthorized, ZD403 not_found (one answer for every refusal,
// C-23), ZD409 conflict (a version that is not the newest), ZD422
// invalid_input (also a work or drawing at its bound), ZD423
// already_submitted (the work has a live submission). Anything else is thrown.
import {
  DRAWING_DISPLAY_MAX_BYTES,
  DRAWING_MAX_BYTES,
  DRAWING_MAX_VERSIONS,
  type DrawingDisplayFormat,
  type DrawingFormat,
  isDrawingDisplayFormat,
  isDrawingFormat,
  isResearchAttachmentFileName,
} from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

/** A stored file: the drawing itself or its display image. */
export type DrawingFile<F extends string = DrawingFormat> = {
  readonly format: F;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageRef: string;
};

export type DrawingVersion = {
  readonly version: number;
  readonly fileName: string;
  readonly file: DrawingFile;
  readonly display: DrawingFile<DrawingDisplayFormat> | null;
  readonly summary: string;
  readonly recordedBy: string;
  readonly recordedAt: string;
};

export type Drawing = {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  /** Oldest first. */
  readonly versions: DrawingVersion[];
};

/** One version read by id, with the work it belongs to. */
export type DrawingVersionRecord = {
  readonly drawingId: string;
  readonly title: string;
  readonly assignmentId: string;
  readonly studentId: string;
  readonly version: DrawingVersion;
};

/** The files of a version to record; their bytes are already stored. */
export type DrawingVersionInput = {
  readonly fileName: string;
  readonly file: DrawingFile;
  readonly display: DrawingFile<DrawingDisplayFormat> | null;
  readonly summary: string;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
type WriteRefusal =
  Refusal | { readonly status: "invalid_input" | "already_submitted" | "conflict" };
export type DrawingWrite =
  | {
      readonly status: "added";
      readonly drawingId: string;
      readonly title: string;
      readonly createdAt: string;
      readonly version: DrawingVersion;
      readonly created: boolean;
    }
  | WriteRefusal;
export type DrawingList = { readonly status: "read"; readonly drawings: Drawing[] } | Refusal;
export type DrawingRead =
  { readonly status: "read"; readonly record: DrawingVersionRecord } | Refusal;

const FIELDS =
  'drawing_id AS "drawingId", title, created_at AS "createdAt", version, file_name AS "fileName", format, ' +
  'byte_size AS "byteSize", sha256, storage_ref AS "storageRef", display_format AS "displayFormat", ' +
  'display_byte_size AS "displayByteSize", display_sha256 AS "displaySha256", ' +
  'display_storage_ref AS "displayStorageRef", summary, recorded_by AS "recordedBy", recorded_at AS "recordedAt"';
const ADD_SQL = `SELECT ${FIELDS}, created
  FROM institution.add_drawing_attachment($1::uuid, $2::text, $3::text, $4::text, $5::integer, $6::text,
    $7::text, $8::text, $9::integer, $10::text, $11::text, $12::text)`;
const VERSION_SQL = `SELECT ${FIELDS}, created
  FROM institution.add_drawing_version($1::uuid, $2::integer, $3::text, $4::text, $5::integer, $6::text,
    $7::text, $8::text, $9::integer, $10::text, $11::text, $12::text)`;
const LIST_SQL = `SELECT ${FIELDS} FROM institution.drawing_attachments($1::uuid, $2::uuid)`;
const READ_SQL = `SELECT ${FIELDS}, assignment_id AS "assignmentId", student_id AS "studentId"
  FROM institution.read_drawing_version($1::uuid, $2::integer)`;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const STORAGE_REF = /^[!-~]{1,1024}$/u;

type Row = Record<string, unknown>;

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);

const isWhole = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function instantOf(value: unknown): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new Error("invalid drawing timestamp");
  }
  return date.toISOString();
}

function fileOk(file: DrawingFile<string>, max: number): boolean {
  return (
    isWhole(file.byteSize, 1, max) &&
    typeof file.sha256 === "string" &&
    SHA256.test(file.sha256) &&
    typeof file.storageRef === "string" &&
    STORAGE_REF.test(file.storageRef)
  );
}

function versionOf(row: Row): DrawingVersion {
  const file = {
    format: row.format,
    byteSize: row.byteSize,
    sha256: row.sha256,
    storageRef: row.storageRef,
  };
  const display =
    row.displayFormat === null
      ? null
      : {
          format: row.displayFormat,
          byteSize: row.displayByteSize,
          sha256: row.displaySha256,
          storageRef: row.displayStorageRef,
        };
  if (
    !isWhole(row.version, 1, DRAWING_MAX_VERSIONS) ||
    !isResearchAttachmentFileName(row.fileName) ||
    !isDrawingFormat(file.format) ||
    !fileOk(file as DrawingFile<string>, DRAWING_MAX_BYTES) ||
    (display !== null &&
      (!isDrawingDisplayFormat(display.format) ||
        !fileOk(display as DrawingFile<string>, DRAWING_DISPLAY_MAX_BYTES))) ||
    (display === null &&
      (row.displayByteSize !== null ||
        row.displaySha256 !== null ||
        row.displayStorageRef !== null)) ||
    !isText(row.summary) ||
    !isId(row.recordedBy)
  ) {
    throw new Error("invalid drawing version row");
  }
  return {
    version: row.version,
    fileName: row.fileName,
    file: file as DrawingFile,
    display: display as DrawingFile<DrawingDisplayFormat> | null,
    summary: row.summary,
    recordedBy: row.recordedBy,
    recordedAt: instantOf(row.recordedAt),
  };
}

function headOf(row: Row): { drawingId: string; title: string; createdAt: string } {
  if (!isId(row.drawingId) || !isText(row.title)) throw new Error("invalid drawing row");
  return { drawingId: row.drawingId, title: row.title, createdAt: instantOf(row.createdAt) };
}

function drawingsOf(rows: Row[]): Drawing[] {
  const drawings = new Map<
    string,
    { id: string; title: string; createdAt: string; versions: DrawingVersion[] }
  >();
  for (const row of rows) {
    const head = headOf(row);
    const drawing = drawings.get(head.drawingId) ?? {
      id: head.drawingId,
      title: head.title,
      createdAt: head.createdAt,
      versions: [],
    };
    drawing.versions.push(versionOf(row));
    drawings.set(head.drawingId, drawing);
  }
  return [...drawings.values()];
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

function inputOk(input: DrawingVersionInput): boolean {
  return (
    isResearchAttachmentFileName(input.fileName) &&
    isDrawingFormat(input.file.format) &&
    fileOk(input.file, DRAWING_MAX_BYTES) &&
    (input.display === null ||
      (isDrawingDisplayFormat(input.display.format) &&
        fileOk(input.display, DRAWING_DISPLAY_MAX_BYTES))) &&
    isText(input.summary)
  );
}

function versionParams(input: DrawingVersionInput): unknown[] {
  return [
    input.fileName,
    input.file.format,
    input.file.byteSize,
    input.file.sha256,
    input.file.storageRef,
    input.display?.format ?? null,
    input.display?.byteSize ?? null,
    input.display?.sha256 ?? null,
    input.display?.storageRef ?? null,
    input.summary,
  ];
}

async function write(
  withActor: WithActor,
  token: string,
  sql: string,
  params: unknown[],
  input: DrawingVersionInput,
  confirm: (row: Row) => boolean,
): Promise<DrawingWrite> {
  try {
    return await withActor(token, async (tx) => {
      const { rows } = await tx.query<Row>(sql, params);
      const row = rows[0];
      // Confirmed inside the transaction, so an answer that is not this
      // version rolls the write back.
      if (
        rows.length !== 1 ||
        row === undefined ||
        row.sha256 !== input.file.sha256 ||
        (row.displaySha256 ?? null) !== (input.display?.sha256 ?? null) ||
        typeof row.created !== "boolean" ||
        !confirm(row)
      ) {
        throw new Error("unconfirmed drawing version");
      }
      return { status: "added", ...headOf(row), version: versionOf(row), created: row.created };
    });
  } catch (error) {
    const refusal = writeRefusalOf(error);
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

export function createDrawingAttachments(withActor: WithActor) {
  return {
    /** The student of the work records a new drawing with its first version. */
    async add(
      token: string,
      assignmentId: string,
      title: string,
      input: DrawingVersionInput,
    ): Promise<DrawingWrite> {
      if (!isId(assignmentId)) return { status: "not_found" };
      if (!isText(title) || !inputOk(input)) return { status: "invalid_input" };
      return write(
        withActor,
        token,
        ADD_SQL,
        [assignmentId, title, ...versionParams(input)],
        input,
        (row) => row.version === 1,
      );
    },
    /** The student records the next version of an own drawing; expectedVersion must be the newest. */
    async addVersion(
      token: string,
      drawingId: string,
      expectedVersion: number,
      input: DrawingVersionInput,
    ): Promise<DrawingWrite> {
      if (!isId(drawingId)) return { status: "not_found" };
      if (!isWhole(expectedVersion, 1, DRAWING_MAX_VERSIONS) || !inputOk(input)) {
        return { status: "invalid_input" };
      }
      return write(
        withActor,
        token,
        VERSION_SQL,
        [drawingId, expectedVersion, ...versionParams(input)],
        input,
        (row) =>
          row.drawingId === drawingId &&
          (row.created === true
            ? row.version === expectedVersion + 1
            : isWhole(row.version, 1, DRAWING_MAX_VERSIONS)),
      );
    },
    /** Every version of every drawing of one work: the caller's own (studentId null) or, for a reader, a student's. */
    async list(
      token: string,
      assignmentId: string,
      studentId: string | null,
    ): Promise<DrawingList> {
      if (!isId(assignmentId) || (studentId !== null && !isId(studentId))) {
        return { status: "not_found" };
      }
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(LIST_SQL, [assignmentId, studentId]);
          return { status: "read", drawings: drawingsOf(rows) };
        });
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** One version of a drawing, for the student of its work or a reader of it. */
    async read(token: string, drawingId: string, version: number): Promise<DrawingRead> {
      if (!isId(drawingId) || !isWhole(version, 1, DRAWING_MAX_VERSIONS)) {
        return { status: "not_found" };
      }
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(READ_SQL, [drawingId, version]);
          const row = rows[0];
          if (
            rows.length !== 1 ||
            row === undefined ||
            row.drawingId !== drawingId ||
            row.version !== version ||
            !isId(row.assignmentId) ||
            !isId(row.studentId)
          ) {
            throw new Error("invalid drawing row");
          }
          const head = headOf(row);
          return {
            status: "read",
            record: {
              drawingId: head.drawingId,
              title: head.title,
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

export type DrawingAttachments = ReturnType<typeof createDrawingAttachments>;
