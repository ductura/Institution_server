// The recorded checks of the sources of a work (docs/contracts/source-checks-v1.md,
// R-8). The database decides on every request who may (C-23): the student of the
// work asks and records, the teacher of the assignment and the mentor also read.
// Each call is one transaction and resolves the reference of the work first. The
// question to the catalogue is asked between two of them, never inside one.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

const OUTCOMES = ["found", "weak", "not_found", "not_indexed", "unavailable"] as const;
const RETRACTIONS = ["retracted", "partial", "concern"] as const;

export type SourceCheckOutcome = (typeof OUTCOMES)[number];
export type SourceRetraction = (typeof RETRACTIONS)[number];
export type SourceCheckRecord = {
  readonly sourceId: string;
  readonly checkedAt: string;
  readonly outcome: SourceCheckOutcome;
  readonly retraction: SourceRetraction | null;
};
type Refused = {
  readonly status: "unauthenticated" | "not_found" | "invalid_input" | "unavailable";
};

export type SourceChecks = {
  /** The stored source as its student entered it, without a year it does not have, and its DOI. */
  readonly subject: (
    token: string,
    documentRef: string,
    sourceId: string,
  ) => Promise<
    | {
        readonly status: "ok";
        readonly record: Record<string, unknown>;
        readonly doi: string | null;
      }
    | Refused
  >;
  readonly record: (
    token: string,
    documentRef: string,
    sourceId: string,
    outcome: SourceCheckOutcome,
    retraction: SourceRetraction | null,
  ) => Promise<{ readonly status: "ok"; readonly check: SourceCheckRecord } | Refused>;
  readonly list: (
    token: string,
    documentRef: string,
  ) => Promise<
    | {
        readonly status: "ok";
        readonly documentId: string;
        readonly checks: readonly SourceCheckRecord[];
      }
    | Refused
  >;
};

const SUBJECT = "SELECT record, doi FROM app.source_check_subject($1, $2::uuid)";
const RECORD = "SELECT app.record_source_check($1, $2::uuid, $3, $4) AS checked_at";
const LIST = "SELECT source_id, checked_at, outcome, retraction FROM app.work_source_checks($1)";

type Row = Record<string, unknown>;

function refusal(error: unknown): Refused {
  const code = error && typeof error === "object" ? Reflect.get(error, "code") : undefined;
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid_input" };
  return { status: "unavailable" };
}

function instant(value: unknown): string {
  if (!(value instanceof Date)) throw new Error("Unexpected time of a source check");
  return value.toISOString();
}

function toCheck(row: Row): SourceCheckRecord {
  const outcome = OUTCOMES.find((value) => value === row.outcome);
  const retraction =
    row.retraction === null ? null : RETRACTIONS.find((value) => value === row.retraction);
  if (typeof row.source_id !== "string" || outcome === undefined || retraction === undefined) {
    throw new Error("Unexpected source check");
  }
  return { sourceId: row.source_id, checkedAt: instant(row.checked_at), outcome, retraction };
}

export function createSourceChecks(withActor: WithActor): SourceChecks {
  return {
    async subject(token, documentRef, sourceId) {
      try {
        return await withWork(withActor, token, documentRef, async (tx, { id }) => {
          const { rows } = await tx.query<Row>(SUBJECT, [id, sourceId]);
          const record = rows[0]?.record;
          const doi = rows[0]?.doi;
          if (
            rows.length !== 1 ||
            record === null ||
            typeof record !== "object" ||
            Array.isArray(record) ||
            (doi !== null && typeof doi !== "string")
          ) {
            throw new Error("Unexpected source to check");
          }
          return { status: "ok" as const, record: record as Record<string, unknown>, doi };
        });
      } catch (error) {
        return refusal(error);
      }
    },
    async record(token, documentRef, sourceId, outcome, retraction) {
      try {
        return await withWork(withActor, token, documentRef, async (tx, { id }) => {
          const { rows } = await tx.query<Row>(RECORD, [id, sourceId, outcome, retraction]);
          const checkedAt = instant(rows[0]?.checked_at);
          return { status: "ok" as const, check: { sourceId, checkedAt, outcome, retraction } };
        });
      } catch (error) {
        return refusal(error);
      }
    },
    async list(token, documentRef) {
      try {
        return await withWork(withActor, token, documentRef, async (tx, { id, shownId }) => {
          const { rows } = await tx.query<Row>(LIST, [id]);
          return { status: "ok" as const, documentId: shownId, checks: rows.map(toCheck) };
        });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}
