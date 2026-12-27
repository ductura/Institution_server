// PODUDARNOST-IZUZIMANJE-SRV (D-260): the database port of a teacher's exclusions of sources of the
// similarity check (20261229120000). As server/database/report-exclusions, whose record and refusals it
// shares: each write and its read of the result run in one withActor transaction, every refusal is one
// not_found (C-23), and the owner and the readers read the same record.
import type { ActorTransaction, WithActor } from "../index.ts";
import {
  exclusionFailureOf,
  exclusionRecordOf,
  Malformed,
  type ReportExclusionReason,
  type ReportExclusionRecord,
} from "../report-exclusions/index.ts";
import { withWork } from "../work-ref/index.ts";

export type SimilarityExclusionSource = {
  readonly id: string;
  readonly title: string;
  readonly url: string | null;
};
export type SimilarityExclusionRecord = Omit<ReportExclusionRecord, "target"> & {
  readonly source: SimilarityExclusionSource;
};
export type SimilarityExclusionInput = {
  readonly source: SimilarityExclusionSource;
  readonly reason: ReportExclusionReason;
  readonly text: string;
};
type Failure = ReturnType<typeof exclusionFailureOf>;
export type SimilarityExclusionListOutcome =
  { readonly status: "ok"; readonly exclusions: readonly SimilarityExclusionRecord[] } | Failure;
export type SimilarityExclusionWriteOutcome =
  { readonly status: "ok"; readonly exclusion: SimilarityExclusionRecord } | Failure;

export type SimilarityExclusions = {
  list(token: string, documentId: string): Promise<SimilarityExclusionListOutcome>;
  exclude(
    token: string,
    documentId: string,
    input: SimilarityExclusionInput,
  ): Promise<SimilarityExclusionWriteOutcome>;
  restore(
    token: string,
    documentId: string,
    exclusionId: string,
    text: string,
  ): Promise<SimilarityExclusionWriteOutcome>;
};

const LIST_SQL =
  'SELECT id, source_id AS "sourceId", source_title AS "sourceTitle", source_url AS "sourceUrl", reason, reason_text AS "reasonText", excluded_by_name AS "excludedByName", excluded_by_role AS "excludedByRole", excluded_at AS "excludedAt", restore_text AS "restoreText", restored_by_name AS "restoredByName", restored_by_role AS "restoredByRole", restored_at AS "restoredAt" FROM app.similarity_exclusions($1)';

function sourceOf(row: Record<string, unknown>): SimilarityExclusionSource {
  const { sourceId: id, sourceTitle: title, sourceUrl: url } = row;
  if (typeof id !== "string" || typeof title !== "string") throw new Malformed();
  if (url !== null && typeof url !== "string") throw new Malformed();
  return { id, title, url };
}

async function readAll(tx: ActorTransaction, id: string): Promise<SimilarityExclusionRecord[]> {
  return (await tx.query<Record<string, unknown>>(LIST_SQL, [id])).rows.map((row) =>
    exclusionRecordOf(row, { source: sourceOf(row) }),
  );
}

export function createSimilarityExclusions(withActor: WithActor): SimilarityExclusions {
  /** One write that returns the id of its exclusion, and the exclusion as it then stands. */
  const write = async (
    token: string,
    documentId: string,
    sql: string,
    values: readonly unknown[],
  ): Promise<SimilarityExclusionWriteOutcome> => {
    try {
      return await withWork(
        withActor,
        token,
        documentId,
        async (tx, { id }): Promise<SimilarityExclusionWriteOutcome> => {
          const { rows } = await tx.query<{ id: unknown }>(sql, [id, ...values]);
          const exclusion = (await readAll(tx, id)).find((one) => one.exclusionId === rows[0]?.id);
          if (exclusion === undefined) throw new Malformed();
          return { status: "ok", exclusion };
        },
      );
    } catch (thrown) {
      return exclusionFailureOf(thrown);
    }
  };
  return {
    async list(token, documentId) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<SimilarityExclusionListOutcome> => ({
            status: "ok",
            exclusions: await readAll(tx, id),
          }),
        );
      } catch (thrown) {
        return exclusionFailureOf(thrown);
      }
    },
    exclude: (token, documentId, { source, reason, text }) =>
      write(
        token,
        documentId,
        "SELECT app.exclude_similarity_source($1, $2, $3, $4, $5, $6) AS id",
        [source.id, source.title, source.url, reason, text],
      ),
    restore: (token, documentId, exclusionId, text) =>
      write(
        token,
        documentId,
        "SELECT $2::text AS id FROM app.restore_similarity_source($1, $2::uuid, $3)",
        [exclusionId, text],
      ),
  };
}
