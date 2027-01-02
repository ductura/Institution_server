// The port of a work's attachments (SRV-10B; migration 20261120233000), the
// images of the document (schema v4 §5). The student of the work records an
// attachment whose bytes the server has already stored; the student and a
// reader of the work list them and read one by id. Every write goes through
// an RPC, never the table, and the student and institution come only from the
// session. An attachment is append-only: there is no change and no removal.
//
// The input is checked here before the database checks it again: PNG or
// JPEG, 1 byte to 5 MiB, or an SVG the server has sanitized, at most 512 KiB, the SHA-256 as 64 lowercase hex digits, a storage
// reference of printable ASCII without spaces (at most 1024) and both pixel
// sizes or neither. The same bytes added again to the same work answer the
// row already there (`created: false`). Refusals are outcomes, never thrown:
// ZD401 unauthorized, ZD403 not_found (one answer for every refusal, C-23),
// ZD422 invalid_input (also a work at its bound of 200 attachments or
// 100 MiB). Anything else is thrown.
import type { ActorTransaction, WithActor } from "../index.ts";
import { namesWithheld, withStudent } from "../work-ref/index.ts";

export const WORK_ATTACHMENT_MEDIA_TYPES = ["image/png", "image/jpeg", "image/svg+xml"] as const;
export type WorkAttachmentMediaType = (typeof WORK_ATTACHMENT_MEDIA_TYPES)[number];
export const WORK_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
/** SLIKA-SVG-SRV (migration 20261224800000): an SVG, already sanitized, is at most 512 KiB. */
export const WORK_ATTACHMENT_SVG_MAX_BYTES = 512 * 1024;

/** What one work holds together; institution.add_work_attachment refuses more (ZD422). */
export const WORK_ATTACHMENTS_MAX_BYTES = 100 * 1024 * 1024;
export const WORK_ATTACHMENTS_MAX_COUNT = 200;

/** The largest size of one attachment of this type. */
const maxBytesOf = (mediaType: WorkAttachmentMediaType): number =>
  mediaType === "image/svg+xml" ? WORK_ATTACHMENT_SVG_MAX_BYTES : WORK_ATTACHMENT_MAX_BYTES;

export type WorkAttachment = {
  readonly id: string;
  readonly mediaType: WorkAttachmentMediaType;
  readonly byteSize: number;
  readonly sha256: string;
  readonly pixelWidth: number | null;
  readonly pixelHeight: number | null;
  readonly storageRef: string;
  readonly createdAt: string;
};

/** ED-POB-142-SRV: whether the file sent is one its author marked as a blurred copy of a picture. */
type Served = { readonly blurred: boolean };

/** An attachment of a list: for a reader, the id and the hash the text names with the file they are served. */
export type WorkAttachmentListed = WorkAttachment & Served;

/** One attachment read by id, with the work it belongs to. */
export type WorkAttachmentRecord = WorkAttachmentListed & {
  readonly assignmentId: string;
  readonly studentId: string;
  /** Whether this reader may not be told who made the work: the file is then sent without what names its author. */
  readonly namesWithheld: boolean;
};

export type WorkAttachmentInput = {
  readonly assignmentId: string;
  readonly mediaType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageRef: string;
  readonly pixelWidth?: number | null;
  readonly pixelHeight?: number | null;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
export type WorkAttachmentAdd =
  | { readonly status: "added"; readonly attachment: WorkAttachment; readonly created: boolean }
  | Refusal
  | { readonly status: "invalid_input" };
export type WorkAttachmentList =
  { readonly status: "read"; readonly attachments: WorkAttachmentListed[] } | Refusal;
export type WorkAttachmentRead =
  { readonly status: "read"; readonly attachment: WorkAttachmentRecord } | Refusal;

/** A blurred copy and the original of it the server holds; null when it stayed on the device. */
export type WorkAttachmentBlur = {
  readonly copyId: string;
  readonly originalId: string | null;
  /** Whether a submitted version names the original: its readers keep seeing it there. */
  readonly originalInSubmission: boolean;
  readonly createdAt: string;
};
export type WorkAttachmentBlurInput = {
  readonly assignmentId: string;
  readonly copyId: string;
  readonly originalId: string | null;
};
export type WorkAttachmentBlurAdd =
  | { readonly status: "added"; readonly created: boolean }
  | Refusal
  | { readonly status: "invalid_input" };
export type WorkAttachmentBlurList =
  { readonly status: "read"; readonly blurs: WorkAttachmentBlur[] } | Refusal;

/** The kinds of metadata a stored picture no longer has. */
export type WorkAttachmentRemoved = "location" | "device" | "time" | "other";
/** What the file a picture was added from said about itself (TEH-88). */
export type WorkAttachmentOrigin = {
  readonly attachmentId: string;
  /** SHA-256 of the file received; the stored picture has its own. */
  readonly originalSha256: string;
  /** The clock of the camera, without a zone; null when the file did not say. */
  readonly takenAt: string | null;
  readonly removed: readonly WorkAttachmentRemoved[];
};
export type WorkAttachmentOriginInput = WorkAttachmentOrigin;
export type WorkAttachmentOriginAdd = WorkAttachmentBlurAdd;
export type WorkAttachmentOriginList =
  { readonly status: "read"; readonly origins: WorkAttachmentOrigin[] } | Refusal;

const FIELDS =
  'id, media_type AS "mediaType", byte_size AS "byteSize", sha256, pixel_width AS "pixelWidth", ' +
  'pixel_height AS "pixelHeight", storage_ref AS "storageRef", created_at AS "createdAt"';
const ADD_SQL = `SELECT ${FIELDS}, created
  FROM institution.add_work_attachment($1::uuid, $2::text, $3::integer, $4::text, $5::text, $6::integer, $7::integer)`;
const LIST_SQL = `SELECT ${FIELDS}, blurred FROM institution.work_attachments($1::uuid, $2::uuid)`;
const READ_SQL = `SELECT ${FIELDS}, blurred, assignment_id AS "assignmentId", student_id AS "studentId"
  FROM institution.read_work_attachment($1::uuid)`;
const ADD_BLUR_SQL = `SELECT copy_id AS "copyId", original_id AS "originalId", created
  FROM institution.add_attachment_blur($1::uuid, $2::uuid, $3::uuid)`;
const LIST_BLURS_SQL = `SELECT copy_id AS "copyId", original_id AS "originalId",
  original_in_submission AS "originalInSubmission", created_at AS "createdAt"
  FROM institution.my_attachment_blurs($1::uuid)`;
const ADD_ORIGIN_SQL = `SELECT attachment_id AS "attachmentId", created
  FROM institution.add_attachment_origin($1::uuid, $2::text, $3::timestamp, $4::text[])`;
const LIST_ORIGINS_SQL = `SELECT attachment_id AS "attachmentId", original_sha256 AS "originalSha256",
  taken_at AS "takenAt", removed FROM institution.my_attachment_origins($1::uuid)`;

// The assignment a work (its document id) of the caller belongs to: attachments are keyed by the
// assignment, a work by its document id. Only the caller's own works (app.student_workspace()).
const ASSIGNMENT_OF_WORK_SQL =
  'SELECT assignment_id::text AS "assignmentId" FROM app.student_workspace() WHERE document_id = $1';

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const STORAGE_REF = /^[!-~]{1,1024}$/u;

type Row = {
  id: unknown;
  mediaType: unknown;
  byteSize: unknown;
  sha256: unknown;
  pixelWidth: unknown;
  pixelHeight: unknown;
  storageRef: unknown;
  createdAt: unknown;
  created?: unknown;
  blurred?: unknown;
  assignmentId?: unknown;
  studentId?: unknown;
};

type BlurRow = {
  copyId: unknown;
  originalId: unknown;
  originalInSubmission?: unknown;
  createdAt?: unknown;
  created?: unknown;
};

type OriginRow = {
  attachmentId: unknown;
  originalSha256?: unknown;
  takenAt?: unknown;
  removed?: unknown;
  created?: unknown;
};

const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/u;
const REMOVED: readonly unknown[] = ["location", "device", "time", "other"];
const isRemoved = (value: unknown): value is WorkAttachmentRemoved => REMOVED.includes(value);

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);

const isWhole = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

export function isWorkAttachmentMediaType(value: unknown): value is WorkAttachmentMediaType {
  return (WORK_ATTACHMENT_MEDIA_TYPES as readonly unknown[]).includes(value);
}

/** Both pixel sizes from 1 to 20000, or neither. */
function pixelsOk(width: unknown, height: unknown): boolean {
  if (width === null && height === null) return true;
  return isWhole(width, 1, 20000) && isWhole(height, 1, 20000);
}

function checkedOf(input: WorkAttachmentInput): unknown[] | undefined {
  const pixelWidth = input.pixelWidth ?? null;
  const pixelHeight = input.pixelHeight ?? null;
  if (
    !isId(input.assignmentId) ||
    !isWorkAttachmentMediaType(input.mediaType) ||
    !isWhole(input.byteSize, 1, maxBytesOf(input.mediaType)) ||
    typeof input.sha256 !== "string" ||
    !SHA256.test(input.sha256) ||
    typeof input.storageRef !== "string" ||
    !STORAGE_REF.test(input.storageRef) ||
    !pixelsOk(pixelWidth, pixelHeight)
  ) {
    return undefined;
  }
  return [
    input.assignmentId,
    input.mediaType,
    input.byteSize,
    input.sha256,
    input.storageRef,
    pixelWidth,
    pixelHeight,
  ];
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("invalid work attachment timestamp");
  }
  return value.toISOString();
}

function attachmentOf(row: Row): WorkAttachment {
  if (
    typeof row.id !== "string" ||
    !UUID_V4.test(row.id) ||
    !isWorkAttachmentMediaType(row.mediaType) ||
    !isWhole(row.byteSize, 1, maxBytesOf(row.mediaType)) ||
    typeof row.sha256 !== "string" ||
    !SHA256.test(row.sha256) ||
    typeof row.storageRef !== "string" ||
    !STORAGE_REF.test(row.storageRef) ||
    !pixelsOk(row.pixelWidth, row.pixelHeight)
  ) {
    throw new Error("invalid work attachment row");
  }
  return {
    id: row.id,
    mediaType: row.mediaType,
    byteSize: row.byteSize,
    sha256: row.sha256,
    pixelWidth: row.pixelWidth as number | null,
    pixelHeight: row.pixelHeight as number | null,
    storageRef: row.storageRef,
    createdAt: instantOf(row.createdAt),
  };
}

function listedOf(row: Row): WorkAttachmentListed {
  if (typeof row.blurred !== "boolean") throw new Error("invalid work attachment row");
  return { ...attachmentOf(row), blurred: row.blurred };
}

function blurOf(row: BlurRow): WorkAttachmentBlur {
  const { copyId, originalId, originalInSubmission } = row;
  if (
    !isId(copyId) ||
    (originalId !== null && !isId(originalId)) ||
    typeof originalInSubmission !== "boolean"
  ) {
    throw new Error("invalid work attachment blur row");
  }
  return { copyId, originalId, originalInSubmission, createdAt: instantOf(row.createdAt) };
}

function originOf(row: OriginRow): WorkAttachmentOrigin {
  const { attachmentId, originalSha256, takenAt, removed } = row;
  if (
    !isId(attachmentId) ||
    typeof originalSha256 !== "string" ||
    !SHA256.test(originalSha256) ||
    (takenAt !== null && (typeof takenAt !== "string" || !LOCAL_TIME.test(takenAt))) ||
    !Array.isArray(removed) ||
    !removed.every(isRemoved)
  ) {
    throw new Error("invalid work attachment origin row");
  }
  return { attachmentId, originalSha256, takenAt, removed };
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

export function createWorkAttachments(withActor: WithActor) {
  return {
    /** The assignment of one of the caller's own works by its document id; null for any other. */
    async assignmentOfWork(token: string, documentId: string): Promise<string | null> {
      if (typeof documentId !== "string" || documentId === "") return null;
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<{ assignmentId?: unknown }>(ASSIGNMENT_OF_WORK_SQL, [
            documentId,
          ]);
          const id = rows[0]?.assignmentId;
          return rows.length === 1 && isId(id) ? id : null;
        });
      } catch (error) {
        if (refusalOf(codeOf(error)) !== undefined) return null;
        throw error;
      }
    },
    /** The student of the work records an attachment whose bytes are already stored. */
    async add(token: string, input: WorkAttachmentInput): Promise<WorkAttachmentAdd> {
      const params = checkedOf(input);
      if (params === undefined) return { status: "invalid_input" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(ADD_SQL, params);
          const row = rows[0];
          // Confirmed inside the transaction, so an answer that is not this
          // attachment rolls the write back.
          if (
            rows.length !== 1 ||
            row === undefined ||
            row.sha256 !== input.sha256 ||
            typeof row.created !== "boolean"
          ) {
            throw new Error("unconfirmed work attachment");
          }
          return { status: "added", attachment: attachmentOf(row), created: row.created };
        });
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD422") return { status: "invalid_input" };
        const refusal = refusalOf(code);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** The attachments of one work: the caller's own (studentId null) or, for a reader of it, a student's. */
    async list(
      token: string,
      assignmentId: string,
      studentId: string | null,
    ): Promise<WorkAttachmentList> {
      if (!isId(assignmentId) || (studentId !== null && !isId(studentId)))
        return { status: "not_found" };
      try {
        const read = async (
          tx: ActorTransaction,
          id: string | null,
        ): Promise<WorkAttachmentList> => {
          const { rows } = await tx.query<Row>(LIST_SQL, [assignmentId, id]);
          return { status: "read", attachments: rows.map(listedOf) };
        };
        if (studentId === null) return await withActor(token, (tx) => read(tx, null));
        return await withStudent(withActor, token, { assignmentId, ref: studentId }, (tx, { id }) =>
          read(tx, id),
        );
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** One attachment by id, for the student of its work or a reader of it. */
    async read(token: string, attachmentId: string): Promise<WorkAttachmentRead> {
      if (!isId(attachmentId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(READ_SQL, [attachmentId]);
          const row = rows[0];
          if (
            rows.length !== 1 ||
            row === undefined ||
            row.id !== attachmentId ||
            !isId(row.assignmentId) ||
            !isId(row.studentId)
          ) {
            throw new Error("invalid work attachment row");
          }
          const withheld = await namesWithheld(tx, row.assignmentId);
          return {
            status: "read",
            attachment: {
              ...listedOf(row),
              assignmentId: row.assignmentId,
              studentId: row.studentId,
              namesWithheld: withheld,
            },
          };
        });
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** The author marks one of their pictures as the blurred copy of another, or of one never sent here. */
    async addBlur(token: string, input: WorkAttachmentBlurInput): Promise<WorkAttachmentBlurAdd> {
      const { assignmentId, copyId, originalId } = input;
      if (!isId(assignmentId) || !isId(copyId) || (originalId !== null && !isId(originalId)))
        return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<BlurRow>(ADD_BLUR_SQL, [
            assignmentId,
            copyId,
            originalId,
          ]);
          const row = rows[0];
          // Confirmed inside the transaction, so another answer rolls the write back.
          if (
            rows.length !== 1 ||
            row?.copyId !== copyId ||
            row.originalId !== originalId ||
            typeof row.created !== "boolean"
          ) {
            throw new Error("unconfirmed work attachment blur");
          }
          return { status: "added", created: row.created };
        });
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD422") return { status: "invalid_input" };
        const refusal = refusalOf(code);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** The caller's own blurred copies in one work, oldest first. */
    async listBlurs(token: string, assignmentId: string): Promise<WorkAttachmentBlurList> {
      if (!isId(assignmentId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<BlurRow>(LIST_BLURS_SQL, [assignmentId]);
          return { status: "read", blurs: rows.map(blurOf) };
        });
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** Notes what the file of the caller's own picture said; the first file noted stays (`created` false). */
    async addOrigin(
      token: string,
      input: WorkAttachmentOriginInput,
    ): Promise<WorkAttachmentOriginAdd> {
      const { attachmentId, originalSha256, takenAt, removed } = input;
      if (!isId(attachmentId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<OriginRow>(ADD_ORIGIN_SQL, [
            attachmentId,
            originalSha256,
            takenAt,
            removed,
          ]);
          const row = rows[0];
          if (
            rows.length !== 1 ||
            row?.attachmentId !== attachmentId ||
            typeof row.created !== "boolean"
          ) {
            throw new Error("unconfirmed work attachment origin");
          }
          return { status: "added", created: row.created };
        });
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD422") return { status: "invalid_input" };
        const refusal = refusalOf(code);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** What the files of the caller's own pictures in one work said, oldest picture first. */
    async listOrigins(token: string, assignmentId: string): Promise<WorkAttachmentOriginList> {
      if (!isId(assignmentId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<OriginRow>(LIST_ORIGINS_SQL, [assignmentId]);
          return { status: "read", origins: rows.map(originOf) };
        });
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
  };
}

export type WorkAttachments = ReturnType<typeof createWorkAttachments>;
