// The port of a work's source list (SRV-7B; migrations 20261120180000 and
// 20261120190000). The student of the work saves and removes the own sources;
// a teacher of the work saves and removes recommended and required ones; both
// read the list. Every write goes through an RPC, never the table, and the
// student and institution come only from the session.
//
// The record is checked here in full (validateSources, document-schema-v2
// §2, the one source model of D-226) before the database checks its closed
// shape again; the DOI and the ISBN must already be in their one spelling
// (DOI in lowercase, ISBN as digits with a valid check digit). Refusals are
// outcomes, never thrown: ZD401 unauthorized, ZD403 not_found (one answer for
// every refusal, C-23), ZD422 invalid_input. Anything else is thrown.
import {
  hasUnwrittenSourceField,
  isPlainObject,
  isSourceDoi as isWorkSourceDoi,
  isSourceIsbn as isWorkSourceIsbn,
  isSourceType,
  isWrittenSourceType,
  judgeCandidate,
  missingSourceFields,
  SOURCE_TYPES_WITHOUT_STYLE_RULE,
  validateSources,
  type Duplicate,
  type DocumentSource,
  type DocumentSourceV5,
  type ValidationError,
} from "../../domain/index.ts";

import type { WithActor } from "../index.ts";

export type WorkSourceRequirement = "recommended" | "required";

export type WorkSource = {
  readonly id: string;
  readonly record: DocumentSource;
  readonly doi: string | null;
  readonly isbn: string | null;
  readonly undated: boolean;
  readonly requirement: WorkSourceRequirement | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type WorkSourceInput = {
  readonly assignmentId: string;
  readonly record: unknown;
  readonly doi?: string | null;
  readonly isbn?: string | null;
  readonly undated?: boolean;
};

/**
 * ED-POB-26-SRV: a source of the list as a v5 work holds it (v5 §2.12), ready to be put into one:
 * the DOI and the ISBN are in the record, and a source without a year has none. `missing` names
 * the fields a complete source of its type has and this one lacks; empty for a complete one.
 */
export type WorkSourceRecordV5 = {
  readonly id: string;
  readonly record: DocumentSourceV5;
  readonly missing: readonly string[];
  readonly requirement: WorkSourceRequirement | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

/**
 * ED-FAK-04-SRV, ED-FAK-05-SRV: a source of the list of any type v5 has. `hasStyleRule` is false
 * for a type the citation styles have no rule for, so its reference follows none.
 */
export type WorkSourceEntry = WorkSourceRecordV5 & { readonly hasStyleRule: boolean };

type Refusal = { readonly status: "unauthorized" | "not_found" };
export type WorkSourceList = { readonly status: "read"; readonly sources: WorkSource[] } | Refusal;
export type WorkSourceRecordList =
  { readonly status: "read"; readonly sources: WorkSourceRecordV5[] } | Refusal;
export type WorkSourceRecordSave =
  | { readonly status: "saved"; readonly source: WorkSourceRecordV5 }
  | Refusal
  | { readonly status: "invalid_input" };
export type WorkSourceEntryList =
  { readonly status: "read"; readonly sources: WorkSourceEntry[] } | Refusal;
export type WorkSourceEntrySave =
  | { readonly status: "saved"; readonly source: WorkSourceEntry }
  | Refusal
  | { readonly status: "invalid_input" };
export type WorkSourceSave =
  | { readonly status: "saved"; readonly source: WorkSource }
  | Refusal
  | { readonly status: "invalid_input" };
export type WorkSourceRemove = { readonly status: "removed" | "absent" } | Refusal;
/** SRV-LIT-UVOZ-ATOM: one imported candidate, decided and saved in one transaction. */
type Import<Source> =
  | { readonly status: "saved"; readonly source: Source }
  | ({ readonly status: "duplicate" } & Duplicate)
  | { readonly status: "list_full" }
  | Refusal
  | { readonly status: "invalid_input" };
export type WorkSourceImport = Import<WorkSource>;
export type WorkSourceRecordImport = Import<WorkSourceRecordV5>;
export type WorkSourceEntryImport = Import<WorkSourceEntry>;

const FIELDS =
  'id, record, doi, isbn, undated, requirement, created_at AS "createdAt", updated_at AS "updatedAt"';
const LIST_SQL = `SELECT ${FIELDS} FROM institution.work_sources($1::uuid, $2::uuid)`;
const RECORDS_SQL = `SELECT ${FIELDS} FROM institution.work_source_records($1::uuid)`;
const RECORD_SAVE_SQL = `SELECT ${FIELDS} FROM institution.save_work_source_record($1::uuid, $2::jsonb, $3::text, $4::text, $5::boolean, $6::boolean)`;
// Every type of v5; the two above leave the added ones out and do not write over them.
const ENTRIES_SQL = `SELECT ${FIELDS} FROM institution.work_source_entries($1::uuid)`;
const ENTRY_SAVE_SQL = `SELECT ${FIELDS} FROM institution.save_work_source_entry($1::uuid, $2::jsonb, $3::text, $4::text, $5::boolean, $6::boolean)`;
const SAVE_SQL = `SELECT ${FIELDS} FROM institution.save_work_source($1::uuid, $2::jsonb, $3::text, $4::text, $5::boolean)`;
const TEACHER_SAVE_SQL = `SELECT ${FIELDS}
  FROM institution.save_teacher_work_source($1::uuid, $2::uuid, $3::jsonb, $4::text, $5::text, $6::text, $7::boolean)`;
// SRV-LIT-UVOZ-ATOM: the lock save_work_source and save_teacher_work_source take on the student's
// list of the work (20261120180000, 20261120190000), the same key spelled the same way: uuid to
// text is its one lowercase spelling, and app.current_user_id() is require_actor's user. Taken
// first, so the list read after it already holds every source a writer of the same list committed
// before; save_work_source takes it again in the same transaction (an advisory lock nests). With
// no session the key is null and nothing is locked; the list read then answers ZD401.
const IMPORT_LOCK_SQL =
  "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('work_source:' || $1::uuid || ':' || app.current_user_id(), 0))";
const REMOVE_SQL = "SELECT institution.delete_work_source($1::uuid, $2::uuid) AS removed";
const TEACHER_REMOVE_SQL =
  "SELECT institution.delete_teacher_work_source($1::uuid, $2::uuid, $3::uuid) AS removed";

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type WorkSourceRow = {
  id: unknown;
  record: unknown;
  doi: unknown;
  isbn: unknown;
  undated: unknown;
  requirement: unknown;
  createdAt: unknown;
  updatedAt: unknown;
};

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);

// The document holds the same two (v5 §2.12), so one rule reads both.
export { isWorkSourceDoi, isWorkSourceIsbn };

/** The record checked as one entry of `sources`, or undefined. */
function recordOf(value: unknown): DocumentSource | undefined {
  if (!isPlainObject(value)) return undefined;
  const errors: ValidationError[] = [];
  const [source] = validateSources([value], errors);
  return errors.length === 0 ? source : undefined;
}

/** The record checked as one entry of `sources` of a v5 document, of any type, or undefined. */
function entryOf(value: unknown): DocumentSourceV5 | undefined {
  if (!isPlainObject(value)) return undefined;
  const errors: ValidationError[] = [];
  const [source] = validateSources([value], errors, 5);
  return errors.length === 0 ? source : undefined;
}

/**
 * The same for the routes that hold the first four types alone: the added ones (v5 §2.12.1) are
 * neither saved nor listed there, and the database refuses them on that path too (ZD422).
 */
function recordV5Of(value: unknown): DocumentSourceV5 | undefined {
  const source = entryOf(value);
  // Nor is a source with a field today's client does not read (SOURCE_FIELDS_NOT_WRITTEN).
  return isSourceType(source?.type) && !hasUnwrittenSourceField(source) ? source : undefined;
}

type Checked = {
  record: DocumentSource;
  doi: string | null;
  isbn: string | null;
  undated: boolean;
};

function checkedOf(input: WorkSourceInput): Checked | undefined {
  const record = recordOf(input.record);
  const doi = input.doi ?? null;
  const isbn = input.isbn ?? null;
  const undated = input.undated ?? false;
  if (record === undefined || !isId(input.assignmentId) || typeof undated !== "boolean")
    return undefined;
  if ((doi !== null && !isWorkSourceDoi(doi)) || (isbn !== null && !isWorkSourceIsbn(isbn)))
    return undefined;
  return { record, doi, isbn, undated };
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("invalid work source timestamp");
  }
  return value.toISOString();
}

function sourceOf(row: WorkSourceRow): WorkSource {
  const record = recordOf(row.record);
  const { requirement } = row;
  if (
    !isId(row.id) ||
    record === undefined ||
    record.id !== row.id ||
    (row.doi !== null && !isWorkSourceDoi(row.doi)) ||
    (row.isbn !== null && typeof row.isbn !== "string") ||
    typeof row.undated !== "boolean" ||
    (requirement !== null && requirement !== "recommended" && requirement !== "required")
  ) {
    throw new Error("invalid work source row");
  }
  return {
    id: row.id,
    record,
    doi: row.doi,
    isbn: row.isbn,
    undated: row.undated,
    requirement,
    createdAt: instantOf(row.createdAt),
    updatedAt: instantOf(row.updatedAt),
  };
}

/**
 * The missing fields a source entry response lists. The designation of a standard (TEH-18) is not
 * one of the values the published contract has, and adding it breaks existing clients, so it is
 * left out here; the client sees it in `record` and export still marks the source incomplete.
 */
const listedMissing = (record: Parameters<typeof missingSourceFields>[0]): string[] =>
  missingSourceFields(record).filter((field) => field !== "standardNumber");

/**
 * What a stored source is as a v5 source. The year of an undated v2 record only fills a place that
 * record requires, so it is left out here.
 */
export function heldV5Of(
  row: Pick<WorkSourceRow, "id" | "record" | "doi" | "isbn" | "undated">,
  check: typeof entryOf = recordV5Of,
): Pick<WorkSourceRecordV5, "id" | "record" | "missing"> {
  const held = isPlainObject(row.record) ? { ...row.record } : {};
  if (row.undated === true) delete held.year;
  const record = check({
    ...held,
    ...(row.doi === null ? {} : { doi: row.doi }),
    ...(row.isbn === null ? {} : { isbn: row.isbn }),
  });
  if (record === undefined || record.id !== row.id || typeof row.undated !== "boolean") {
    throw new Error("invalid work source row");
  }
  return { id: record.id, record, missing: listedMissing(record) };
}

/** The same for a source of any type, with whether the citation styles have a rule for it. */
export function heldEntryOf(
  row: Parameters<typeof heldV5Of>[0],
): Pick<WorkSourceEntry, "id" | "record" | "missing" | "hasStyleRule"> {
  const held = heldV5Of(row, entryOf);
  return { ...held, hasStyleRule: !SOURCE_TYPES_WITHOUT_STYLE_RULE.includes(held.record.type) };
}

function listedOf<Held>(
  row: WorkSourceRow,
  held: Held,
): Held & Pick<WorkSourceRecordV5, "requirement" | "createdAt" | "updatedAt"> {
  const { requirement } = row;
  if (requirement !== null && requirement !== "recommended" && requirement !== "required") {
    throw new Error("invalid work source row");
  }
  return {
    ...held,
    requirement,
    createdAt: instantOf(row.createdAt),
    updatedAt: instantOf(row.updatedAt),
  };
}

const sourceV5Of = (row: WorkSourceRow): WorkSourceRecordV5 => listedOf(row, heldV5Of(row));
const sourceEntryOf = (row: WorkSourceRow): WorkSourceEntry => listedOf(row, heldEntryOf(row));

/** What RECORD_SAVE_SQL and ENTRY_SAVE_SQL take for a checked v5 record; one v2 can hold too is not extended. */
function recordParams(assignmentId: string, checked: DocumentSourceV5): unknown[] {
  const { doi = null, isbn = null, ...record } = checked;
  const extended = recordOf(record) === undefined;
  const undated = record.year === undefined;
  return [assignmentId, JSON.stringify(record), doi, isbn, undated, extended];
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

export function createWorkSources(withActor: WithActor) {
  async function save<Source>(
    token: string,
    sql: string,
    params: unknown[],
    id: string,
    read: (row: WorkSourceRow) => Source,
  ): Promise<
    { readonly status: "saved"; readonly source: Source } | Refusal | { status: "invalid_input" }
  > {
    try {
      return await withActor(token, async (tx) => {
        const { rows } = await tx.query<WorkSourceRow>(sql, params);
        const row = rows[0];
        // Confirmed inside the transaction, so a result that is not the
        // saved source rolls the write back.
        if (rows.length !== 1 || row === undefined || row.id !== id)
          throw new Error("unconfirmed work source");
        return { status: "saved", source: read(row) };
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD422") return { status: "invalid_input" };
      const refusal = refusalOf(code);
      if (refusal !== undefined) return refusal;
      throw error;
    }
  }

  /**
   * SRV-LIT-UVOZ-ATOM: in one transaction under the list's lock the list is read again, the
   * candidate is checked against it for a repeat (DOI, else title) and for the bound, and only a
   * new one that fits is saved. The list is that of every type, so the source a duplicate names (`of`)
   * may be one the older routes leave out. Two imports of the same work, from any session or server instance,
   * so never both save one source, and the bound holds at commit.
   */
  async function importOne<Source>(
    token: string,
    assignmentId: string,
    candidate: { readonly id: string; readonly doi: string | null; readonly title: string },
    sql: string,
    params: unknown[],
    read: (row: WorkSourceRow) => Source,
  ): Promise<Import<Source>> {
    try {
      return await withActor(token, async (tx): Promise<Import<Source>> => {
        await tx.query(IMPORT_LOCK_SQL, [assignmentId]);
        const listed = await tx.query<WorkSourceRow>(ENTRIES_SQL, [assignmentId]);
        const existing = listed.rows.map(sourceEntryOf);
        if (existing.some((source) => source.id === candidate.id))
          throw new Error("import candidate id already in the list");
        const verdict = judgeCandidate(
          { doi: candidate.doi, title: candidate.title },
          existing.map((source) => ({
            id: source.id,
            doi: source.record.doi ?? null,
            title: source.record.title,
          })),
        );
        if (verdict !== null && "of" in verdict) return { status: "duplicate", ...verdict };
        if (verdict !== null) return { status: "list_full" };
        const { rows } = await tx.query<WorkSourceRow>(sql, params);
        const row = rows[0];
        if (rows.length !== 1 || row === undefined || row.id !== candidate.id)
          throw new Error("unconfirmed work source");
        return { status: "saved", source: read(row) };
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD422") return { status: "invalid_input" };
      const refusal = refusalOf(code);
      if (refusal !== undefined) return refusal;
      throw error;
    }
  }

  async function remove(token: string, sql: string, params: unknown[]): Promise<WorkSourceRemove> {
    try {
      return await withActor(token, async (tx) => {
        const { rows } = await tx.query<{ removed: unknown }>(sql, params);
        const removed = rows[0]?.removed;
        if (rows.length !== 1 || typeof removed !== "boolean")
          throw new Error("unconfirmed work source removal");
        return { status: removed ? "removed" : "absent" };
      });
    } catch (error) {
      const refusal = refusalOf(codeOf(error));
      if (refusal !== undefined) return refusal;
      throw error;
    }
  }

  /** Every source of the caller's own work that `sql` lists. */
  async function listOwn<Source>(
    token: string,
    assignmentId: string,
    sql: string,
    read: (row: WorkSourceRow) => Source,
  ): Promise<{ readonly status: "read"; readonly sources: Source[] } | Refusal> {
    if (!isId(assignmentId)) return { status: "not_found" };
    try {
      return await withActor(token, async (tx) => {
        const { rows } = await tx.query<WorkSourceRow>(sql, [assignmentId]);
        return { status: "read", sources: rows.map(read) };
      });
    } catch (error) {
      const refusal = refusalOf(codeOf(error));
      if (refusal !== undefined) return refusal;
      throw error;
    }
  }

  return {
    /** The list of one work: the caller's own (studentId null) or, for a teacher of it, a student's. */
    async list(
      token: string,
      assignmentId: string,
      studentId: string | null,
    ): Promise<WorkSourceList> {
      if (!isId(assignmentId) || (studentId !== null && !isId(studentId)))
        return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<WorkSourceRow>(LIST_SQL, [assignmentId, studentId]);
          return { status: "read", sources: rows.map(sourceOf) };
        });
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /**
     * SRV-LIT-UVOZ-ATOM: the student of the work imports one candidate (a new id), saved by the
     * same RPC as a source typed by hand (importOne).
     */
    async importSource(token: string, input: WorkSourceInput): Promise<WorkSourceImport> {
      const checked = checkedOf(input);
      if (checked === undefined) return { status: "invalid_input" };
      const { record, doi, isbn, undated } = checked;
      return importOne(
        token,
        input.assignmentId,
        { id: record.id, doi, title: record.title },
        SAVE_SQL,
        [input.assignmentId, JSON.stringify(record), doi, isbn, undated],
        sourceOf,
      );
    },
    /** ED-POB-26-SRV: the same for a candidate given as v5 holds it, complete or not. */
    async importRecord(
      token: string,
      input: { readonly assignmentId: string; readonly record: unknown },
    ): Promise<WorkSourceRecordImport> {
      const record = recordV5Of(input.record);
      if (record === undefined || !isId(input.assignmentId)) return { status: "invalid_input" };
      return importOne(
        token,
        input.assignmentId,
        { id: record.id, doi: record.doi ?? null, title: record.title },
        RECORD_SAVE_SQL,
        recordParams(input.assignmentId, record),
        sourceV5Of,
      );
    },
    /** ED-FAK-04-SRV: the same for a candidate of any type v5 has; one not yet written is refused. */
    async importEntry(
      token: string,
      input: { readonly assignmentId: string; readonly record: unknown },
    ): Promise<WorkSourceEntryImport> {
      const record = entryOf(input.record);
      if (
        record === undefined ||
        !isWrittenSourceType(record.type) ||
        hasUnwrittenSourceField(record) ||
        !isId(input.assignmentId)
      )
        return { status: "invalid_input" };
      return importOne(
        token,
        input.assignmentId,
        { id: record.id, doi: record.doi ?? null, title: record.title },
        ENTRY_SAVE_SQL,
        recordParams(input.assignmentId, record),
        sourceEntryOf,
      );
    },
    /** The student of the work adds or changes an own source. */
    async save(token: string, input: WorkSourceInput): Promise<WorkSourceSave> {
      const checked = checkedOf(input);
      if (checked === undefined) return { status: "invalid_input" };
      const { record, doi, isbn, undated } = checked;
      return save(
        token,
        SAVE_SQL,
        [input.assignmentId, JSON.stringify(record), doi, isbn, undated],
        record.id,
        sourceOf,
      );
    },
    /**
     * Every source of the caller's own work of the first four types as v5 holds it, those `list`
     * leaves out included (an incomplete one, or one with a field only v5 has).
     */
    listRecords: (token: string, assignmentId: string): Promise<WorkSourceRecordList> =>
      listOwn(token, assignmentId, RECORDS_SQL, sourceV5Of),
    /** ED-FAK-04-SRV: every source of the caller's own work, whatever its type. */
    listEntries: (token: string, assignmentId: string): Promise<WorkSourceEntryList> =>
      listOwn(token, assignmentId, ENTRIES_SQL, sourceEntryOf),
    /**
     * The student of the work adds or changes an own source given as v5 holds it. One that v2
     * can hold too is stored as before, so `list` still reads it.
     */
    async saveRecord(
      token: string,
      input: { readonly assignmentId: string; readonly record: unknown },
    ): Promise<WorkSourceRecordSave> {
      const checked = recordV5Of(input.record);
      if (checked === undefined || !isId(input.assignmentId)) return { status: "invalid_input" };
      return save(
        token,
        RECORD_SAVE_SQL,
        recordParams(input.assignmentId, checked),
        checked.id,
        sourceV5Of,
      );
    },
    /**
     * ED-FAK-04-SRV: the same for a source of any type. One the web does not read yet
     * (`SOURCE_TYPES_NOT_WRITTEN`) is refused, as in the text of a work.
     */
    async saveEntry(
      token: string,
      input: { readonly assignmentId: string; readonly record: unknown },
    ): Promise<WorkSourceEntrySave> {
      const checked = entryOf(input.record);
      if (
        checked === undefined ||
        !isWrittenSourceType(checked.type) ||
        hasUnwrittenSourceField(checked) ||
        !isId(input.assignmentId)
      )
        return { status: "invalid_input" };
      return save(
        token,
        ENTRY_SAVE_SQL,
        recordParams(input.assignmentId, checked),
        checked.id,
        sourceEntryOf,
      );
    },
    /** A teacher of the work adds or changes a recommended or required source. */
    async saveForStudent(
      token: string,
      input: WorkSourceInput & {
        readonly studentId: string;
        readonly requirement: WorkSourceRequirement;
      },
    ): Promise<WorkSourceSave> {
      const checked = checkedOf(input);
      const { studentId, requirement } = input;
      if (
        checked === undefined ||
        !isId(studentId) ||
        (requirement !== "recommended" && requirement !== "required")
      ) {
        return { status: "invalid_input" };
      }
      const { record, doi, isbn, undated } = checked;
      const params = [
        input.assignmentId,
        studentId,
        JSON.stringify(record),
        requirement,
        doi,
        isbn,
        undated,
      ];
      return save(token, TEACHER_SAVE_SQL, params, record.id, sourceOf);
    },
    /** The student of the work removes an own source. */
    async remove(token: string, assignmentId: string, sourceId: string): Promise<WorkSourceRemove> {
      if (!isId(assignmentId) || !isId(sourceId)) return { status: "not_found" };
      return remove(token, REMOVE_SQL, [assignmentId, sourceId]);
    },
    /** A teacher of the work removes a recommended or required source. */
    async removeForStudent(
      token: string,
      assignmentId: string,
      studentId: string,
      sourceId: string,
    ): Promise<WorkSourceRemove> {
      if (!isId(assignmentId) || !isId(studentId) || !isId(sourceId))
        return { status: "not_found" };
      return remove(token, TEACHER_REMOVE_SQL, [assignmentId, studentId, sourceId]);
    },
  };
}

export type WorkSources = ReturnType<typeof createWorkSources>;
