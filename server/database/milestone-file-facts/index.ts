// PROC-META-SRV cinjenice-metapodataka-uvoza (contract docs/contracts/import-file-facts-v1.md,
// migration 20261221870000_milestone_version_file_facts.sql): the database port of the facts a
// version of a work written outside Ductura states about itself. One call is one withActor
// transaction over one RPC of schema collaboration. Who may is the database's (C-23): the
// student owner records, the owner and a teacher of the assignment read (the teacher only what
// was sent for review). The institution's switch is the database's too, off by default. Every
// refusal of access and an unknown work are one not_found (ZD403). The answer is a closed
// status, never a database message; no person, e-mail, file name or rsid value reaches it.
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

/**
 * The facts as the database keeps them, by the names of the contract (MilestoneFileFactsRow in
 * server/contracts/import/file-facts.ts, which this area may not import). The database checks
 * every value when it keeps it; the route checks the answer against the contract before it
 * leaves.
 */
export type MilestoneFileFactsRow = {
  readonly createdAt: string | null;
  readonly modifiedAt: string | null;
  readonly editingMinutes: number | null;
  readonly revisionCount: number | null;
  readonly application: string | null;
  readonly applicationVersion: string | null;
  readonly trackedChangeCount: number | null;
  readonly rsidCount: number | null;
};
const TEXT_KEYS = ["createdAt", "modifiedAt", "application", "applicationVersion"] as const;
const COUNT_KEYS = ["editingMinutes", "revisionCount", "trackedChangeCount", "rsidCount"] as const;

export type MilestoneFileFactsRefusal = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};
export type MilestoneFileFactsEnabled = { readonly status: "enabled"; readonly enabled: boolean };
export type MilestoneFileFactsRecorded = { readonly status: "recorded" | "off" };
/** The facts of the version, or none: not visible, no facts kept or the switch off. */
export type MilestoneFileFactsRead = {
  readonly status: "read";
  readonly facts: MilestoneFileFactsRow | null;
};

export type MilestoneFileFacts = {
  enabled(
    token: string,
    documentId: string,
  ): Promise<MilestoneFileFactsEnabled | MilestoneFileFactsRefusal>;
  record(
    token: string,
    documentId: string,
    versionId: string,
    facts: MilestoneFileFactsRow,
  ): Promise<MilestoneFileFactsRecorded | MilestoneFileFactsRefusal>;
  read(
    token: string,
    documentId: string,
    versionId: string,
  ): Promise<MilestoneFileFactsRead | MilestoneFileFactsRefusal>;
};

const SQL = {
  enabled: "SELECT collaboration.milestone_file_facts_enabled($1) AS enabled",
  record:
    "SELECT collaboration.record_milestone_version_file_facts($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) AS outcome",
  read: `SELECT created_stated AS "createdAt", modified_stated AS "modifiedAt",
       editing_minutes AS "editingMinutes", revision_count AS "revisionCount", application,
       application_version AS "applicationVersion", tracked_change_count AS "trackedChangeCount",
       rsid_count AS "rsidCount"
  FROM collaboration.read_milestone_version_file_facts($1, $2)`,
} as const;

/** Thrown inside the port for a row of an unexpected shape. */
class Malformed extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): MilestoneFileFactsRefusal {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

/** The row as the closed record of the eight facts, or Malformed. */
function factsOf(row: Record<string, unknown>): MilestoneFileFactsRow {
  if (Object.keys(row).length !== TEXT_KEYS.length + COUNT_KEYS.length) throw new Malformed();
  const facts: Record<string, string | number | null> = {};
  for (const key of TEXT_KEYS) {
    const value = row[key];
    if (value !== null && typeof value !== "string") throw new Malformed();
    facts[key] = value;
  }
  for (const key of COUNT_KEYS) {
    const value = row[key];
    if (value !== null && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0))
      throw new Malformed();
    facts[key] = value;
  }
  return facts as MilestoneFileFactsRow;
}

export function createMilestoneFileFacts(withActor: WithActor): MilestoneFileFacts {
  async function rowsOf(
    token: string,
    sql: string,
    params: unknown[],
  ): Promise<Record<string, unknown>[] | MilestoneFileFactsRefusal> {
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
  ): Promise<Record<string, unknown>[] | MilestoneFileFactsRefusal> {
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

  return {
    async enabled(token, documentId) {
      const rows = await rowsOf(token, SQL.enabled, [documentId]);
      if (!Array.isArray(rows)) return rows;
      const enabled = rows.length === 1 ? rows[0]!.enabled : undefined;
      if (typeof enabled !== "boolean") return { status: "unavailable" };
      return { status: "enabled", enabled };
    },

    async record(token, documentId, versionId, facts) {
      const rows = await rowsOf(token, SQL.record, [
        documentId,
        versionId,
        facts.createdAt,
        facts.modifiedAt,
        facts.editingMinutes,
        facts.revisionCount,
        facts.application,
        facts.applicationVersion,
        facts.trackedChangeCount,
        facts.rsidCount,
      ]);
      if (!Array.isArray(rows)) return rows;
      const outcome = rows.length === 1 ? rows[0]!.outcome : undefined;
      if (outcome !== "recorded" && outcome !== "off") return { status: "unavailable" };
      return { status: outcome };
    },

    async read(token, documentId, versionId) {
      const rows = await rowsOfWork(token, SQL.read, documentId, [versionId]);
      if (!Array.isArray(rows)) return rows;
      if (rows.length === 0) return { status: "read", facts: null };
      try {
        if (rows.length !== 1) throw new Malformed();
        return { status: "read", facts: factsOf(rows[0]!) };
      } catch (thrown) {
        return refusal(thrown);
      }
    },
  };
}
