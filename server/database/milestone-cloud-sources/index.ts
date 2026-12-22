// PROC-DRIVE-SRV (contract docs/contracts/milestone-cloud-import-v1.md, migration
// 20261222170000_milestone_version_cloud_source.sql): the database port of the versions of a
// work imported from a cloud drive against a milestone, each with its provider and the
// provider's time beside it. Who may is the database's (C-23): the student owner prepares, the
// owner and a teacher of the assignment read the source (the teacher only what was sent for
// review). Every refusal of access, an unknown work and a milestone of another assignment are
// one not_found (ZD403). The answer is a closed status, never a database message; no file id,
// file name, account or token ever reaches the database.
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type MilestoneCloudProvider = "google" | "microsoft";
export type MilestoneCloudFormat = "docx" | "odt";

export type MilestoneCloudSourceRefusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};

/** One version as read from the provider, ready to be kept. */
export type CloudMilestoneVersionInput = {
  readonly versionId: string;
  readonly fileFormat: MilestoneCloudFormat;
  readonly rawByteLength: number;
  readonly content: string;
  readonly contentSha256: string;
  /** The provider's time of the version, a whole UTC minute (ISO 8601). */
  readonly providerSavedAt: string;
};

export type PrepareCloudMilestoneVersionsInput = {
  readonly documentId: string;
  readonly milestoneId: string;
  readonly provider: MilestoneCloudProvider;
  readonly versions: readonly CloudMilestoneVersionInput[];
};

/**
 * Every version kept, each with its own prepare time in the order asked; or none for a
 * submitted work. Each prepare is its own statement, so the times differ (statement_timestamp),
 * and each version expires from its own time, as confirm_milestone_version enforces.
 */
export type CloudMilestoneVersionsPrepared =
  | { readonly status: "prepared"; readonly preparedAt: readonly string[] }
  | { readonly status: "not_allowed" };

export type MilestoneCloudSource = {
  readonly provider: MilestoneCloudProvider;
  readonly providerSavedAt: string;
};
/** The source of the version, or none: not visible or not imported from a cloud drive. */
export type MilestoneCloudSourceRead = {
  readonly status: "read";
  readonly source: MilestoneCloudSource | null;
};

export type MilestoneCloudSources = {
  /** All the versions in one transaction: every one is kept, or none is. */
  prepareAll(
    token: string,
    input: PrepareCloudMilestoneVersionsInput,
  ): Promise<CloudMilestoneVersionsPrepared | MilestoneCloudSourceRefusal>;
  read(
    token: string,
    documentId: string,
    versionId: string,
  ): Promise<MilestoneCloudSourceRead | MilestoneCloudSourceRefusal>;
};

const SQL = {
  prepare:
    'SELECT outcome, prepared_at AS "preparedAt" FROM collaboration.prepare_cloud_milestone_version($1, $2, $3, $4, $5, $6, $7, $8, $9)',
  read: 'SELECT provider, provider_saved_at AS "providerSavedAt" FROM collaboration.read_milestone_version_cloud_source($1, $2)',
} as const;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}
/** Thrown inside the transaction to roll back the versions already prepared. */
class NotAllowed extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): MilestoneCloudSourceRefusal {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
}

export function createMilestoneCloudSources(withActor: WithActor): MilestoneCloudSources {
  return {
    async prepareAll(token, input) {
      if (input.versions.length === 0) return { status: "invalid" };
      try {
        return await withActor(token, async (tx: ActorTransaction) => {
          const preparedAt: string[] = [];
          for (const version of input.versions) {
            const { rows } = await tx.query<Record<string, unknown>>(SQL.prepare, [
              input.documentId,
              input.milestoneId,
              version.versionId,
              version.fileFormat,
              version.rawByteLength,
              version.content,
              version.contentSha256,
              input.provider,
              version.providerSavedAt,
            ]);
            if (rows.length !== 1) throw new Malformed();
            const { outcome } = rows[0]!;
            if (outcome === "not_allowed") throw new NotAllowed();
            if (outcome !== "prepared") throw new Malformed();
            preparedAt.push(instantOf(rows[0]!.preparedAt));
          }
          return { status: "prepared" as const, preparedAt };
        });
      } catch (thrown) {
        if (thrown instanceof NotAllowed) return { status: "not_allowed" };
        return refusal(thrown);
      }
    },

    async read(token, documentId, versionId) {
      try {
        const rows = await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }) =>
            (await tx.query<Record<string, unknown>>(SQL.read, [id, versionId])).rows,
        );
        if (rows.length === 0) return { status: "read", source: null };
        if (rows.length !== 1) throw new Malformed();
        const { provider } = rows[0]!;
        if (provider !== "google" && provider !== "microsoft") throw new Malformed();
        return {
          status: "read",
          source: { provider, providerSavedAt: instantOf(rows[0]!.providerSavedAt) },
        };
      } catch (thrown) {
        return refusal(thrown);
      }
    },
  };
}
