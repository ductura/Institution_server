// R-205 (docs/contracts/paragraph-restores-v1.md): the paragraphs put back from
// an earlier revision (20270102060000). app.record_paragraph_restore decides
// whether the caller owns the work and whether the stored texts and the signed
// receipt prove the restore. app.read_replay_paragraph_restores gives no row to
// who may not read, so app.read_replay_source is asked first in the same
// transaction: no access is not_found, never an empty list (C-23).
import { isSha256Hex } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import type { RestoreRecord } from "../revision-restore/index.ts";
import { withWork } from "../work-ref/index.ts";

export type ParagraphRestore = {
  readonly fromRevision: number;
  /** The saved revision that holds the paragraph again, always later. */
  readonly revision: number;
  readonly blockId: string;
};

export type RestoredParagraph = {
  readonly segmentHash: string;
  readonly revision: number;
  readonly blockId: string;
  readonly restoredFromRevision: number;
};

export type ParagraphRestores = {
  record(token: string, documentId: string, restore: ParagraphRestore): Promise<RestoreRecord>;
  read(
    token: string,
    documentRef: string,
  ): Promise<
    | { readonly status: "ok"; readonly restores: readonly RestoredParagraph[] }
    | { readonly status: "unauthenticated" | "not_found" | "unavailable" }
  >;
};

const RECORD =
  "SELECT outcome, revision::text AS revision FROM app.record_paragraph_restore($1, $2::bigint, $3::bigint, $4::uuid)";
const ACCESS = "SELECT outcome FROM app.read_replay_source($1)";
const READ = `SELECT segment_hash AS "segmentHash", revision::text, block_id::text AS "blockId",
    restored_from_revision::text AS "fromRevision"
  FROM app.read_replay_paragraph_restores($1)`;
const REVISION = /^[1-9][0-9]{0,15}$/;

type Row = Record<string, unknown>;

function revisionOf(value: unknown): number {
  const revision = typeof value === "string" && REVISION.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(revision)) throw new Error("Unexpected revision");
  return revision;
}

function recordOf(rows: readonly Row[], asked: number): RestoreRecord {
  const row = rows.length === 1 ? rows[0] : undefined;
  const outcome = row?.outcome;
  if (outcome === "not_found") return { status: "not_found" };
  if (outcome === "no_matching_revision") return { status: "ok", outcome };
  if (
    (outcome !== "recorded" && outcome !== "already_recorded") ||
    revisionOf(row?.revision) !== asked
  ) {
    throw new Error("Unexpected record of a restored paragraph");
  }
  return { status: "ok", outcome, revision: asked };
}

function paragraphOf({ segmentHash, revision: text, blockId, fromRevision }: Row) {
  const revision = revisionOf(text);
  const restoredFromRevision = revisionOf(fromRevision);
  if (!isSha256Hex(segmentHash) || typeof blockId !== "string" || restoredFromRevision >= revision)
    throw new Error("Unexpected restored paragraph");
  return { segmentHash, revision, blockId, restoredFromRevision };
}

const codeOf = (error: unknown): unknown =>
  error && typeof error === "object" ? Reflect.get(error, "code") : undefined;

export function createParagraphRestores(withActor: WithActor): ParagraphRestores {
  return {
    async record(token, documentId, { fromRevision, revision, blockId }) {
      try {
        return await withActor(token, async (tx) => {
          const values = [documentId, fromRevision, revision, blockId];
          return recordOf((await tx.query<Row>(RECORD, values)).rows, revision);
        });
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthenticated" };
        if (code === "ZD422") return { status: "invalid" };
        return { status: "unavailable" };
      }
    },
    async read(token, documentRef) {
      try {
        return await withWork(withActor, token, documentRef, async (tx, { id, shownId }) => {
          const outcome = (await tx.query<Row>(ACCESS, [id])).rows[0]?.outcome;
          // While the names are hidden the record stays closed, as its replay is.
          if (outcome === "not_found" || shownId !== id) return { status: "not_found" as const };
          if (outcome !== "found") return { status: "unavailable" as const };
          const { rows } = await tx.query<Row>(READ, [id]);
          return { status: "ok" as const, restores: rows.map(paragraphOf) };
        });
      } catch (error) {
        return { status: codeOf(error) === "ZD401" ? "unauthenticated" : "unavailable" };
      }
    },
  };
}
