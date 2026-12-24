// PROC-KT-SRV kontrolne-tocke-uvoz-verzije (contract docs/contracts/milestone-versions-v1.md,
// migration 20261221780000_milestone_import_version.sql): the database port of the versions
// of a work written outside Ductura, uploaded against a milestone of its assignment. One call
// is one withActor transaction over one RPC of schema collaboration. Who may is the database's
// (C-23): the student owner writes, the owner and a teacher of the assignment read, the
// teacher only what was sent for review (C-19, D-202). Every refusal of access, an unknown
// work and a milestone of another assignment are one not_found (ZD403). The answer is a
// closed status, never a database message. No file name or other metadata ever reaches it.
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type MilestoneVersionRefusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};
export type MilestoneVersionFormat = "docx" | "odt";
export type MilestoneVersionPrepared =
  | {
      readonly status: "prepared";
      readonly preparedAt: string;
      /** ARH-S9b: the version was already kept by the first request under this key. */
      readonly replayed?: true;
    }
  | { readonly status: "not_allowed" };
export type MilestoneVersionConfirmRejection =
  "NOT_FOUND" | "MANIFEST_MISMATCH" | "EXPIRED" | "IMPORT_NOT_ALLOWED";
export type MilestoneVersionConfirmed =
  | { readonly status: "confirmed" | "already-confirmed"; readonly confirmedAt: string }
  | { readonly status: "rejected"; readonly code: MilestoneVersionConfirmRejection };
export type MilestoneVersionShared =
  | { readonly status: "shared" | "already-shared"; readonly sharedAt: string }
  | { readonly status: "not_found" };
export type MilestoneVersionListed = {
  readonly versionId: string;
  readonly milestoneId: string;
  readonly fileFormat: MilestoneVersionFormat;
  readonly rawByteLength: number;
  readonly confirmedAt: string;
  readonly sharedAt: string | null;
};
export type MilestoneVersionList = {
  readonly status: "listed";
  readonly versions: readonly MilestoneVersionListed[];
};
/** The contents (JCS of document v2) of the versions asked for that the caller may see. */
export type MilestoneVersionPair = {
  readonly status: "read";
  readonly contents: ReadonlyMap<string, string>;
};

export type PrepareMilestoneVersionInput = {
  readonly documentId: string;
  readonly milestoneId: string;
  readonly versionId: string;
  readonly fileFormat: MilestoneVersionFormat;
  readonly rawByteLength: number;
  readonly content: string;
  readonly contentSha256: string;
  /**
   * ARH-S9b: the version id is read from a request key, so a row already there with
   * the same content is this same request again; absent, an existing row is refused.
   */
  readonly once?: boolean;
};

export type MilestoneVersions = {
  prepare(
    token: string,
    input: PrepareMilestoneVersionInput,
  ): Promise<MilestoneVersionPrepared | MilestoneVersionRefusal>;
  confirm(
    token: string,
    documentId: string,
    milestoneId: string,
    versionId: string,
    contentSha256: string,
  ): Promise<MilestoneVersionConfirmed | MilestoneVersionRefusal>;
  share(
    token: string,
    documentId: string,
    milestoneId: string,
    versionId: string,
  ): Promise<MilestoneVersionShared | MilestoneVersionRefusal>;
  list(token: string, documentId: string): Promise<MilestoneVersionList | MilestoneVersionRefusal>;
  pair(
    token: string,
    documentId: string,
    from: string,
    to: string,
  ): Promise<MilestoneVersionPair | MilestoneVersionRefusal>;
};

const SQL = {
  prepare:
    'SELECT outcome, prepared_at AS "preparedAt" FROM collaboration.prepare_milestone_version($1, $2, $3, $4, $5, $6, $7)',
  prepareOnce:
    'SELECT outcome, prepared_at AS "preparedAt", replayed FROM collaboration.prepare_milestone_version_once($1, $2, $3, $4, $5, $6, $7)',
  confirm:
    'SELECT outcome, confirmed_at AS "confirmedAt" FROM collaboration.confirm_milestone_version($1, $2, $3, $4)',
  share:
    'SELECT outcome, shared_at AS "sharedAt" FROM collaboration.share_milestone_version($1, $2, $3)',
  list: `SELECT version_id AS "versionId", milestone_id AS "milestoneId", file_format AS "fileFormat",
       raw_byte_length AS "rawByteLength", confirmed_at AS "confirmedAt", shared_at AS "sharedAt"
  FROM collaboration.list_milestone_versions($1)`,
  pair: 'SELECT version_id AS "versionId", content FROM collaboration.read_milestone_version_pair($1, $2, $3)',
} as const;
/** The database returns at most this many versions of one work. */
const MAX_LISTED = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REJECTIONS: readonly string[] = [
  "NOT_FOUND",
  "MANIFEST_MISMATCH",
  "EXPIRED",
  "IMPORT_NOT_ALLOWED",
];

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): MilestoneVersionRefusal {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  // ZD409 is only the id of an earlier request with other content; the routes declare no 409.
  if (code === "ZD422" || code === "ZD409") return { status: "invalid" };
  return { status: "unavailable" };
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
}

function listedOf(row: Record<string, unknown>): MilestoneVersionListed {
  const { versionId, milestoneId, fileFormat, rawByteLength } = row;
  if (typeof versionId !== "string" || !UUID.test(versionId)) throw new Malformed();
  if (typeof milestoneId !== "string" || !UUID.test(milestoneId)) throw new Malformed();
  if (fileFormat !== "docx" && fileFormat !== "odt") throw new Malformed();
  if (
    typeof rawByteLength !== "number" ||
    !Number.isSafeInteger(rawByteLength) ||
    rawByteLength < 1
  )
    throw new Malformed();
  return {
    versionId,
    milestoneId,
    fileFormat,
    rawByteLength,
    confirmedAt: instantOf(row.confirmedAt),
    sharedAt: row.sharedAt === null ? null : instantOf(row.sharedAt),
  };
}

export function createMilestoneVersions(withActor: WithActor): MilestoneVersions {
  async function rowsOf(
    token: string,
    sql: string,
    params: unknown[],
  ): Promise<Record<string, unknown>[] | MilestoneVersionRefusal> {
    try {
      return await withActor(
        token,
        async (tx: ActorTransaction) => (await tx.query<Record<string, unknown>>(sql, params)).rows,
      );
    } catch (thrown) {
      return refusal(thrown);
    }
  }
  /** The rows of a read that also a teacher asks for: the work first, then the other parameters. */
  async function rowsOfWork(
    token: string,
    sql: string,
    documentId: string,
    rest: readonly unknown[] = [],
  ): Promise<Record<string, unknown>[] | MilestoneVersionRefusal> {
    try {
      return await withWork(
        withActor,
        token,
        documentId,
        async (tx, { id }) => (await tx.query<Record<string, unknown>>(sql, [id, ...rest])).rows,
      );
    } catch (thrown) {
      return refusal(thrown);
    }
  }
  async function one(
    token: string,
    sql: string,
    params: unknown[],
  ): Promise<Record<string, unknown> | MilestoneVersionRefusal> {
    const rows = await rowsOf(token, sql, params);
    if (!Array.isArray(rows)) return rows;
    return rows.length === 1 ? rows[0]! : { status: "unavailable" };
  }
  const isRefusal = (
    value: Record<string, unknown> | MilestoneVersionRefusal,
  ): value is MilestoneVersionRefusal => "status" in value;

  return {
    async prepare(token, input) {
      const row = await one(token, input.once === true ? SQL.prepareOnce : SQL.prepare, [
        input.documentId,
        input.milestoneId,
        input.versionId,
        input.fileFormat,
        input.rawByteLength,
        input.content,
        input.contentSha256,
      ]);
      if (isRefusal(row)) return row;
      if (row.outcome === "not_allowed" && row.preparedAt === null)
        return { status: "not_allowed" };
      try {
        if (row.outcome !== "prepared") throw new Malformed();
        return {
          status: "prepared",
          preparedAt: instantOf(row.preparedAt),
          ...(row.replayed === true ? { replayed: true as const } : {}),
        };
      } catch (thrown) {
        return refusal(thrown);
      }
    },

    async confirm(token, documentId, milestoneId, versionId, contentSha256) {
      const row = await one(token, SQL.confirm, [
        documentId,
        milestoneId,
        versionId,
        contentSha256,
      ]);
      if (isRefusal(row)) return row;
      if (row.outcome === "confirmed" || row.outcome === "already-confirmed") {
        try {
          return { status: row.outcome, confirmedAt: instantOf(row.confirmedAt) };
        } catch (thrown) {
          return refusal(thrown);
        }
      }
      if (
        typeof row.outcome === "string" &&
        REJECTIONS.includes(row.outcome) &&
        row.confirmedAt === null
      ) {
        return { status: "rejected", code: row.outcome as MilestoneVersionConfirmRejection };
      }
      return { status: "unavailable" };
    },

    async share(token, documentId, milestoneId, versionId) {
      const row = await one(token, SQL.share, [documentId, milestoneId, versionId]);
      if (isRefusal(row)) return row;
      if (row.outcome === "NOT_FOUND" && row.sharedAt === null) return { status: "not_found" };
      if (row.outcome === "shared" || row.outcome === "already-shared") {
        try {
          return { status: row.outcome, sharedAt: instantOf(row.sharedAt) };
        } catch (thrown) {
          return refusal(thrown);
        }
      }
      return { status: "unavailable" };
    },

    async list(token, documentId) {
      const rows = await rowsOfWork(token, SQL.list, documentId);
      if (!Array.isArray(rows)) return rows;
      try {
        if (rows.length > MAX_LISTED) throw new Malformed();
        return { status: "listed", versions: rows.map(listedOf) };
      } catch (thrown) {
        return refusal(thrown);
      }
    },

    async pair(token, documentId, from, to) {
      const rows = await rowsOfWork(token, SQL.pair, documentId, [from, to]);
      if (!Array.isArray(rows)) return rows;
      const contents = new Map<string, string>();
      for (const row of rows) {
        const { versionId, content } = row;
        if (typeof versionId !== "string" || !UUID.test(versionId) || typeof content !== "string")
          return { status: "unavailable" };
        if (versionId !== from && versionId !== to) return { status: "unavailable" };
        contents.set(versionId, content);
      }
      return { status: "read", contents };
    },
  };
}
