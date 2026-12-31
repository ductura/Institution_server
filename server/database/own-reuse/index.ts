// ED-NOV-05-SRV: the records of a student's own work and of one own work
// submitted earlier, both or neither (app.read_own_reuse_sources,
// 20261231100000). The database decides who may read; a teacher, another
// student and an unknown work are the same not_found (C-23).
import { isInstitutionId, isSha256Hex } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { withWorks } from "../work-ref/index.ts";

export type OwnReuseRecord = {
  readonly institutionId: string;
  readonly evidencePackageId: string;
  /** The real id of the work, which its segments name. */
  readonly documentId: string;
  /** Empty for a work with no recorded change. */
  readonly segmentHashes: readonly string[];
};

export type OwnReuseSources =
  | {
      readonly status: "found";
      readonly current: OwnReuseRecord;
      readonly earlier: OwnReuseRecord;
    }
  /** `not_text`: slides or a spreadsheet, said only to the owner of both works. */
  | { readonly status: "not_found" | "unauthenticated" | "not_text" | "unavailable" };

export type OwnReuseReader = {
  readSources(
    token: string,
    documentId: string,
    earlierDocumentId: string,
  ): Promise<OwnReuseSources>;
};

const SQL = `SELECT outcome, institution_id, evidence_package_id, segment_hashes, earlier_package_id, earlier_segment_hashes
  FROM app.read_own_reuse_sources($1, $2)`;
const PACKAGE_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/;

type Row = Record<string, unknown>;

/** ZD401: no open session (DAN-85). Anything else is rethrown. */
function isUnauthenticated(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ZD401");
}

function recordOf(
  institutionId: unknown,
  evidencePackageId: unknown,
  hashes: unknown,
  documentId: string,
): OwnReuseRecord | null {
  if (
    !isInstitutionId(institutionId) ||
    typeof evidencePackageId !== "string" ||
    !PACKAGE_ID.test(evidencePackageId) ||
    !Array.isArray(hashes) ||
    !hashes.every((hash) => isSha256Hex(hash))
  ) {
    return null;
  }
  return { institutionId, evidencePackageId, documentId, segmentHashes: [...(hashes as string[])] };
}

/** The one row of the function, checked before it leaves this folder. */
function sourcesOf(rows: readonly Row[], documentId: string, earlierId: string): OwnReuseSources {
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) return { status: "unavailable" };
  if (row.outcome === "not_found" || row.outcome === "not_text") return { status: row.outcome };
  if (row.outcome !== "found") return { status: "unavailable" };
  const { institution_id: institutionId } = row;
  const current = recordOf(institutionId, row.evidence_package_id, row.segment_hashes, documentId);
  const earlier = recordOf(
    institutionId,
    row.earlier_package_id,
    row.earlier_segment_hashes,
    earlierId,
  );
  return current === null || earlier === null
    ? { status: "unavailable" }
    : { status: "found", current, earlier };
}

export function createOwnReuseReader(withActor: WithActor): OwnReuseReader {
  return {
    async readSources(token, documentId, earlierDocumentId) {
      try {
        return await withWorks(
          withActor,
          token,
          [documentId, earlierDocumentId],
          async (tx, works) => {
            const [current, earlier] = [works[0]!.id, works[1]!.id];
            const { rows } = await tx.query<Row>(SQL, [current, earlier]);
            return sourcesOf(rows, current, earlier);
          },
        );
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
    },
  };
}
