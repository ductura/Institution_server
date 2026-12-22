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
  /**
   * ARH-S9b: the version ids are read from a request key, so rows already there with the same
   * content are this same request again. `nextVersionId` is the id the key would give one version
   * more: when it is kept, the first request held a longer list. Absent, an existing row is refused.
   * `requestKey` and `requestDigest` are remembered with the versions, so replay finds them.
   */
  readonly once?: {
    readonly nextVersionId: string;
    readonly requestKey: string;
    /** SHA-256 in hex of what was asked of the provider; the ids themselves never come here. */
    readonly requestDigest: string;
  };
};

/** ARH-S9b: a request with a key, asked for its stored answer before the provider is. */
export type ReplayCloudMilestoneVersionsInput = {
  readonly documentId: string;
  readonly milestoneId: string;
  readonly requestKey: string;
  readonly requestDigest: string;
  readonly versionIds: readonly string[];
};
export type KeptCloudMilestoneVersion = CloudMilestoneVersionInput & {
  readonly provider: MilestoneCloudProvider;
  readonly preparedAt: string;
};
/** The versions kept under the key in the order asked, or none: there is no stored answer. */
export type CloudMilestoneVersionsReplay =
  | { readonly status: "replayed"; readonly versions: readonly KeptCloudMilestoneVersion[] }
  | { readonly status: "none" };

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
  /** What prepareAll kept under this request key; other content under the key is invalid. */
  replay(
    token: string,
    input: ReplayCloudMilestoneVersionsInput,
  ): Promise<CloudMilestoneVersionsReplay | MilestoneCloudSourceRefusal>;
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
  prepareOnce:
    'SELECT outcome, prepared_at AS "preparedAt", replayed FROM collaboration.prepare_cloud_milestone_version_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
  keepKey: "SELECT collaboration.keep_cloud_milestone_import_key($1, $2, $3, $4)",
  replay:
    'SELECT version_id AS "versionId", file_format AS "fileFormat", raw_byte_length AS "rawByteLength", content, content_sha256 AS "contentSha256", provider, provider_saved_at AS "providerSavedAt", prepared_at AS "preparedAt" FROM collaboration.read_cloud_milestone_import($1, $2, $3, $4, $5)',
  read: 'SELECT provider, provider_saved_at AS "providerSavedAt" FROM collaboration.read_milestone_version_cloud_source($1, $2)',
} as const;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}
/** Thrown inside the transaction to roll back the versions already prepared. */
class NotAllowed extends Error {}
/** Thrown inside the transaction when only a part of the list was kept under the request key. */
class OtherContent extends Error {}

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
  // ZD409 is only the id of an earlier request with other content; the routes declare no 409.
  if (code === "ZD422" || code === "ZD409") return { status: "invalid" };
  return { status: "unavailable" };
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
}

function keptVersion(row: Record<string, unknown>, versionId: string): KeptCloudMilestoneVersion {
  const { fileFormat, rawByteLength, content, contentSha256, provider } = row;
  if (
    row.versionId !== versionId ||
    (fileFormat !== "docx" && fileFormat !== "odt") ||
    typeof rawByteLength !== "number" ||
    typeof content !== "string" ||
    typeof contentSha256 !== "string" ||
    (provider !== "google" && provider !== "microsoft")
  ) {
    throw new Malformed();
  }
  return {
    versionId,
    fileFormat,
    rawByteLength,
    content,
    contentSha256,
    provider,
    providerSavedAt: instantOf(row.providerSavedAt),
    preparedAt: instantOf(row.preparedAt),
  };
}

export function createMilestoneCloudSources(withActor: WithActor): MilestoneCloudSources {
  return {
    async replay(token, input) {
      const { documentId, milestoneId, requestKey, requestDigest, versionIds } = input;
      try {
        const rows = await withActor(
          token,
          async (tx: ActorTransaction) =>
            (
              await tx.query<Record<string, unknown>>(SQL.replay, [
                documentId,
                milestoneId,
                requestKey,
                requestDigest,
                versionIds,
              ])
            ).rows,
        );
        if (rows.length === 0) return { status: "none" };
        if (rows.length !== versionIds.length) throw new Malformed();
        return {
          status: "replayed",
          versions: rows.map((row, index) => keptVersion(row, versionIds[index]!)),
        };
      } catch (thrown) {
        return refusal(thrown);
      }
    },

    async prepareAll(token, input) {
      if (input.versions.length === 0) return { status: "invalid" };
      try {
        return await withActor(token, async (tx: ActorTransaction) => {
          const { once } = input;
          const preparedAt: string[] = [];
          const replayed = new Set<unknown>();
          if (once !== undefined) {
            await tx.query(SQL.keepKey, [
              input.documentId,
              input.milestoneId,
              once.requestKey,
              once.requestDigest,
            ]);
          }
          for (const [index, version] of input.versions.entries()) {
            const last = index === input.versions.length - 1;
            const values = [
              input.documentId,
              input.milestoneId,
              version.versionId,
              version.fileFormat,
              version.rawByteLength,
              version.content,
              version.contentSha256,
              input.provider,
              version.providerSavedAt,
            ];
            const { rows } = await tx.query<Record<string, unknown>>(
              once === undefined ? SQL.prepare : SQL.prepareOnce,
              once === undefined ? values : [...values, last ? once.nextVersionId : null],
            );
            if (rows.length !== 1) throw new Malformed();
            const { outcome } = rows[0]!;
            if (outcome === "not_allowed") throw new NotAllowed();
            if (outcome !== "prepared") throw new Malformed();
            preparedAt.push(instantOf(rows[0]!.preparedAt));
            if (once !== undefined) replayed.add(rows[0]!.replayed);
          }
          if (replayed.size > 1) throw new OtherContent();
          return { status: "prepared" as const, preparedAt };
        });
      } catch (thrown) {
        if (thrown instanceof NotAllowed) return { status: "not_allowed" };
        if (thrown instanceof OtherContent) return { status: "invalid" };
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
