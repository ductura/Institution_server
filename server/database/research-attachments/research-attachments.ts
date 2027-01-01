// The port of a work's research attachments (SRV-PRILOZI-ISTR; migration
// 20261222230000): a data set, a questionnaire or code with its description.
// The student of the work records a file whose bytes the server has already
// stored, with its first description, and records later descriptions; the
// student and a reader of the work list the files, read one by id and read
// the package of the submission. Every write goes through an RPC, never the
// tables, and the student and institution come only from the session. Files
// and descriptions are append-only.
//
// The input is checked here before the database checks it again (the domain's
// rules in server/domain/research-attachments). Refusals are outcomes, never
// thrown: ZD401 unauthorized, ZD403 not_found (one answer for every refusal,
// C-23), ZD409 conflict (a description that is not the newest), ZD422
// invalid_input (also a work at its bound of 50 files or 200 MiB), ZD423
// already_submitted (the work has a live submission). Anything else is thrown.
import {
  isResearchAttachmentFileName,
  isResearchAttachmentKind,
  isResearchAttachmentMediaType,
  RESEARCH_ATTACHMENT_MAX_BYTES,
  type ResearchAttachmentDescription,
  type ResearchAttachmentKind,
  type ResearchAttachmentMediaType,
} from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { namesWithheld, withStudent } from "../work-ref/index.ts";

export type ResearchAttachment = {
  readonly id: string;
  readonly kind: ResearchAttachmentKind;
  readonly fileName: string;
  readonly mediaType: ResearchAttachmentMediaType;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageRef: string;
  readonly createdAt: string;
  readonly version: number;
  readonly describedAt: string;
  readonly description: ResearchAttachmentDescription;
};

/** One file read by id, with the work it belongs to. */
export type ResearchAttachmentRecord = ResearchAttachment & {
  readonly assignmentId: string;
  readonly studentId: string;
};

/** One file of a submission package, with its newest description (fixed while the request is live). */
export type ResearchPackageItem = {
  readonly id: string;
  readonly kind: ResearchAttachmentKind;
  readonly fileName: string;
  readonly mediaType: ResearchAttachmentMediaType;
  readonly byteSize: number;
  readonly sha256: string;
  readonly version: number;
  readonly description: ResearchAttachmentDescription;
};

export type ResearchPackage = {
  readonly state: "none" | "pending" | "confirmed";
  readonly submittedAt: string | null;
  readonly attachments: ResearchPackageItem[];
};

export type ResearchAttachmentInput = {
  readonly assignmentId: string;
  readonly kind: ResearchAttachmentKind;
  readonly fileName: string;
  readonly mediaType: ResearchAttachmentMediaType;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageRef: string;
  readonly description: ResearchAttachmentDescription;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
type WriteRefusal =
  Refusal | { readonly status: "invalid_input" | "already_submitted" | "conflict" };
export type ResearchAttachmentAdd =
  | { readonly status: "added"; readonly attachment: ResearchAttachment; readonly created: boolean }
  | WriteRefusal;
export type ResearchAttachmentDescribe =
  { readonly status: "described"; readonly attachment: ResearchAttachment } | WriteRefusal;
export type ResearchAttachmentList =
  | {
      readonly status: "read";
      readonly attachments: ResearchAttachment[];
      readonly submission: ResearchPackage;
    }
  | Refusal;
export type ResearchAttachmentRead =
  { readonly status: "read"; readonly attachment: ResearchAttachmentRecord } | Refusal;

const FIELDS =
  'id, kind, file_name AS "fileName", media_type AS "mediaType", byte_size AS "byteSize", sha256, ' +
  'storage_ref AS "storageRef", created_at AS "createdAt", version, title, authors, year, ' +
  'version_label AS "versionLabel", description, license, included, recorded_at AS "recordedAt"';
const ADD_SQL = `SELECT ${FIELDS}, created
  FROM institution.add_research_attachment($1::uuid, $2::text, $3::text, $4::text, $5::integer, $6::text,
    $7::text, $8::text, $9::text[], $10::integer, $11::text, $12::text, $13::text, $14::boolean)`;
const DESCRIBE_SQL = `SELECT ${FIELDS}
  FROM institution.describe_research_attachment($1::uuid, $2::integer, $3::text, $4::text[], $5::integer,
    $6::text, $7::text, $8::text, $9::boolean)`;
const LIST_SQL = `SELECT ${FIELDS} FROM institution.research_attachments($1::uuid, $2::uuid)`;
const PACKAGE_SQL = `SELECT state, requested_at AS "requestedAt", attachments
  FROM institution.research_attachment_package($1::uuid, $2::uuid)`;
const READ_SQL = `SELECT ${FIELDS}, assignment_id AS "assignmentId", student_id AS "studentId"
  FROM institution.read_research_attachment($1::uuid)`;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const STORAGE_REF = /^[!-~]{1,1024}$/u;
const STATES = { ceka: "pending", potvrdeno: "confirmed", none: "none" } as const;

type Row = Record<string, unknown>;

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);

const isWhole = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isOptionalText = (value: unknown): value is string | null => value === null || isText(value);

function instantOf(value: unknown): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new Error("invalid research attachment timestamp");
  }
  return date.toISOString();
}

function descriptionOf(row: Row, included: unknown): ResearchAttachmentDescription {
  const { title, authors, year, versionLabel, description, license } = row;
  if (
    !isText(title) ||
    !Array.isArray(authors) ||
    authors.length < 1 ||
    !authors.every(isText) ||
    (year !== null && !isWhole(year, 1900, 2100)) ||
    !isOptionalText(versionLabel) ||
    !isOptionalText(description) ||
    !isOptionalText(license) ||
    typeof included !== "boolean"
  ) {
    throw new Error("invalid research attachment description");
  }
  return {
    title,
    authors: [...(authors as string[])],
    year: year as number | null,
    versionLabel,
    description,
    license,
    includeInSubmission: included,
  };
}

function fileOf(row: Row) {
  if (
    typeof row.id !== "string" ||
    !UUID_V4.test(row.id) ||
    !isResearchAttachmentKind(row.kind) ||
    !isResearchAttachmentFileName(row.fileName) ||
    !isResearchAttachmentMediaType(row.mediaType) ||
    !isWhole(row.byteSize, 1, RESEARCH_ATTACHMENT_MAX_BYTES) ||
    typeof row.sha256 !== "string" ||
    !SHA256.test(row.sha256) ||
    !isWhole(row.version, 1, 1000)
  ) {
    throw new Error("invalid research attachment row");
  }
  return {
    id: row.id,
    kind: row.kind,
    fileName: row.fileName,
    mediaType: row.mediaType,
    byteSize: row.byteSize,
    sha256: row.sha256,
    version: row.version,
  };
}

function attachmentOf(row: Row): ResearchAttachment {
  if (typeof row.storageRef !== "string" || !STORAGE_REF.test(row.storageRef)) {
    throw new Error("invalid research attachment row");
  }
  return {
    ...fileOf(row),
    storageRef: row.storageRef,
    createdAt: instantOf(row.createdAt),
    describedAt: instantOf(row.recordedAt),
    description: descriptionOf(row, row.included),
  };
}

function packageOf(row: Row | undefined): ResearchPackage {
  const state = typeof row?.state === "string" ? row.state : undefined;
  if (
    row === undefined ||
    state === undefined ||
    !(state in STATES) ||
    !Array.isArray(row.attachments)
  ) {
    throw new Error("invalid research attachment package");
  }
  const mapped = STATES[state as keyof typeof STATES];
  const attachments = row.attachments.map((item: unknown): ResearchPackageItem => {
    if (item === null || typeof item !== "object") throw new Error("invalid package item");
    const entry = item as Row;
    return { ...fileOf(entry), description: descriptionOf(entry, true) };
  });
  if (mapped === "none") {
    if (attachments.length > 0 || row.requestedAt !== null) {
      throw new Error("invalid research attachment package");
    }
    return { state: mapped, submittedAt: null, attachments };
  }
  return { state: mapped, submittedAt: instantOf(row.requestedAt), attachments };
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

function descriptionParams(description: ResearchAttachmentDescription): unknown[] {
  return [
    description.title,
    [...description.authors],
    description.year,
    description.versionLabel,
    description.description,
    description.license,
    description.includeInSubmission,
  ];
}

async function submittedOf(
  tx: ActorTransaction,
  assignmentId: string,
  studentId: string | null,
): Promise<ResearchPackage> {
  const { rows } = await tx.query<Row>(PACKAGE_SQL, [assignmentId, studentId]);
  if (rows.length !== 1) throw new Error("invalid research attachment package");
  return packageOf(rows[0]);
}

/** The files handed in with the caller's own work, in the transaction of the reader that asks. */
export const readSubmittedAttachments = (tx: ActorTransaction, assignmentId: string) =>
  submittedOf(tx, assignmentId, null);

async function listOf(
  tx: ActorTransaction,
  assignmentId: string,
  studentId: string | null,
): Promise<ResearchAttachmentList> {
  const files = await tx.query<Row>(LIST_SQL, [assignmentId, studentId]);
  const submission = await submittedOf(tx, assignmentId, studentId);
  return { status: "read", attachments: files.rows.map(attachmentOf), submission };
}

export function createResearchAttachments(withActor: WithActor) {
  return {
    /** The student of the work records a file whose bytes are already stored, with its first description. */
    async add(token: string, input: ResearchAttachmentInput): Promise<ResearchAttachmentAdd> {
      if (
        !isId(input.assignmentId) ||
        !isResearchAttachmentKind(input.kind) ||
        !isResearchAttachmentFileName(input.fileName) ||
        !isResearchAttachmentMediaType(input.mediaType) ||
        !isWhole(input.byteSize, 1, RESEARCH_ATTACHMENT_MAX_BYTES) ||
        !SHA256.test(input.sha256) ||
        !STORAGE_REF.test(input.storageRef)
      ) {
        return { status: "invalid_input" };
      }
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(ADD_SQL, [
            input.assignmentId,
            input.kind,
            input.fileName,
            input.mediaType,
            input.byteSize,
            input.sha256,
            input.storageRef,
            ...descriptionParams(input.description),
          ]);
          const row = rows[0];
          // Confirmed inside the transaction, so an answer that is not this
          // file rolls the write back.
          if (
            rows.length !== 1 ||
            row === undefined ||
            row.sha256 !== input.sha256 ||
            typeof row.created !== "boolean"
          ) {
            throw new Error("unconfirmed research attachment");
          }
          return { status: "added", attachment: attachmentOf(row), created: row.created };
        });
      } catch (error) {
        const refusal = writeRefusalOf(error);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** The student records the next description of an own file; expectedVersion must be the newest. */
    async describe(
      token: string,
      attachmentId: string,
      expectedVersion: number,
      description: ResearchAttachmentDescription,
    ): Promise<ResearchAttachmentDescribe> {
      if (!isId(attachmentId)) return { status: "not_found" };
      if (!isWhole(expectedVersion, 1, 1000)) return { status: "invalid_input" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Row>(DESCRIBE_SQL, [
            attachmentId,
            expectedVersion,
            ...descriptionParams(description),
          ]);
          const row = rows[0];
          if (
            rows.length !== 1 ||
            row === undefined ||
            row.id !== attachmentId ||
            row.version !== expectedVersion + 1
          ) {
            throw new Error("unconfirmed research attachment description");
          }
          return { status: "described", attachment: attachmentOf(row) };
        });
      } catch (error) {
        const refusal = writeRefusalOf(error);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /** The files of one work and the package of its submission: the caller's own (studentId null) or, for a reader, a student's; not found for a reader who is not told the names. */
    async list(
      token: string,
      assignmentId: string,
      studentId: string | null,
    ): Promise<ResearchAttachmentList> {
      if (!isId(assignmentId) || (studentId !== null && !isId(studentId)))
        return { status: "not_found" };
      try {
        if (studentId === null) {
          return await withActor(token, (tx) => listOf(tx, assignmentId, null));
        }
        return await withStudent(
          withActor,
          token,
          { assignmentId, ref: studentId },
          async (tx, student): Promise<ResearchAttachmentList> =>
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
    /** One file by id, for the student of its work or a reader of it who may be told the names. */
    async read(token: string, attachmentId: string): Promise<ResearchAttachmentRead> {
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
            throw new Error("invalid research attachment row");
          }
          if (await namesWithheld(tx, row.assignmentId)) return { status: "not_found" };
          return {
            status: "read",
            attachment: {
              ...attachmentOf(row),
              assignmentId: row.assignmentId,
              studentId: row.studentId,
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

export type ResearchAttachments = ReturnType<typeof createResearchAttachments>;
