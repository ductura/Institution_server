// The teacher's links between the changed blocks of two versions of a work and
// the criteria of its rubric (docs/contracts/change-criteria-v1.md, OC-60). The
// functions of the collaboration schema decide on every request who reads and
// who writes; only the session supplies the person and the institution. Every
// refusal of access, an unknown work, a version the teacher does not see and an
// unknown criterion are one not_found (C-23). While the assignment is graded
// anonymously the work is named by its label, in the request and in the answer.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

type Refusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};
export type ChangeCriterionLink = { readonly blockId: string; readonly criterionId: string };
/** One write: the pair of versions, the block and its criterion, or null for none. */
export type ChangeCriterionWrite = {
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly blockId: string;
  readonly criterionId: string | null;
};

export type ChangeCriteria = {
  list(
    token: string,
    documentId: string,
    fromRevision: number,
    toRevision: number,
  ): Promise<
    | {
        readonly status: "ok";
        /** As the caller names the work: its label while the names are hidden. */
        readonly documentId: string;
        readonly rubricVersion: number;
        readonly links: readonly ChangeCriterionLink[];
      }
    | Refusal
  >;
  /** Links one block to a criterion, or removes its link when `criterionId` is null. */
  set(
    token: string,
    documentId: string,
    link: ChangeCriterionWrite,
  ): Promise<{ readonly status: "ok"; readonly rubricVersion: number } | Refusal>;
};

/** The most links for one pair of versions, as the contract and collaboration.save_change_criterion. */
export const CHANGE_CRITERIA_LIMIT = 1000;

const LIST =
  "SELECT rubric_version, block_id, criterion_id FROM collaboration.list_change_criteria($1, $2, $3)";
const SAVE = "SELECT collaboration.save_change_criterion($1, $2, $3, $4, $5) AS rubric_version";

function refusal(error: unknown): Refusal {
  try {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "ZD401") return { status: "unauthenticated" };
      if (error.code === "ZD403") return { status: "not_found" };
      if (error.code === "ZD422") return { status: "invalid" };
    }
  } catch {
    // An unreadable database error also stays private.
  }
  return { status: "unavailable" };
}

function versionOf(row: Record<string, unknown> | undefined): number {
  const version = row?.rubric_version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    throw new Error("Unexpected rubric version");
  }
  return version;
}

/** The rows as links: one row without a block means none, otherwise each block once, in order. */
function linksOf(rows: readonly Record<string, unknown>[], version: number): ChangeCriterionLink[] {
  if (rows.length === 1 && rows[0]!.block_id === null && rows[0]!.criterion_id === null) return [];
  let last = "";
  return rows.map((row) => {
    const { block_id: blockId, criterion_id: criterionId } = row;
    if (
      versionOf(row) !== version ||
      typeof blockId !== "string" ||
      typeof criterionId !== "string" ||
      blockId <= last
    ) {
      throw new Error("Unexpected change criterion");
    }
    last = blockId;
    return { blockId, criterionId };
  });
}

export function createChangeCriteria(withActor: WithActor): ChangeCriteria {
  return {
    async list(token, documentId, fromRevision, toRevision) {
      try {
        return await withWork(withActor, token, documentId, async (tx, work) => {
          const { rows } = await tx.query<Record<string, unknown>>(LIST, [
            work.id,
            fromRevision,
            toRevision,
          ]);
          if (rows.length > CHANGE_CRITERIA_LIMIT) throw new Error("Too many change criteria");
          const rubricVersion = versionOf(rows[0]);
          const links = linksOf(rows, rubricVersion);
          return { status: "ok" as const, documentId: work.shownId, rubricVersion, links };
        });
      } catch (error) {
        return refusal(error);
      }
    },
    async set(token, documentId, { fromRevision, toRevision, blockId, criterionId }) {
      try {
        return await withWork(withActor, token, documentId, async (tx, work) => {
          const { rows } = await tx.query<Record<string, unknown>>(SAVE, [
            work.id,
            fromRevision,
            toRevision,
            blockId,
            criterionId,
          ]);
          // Throw inside the transaction so an unexpected answer rolls back.
          if (rows.length !== 1) throw new Error("Unexpected change criterion result");
          return { status: "ok" as const, rubricVersion: versionOf(rows[0]) };
        });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}
