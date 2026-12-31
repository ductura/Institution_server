// SRV-1111 (Ductus#2052; P-1, rule 12): the database port of the thresholds of a
// faculty per kind of origin and of the comparison of a work with them
// (20261213100400: app.origin_thresholds_read, app.origin_thresholds_put,
// app.work_origin_threshold_status). One withActor transaction over one RPC,
// which decides who may: the administrator of the institution reads and writes
// the thresholds (ZD403 otherwise), the owner of a work and its readers read
// the comparison (ZD403 for everyone else, also for an unknown work). ZD401 is
// unauthenticated, ZD422 invalid, anything else unavailable. A row of an
// unexpected shape is unavailable too. There are no default thresholds. The
// comparison holds the three words and, since NF-NAS-6-SRV (20261221760000),
// the share measured and the threshold each word follows from.
//
// NF-ORIG-SEDMA-VRSTA (Ductus#2071, 20261223380000): the second version knows
// the seventh kind unknown_input (app.origin_thresholds_read_v2,
// app.work_origin_threshold_status_v2). The first version reads and compares
// the six kinds only. D-343, D-345 (20261227650000): unknown_input and typed
// hold no threshold any more; put of either is ZD422 (invalid) after the check
// of the role, so it is handed to the database and not refused here, clear still
// removes one from before, and no reader answers it.
//
// R-155 (20261229270000): the comparison of a submitted work follows the
// thresholds that held at the student's click on submission, and says so.
// app.work_origin_comparison answers at least one row, each with the same rules;
// a row without a kind says that nothing is compared.
//
// R-122 (20261231200000): a course may narrow which kinds its works are compared
// for (app.course_origin_kinds_read, _put); only a teacher of it reads and writes
// the list. null is "not narrowed", an empty list is "none". The comparison comes
// from the database already narrowed.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export const THRESHOLD_ORIGINS = [
  "typed",
  "assistant_inserted",
  "assistant_match",
  "imported_file",
  "pasted_known",
  "pasted_unknown",
] as const;
export type ThresholdOrigin = (typeof THRESHOLD_ORIGINS)[number];
/** The kinds of the second version: the six, then unknown_input. */
export const THRESHOLD_ORIGINS_WITH_UNKNOWN = [...THRESHOLD_ORIGINS, "unknown_input"] as const;
export type ThresholdOriginWithUnknown = (typeof THRESHOLD_ORIGINS_WITH_UNKNOWN)[number];
/** The kinds a course may name (R-122): those a faculty can hold a threshold for. */
export const COURSE_THRESHOLD_KINDS = [
  "assistant_inserted",
  "assistant_match",
  "imported_file",
  "pasted_known",
  "pasted_unknown",
] as const satisfies readonly ThresholdOrigin[];
export type CourseThresholdKind = (typeof COURSE_THRESHOLD_KINDS)[number];
export type ThresholdStrictness = "hard" | "soft";
export type ThresholdState = "in_line" | "for_review" | "exceeded";

export type Threshold<Origin extends string = ThresholdOrigin> = {
  readonly origin: Origin;
  readonly thresholdPercent: number;
  readonly strictness: ThresholdStrictness;
};
/**
 * The state of one kind, with the share measured (X, the one the state is
 * decided from) and the threshold of the faculty (Y): NF-NAS-6-SRV.
 */
export type ThresholdComparison<Origin extends string = ThresholdOrigin> = {
  readonly origin: Origin;
  readonly state: ThresholdState;
  readonly measuredPercent: number;
  readonly thresholdPercent: number;
};

/**
 * The rules a comparison follows (R-155): those in force now for a work that is
 * not submitted, those of its submission for one that is, or none when the rules
 * of that submission are not known. Then nothing is compared.
 */
export type ComparisonRules =
  | { readonly basis: "current" }
  | {
      readonly basis: "submission";
      /** Whether the rules in force now are others. */
      readonly changedSince: boolean;
    }
  | { readonly basis: "unknown" };

type Failure = {
  readonly status: "unauthenticated" | "forbidden" | "invalid" | "unavailable";
};
export type ThresholdsReadOutcome<Origin extends string = ThresholdOrigin> =
  { readonly status: "ok"; readonly thresholds: readonly Threshold<Origin>[] } | Failure;
export type ThresholdWriteOutcome = { readonly status: "ok"; readonly changed: boolean } | Failure;
export type ThresholdComparisonOutcome<Origin extends string = ThresholdOrigin> =
  | {
      readonly status: "ok";
      readonly comparison: readonly ThresholdComparison<Origin>[];
      readonly rules: ComparisonRules;
    }
  | Failure;

/** The kinds a course compares, in the order of the list; null while it has not narrowed them. */
export type CourseKindsOutcome =
  { readonly status: "ok"; readonly kinds: readonly CourseThresholdKind[] | null } | Failure;

export type FacultyThresholds = {
  /** An administrator reads the thresholds written so far, in the order of the kinds. */
  read(token: string): Promise<ThresholdsReadOutcome>;
  /** The thresholds of the seven kinds, unknown_input included (second version). */
  readSecond(token: string): Promise<ThresholdsReadOutcome<ThresholdOriginWithUnknown>>;
  /** An administrator sets the threshold of one kind; changed is false when it held exactly this. */
  put(
    token: string,
    threshold: Threshold<ThresholdOriginWithUnknown>,
  ): Promise<ThresholdWriteOutcome>;
  /** An administrator removes the threshold of one kind; changed is false when there was none. */
  clear(token: string, origin: ThresholdOriginWithUnknown): Promise<ThresholdWriteOutcome>;
  /** The owner of the work or a reader of it: the state per kind that has a threshold. */
  compare(token: string, documentId: string): Promise<ThresholdComparisonOutcome>;
  /** The comparison of the seven kinds with the shares of the second composition. */
  compareSecond(
    token: string,
    documentId: string,
  ): Promise<ThresholdComparisonOutcome<ThresholdOriginWithUnknown>>;
  /** A teacher of the course reads which kinds it compares (R-122). */
  readCourseKinds(token: string, courseId: string): Promise<CourseKindsOutcome>;
  /** A teacher of the course sets them; null compares every kind that has a threshold. */
  putCourseKinds(
    token: string,
    courseId: string,
    kinds: readonly CourseThresholdKind[] | null,
  ): Promise<CourseKindsOutcome>;
};

class Malformed extends Error {}

const STATES: readonly string[] = ["in_line", "for_review", "exceeded"];

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function failureOf(thrown: unknown): Failure {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "forbidden" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

/** The rows come in the order of the list, each kind at most once. */
function inOrder<Origin extends string>(
  origins: readonly Origin[],
  order: readonly Origin[],
): void {
  let last = -1;
  for (const origin of origins) {
    const at = order.indexOf(origin);
    if (at <= last) throw new Malformed();
    last = at;
  }
}

function originOf<Origin extends string>(value: unknown, order: readonly Origin[]): Origin {
  const found = order.find((origin) => origin === value);
  if (found === undefined) throw new Malformed();
  return found;
}

function toThresholds<Origin extends string>(
  rows: readonly Record<string, unknown>[],
  order: readonly Origin[],
): Threshold<Origin>[] {
  const thresholds = rows.map((row): Threshold<Origin> => {
    const percent =
      typeof row.thresholdPercent === "string"
        ? Number(row.thresholdPercent)
        : row.thresholdPercent;
    if (
      typeof percent !== "number" ||
      !Number.isFinite(percent) ||
      percent < 0 ||
      percent > 100 ||
      (row.strictness !== "hard" && row.strictness !== "soft")
    ) {
      throw new Malformed();
    }
    return {
      origin: originOf(row.kind, order),
      thresholdPercent: percent,
      strictness: row.strictness,
    };
  });
  inOrder(
    thresholds.map((threshold) => threshold.origin),
    order,
  );
  return thresholds;
}

/** A share from a numeric column (pg sends it as a string), 0 to 100; null otherwise. */
function percentOf(value: unknown): number | null {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number >= 0 && number <= 100
    ? number
    : null;
}

function toComparison<Origin extends string>(
  rows: readonly Record<string, unknown>[],
  order: readonly Origin[],
): ThresholdComparison<Origin>[] {
  const comparison = rows.map((row): ThresholdComparison<Origin> => {
    const state = STATES.find((candidate) => candidate === row.status);
    const measured = percentOf(row.measured_percent);
    const threshold = percentOf(row.threshold_percent);
    // The word must follow from the two numbers, or the answer contradicts itself.
    if (state === undefined || measured === null || threshold === null) throw new Malformed();
    if ((state === "in_line") !== measured <= threshold) throw new Malformed();
    return {
      origin: originOf(row.kind, order),
      state: state as ThresholdState,
      measuredPercent: measured,
      thresholdPercent: threshold,
    };
  });
  inOrder(
    comparison.map((entry) => entry.origin),
    order,
  );
  return comparison;
}

function rulesOf(row: Record<string, unknown>): ComparisonRules {
  if (row.basis === "current" || row.basis === "unknown") return { basis: row.basis };
  if (row.basis !== "submission" || typeof row.differs !== "boolean") throw new Malformed();
  return { basis: "submission", changedSince: row.differs };
}

/** The rules and the comparison of one answer; every row names the same rules. */
function toAnswer<Origin extends string>(
  rows: readonly Record<string, unknown>[],
  order: readonly Origin[],
) {
  const [first] = rows;
  if (first === undefined) throw new Malformed();
  const rules = rulesOf(first);
  const same = JSON.stringify(rules);
  if (rows.some((row) => JSON.stringify(rulesOf(row)) !== same)) throw new Malformed();
  const compared = rows.length === 1 && first.kind === null ? [] : rows;
  if (rules.basis === "unknown" && compared.length > 0) throw new Malformed();
  return { rules, comparison: toComparison(compared, order) };
}

/** Exactly one row, whose kinds are null or different kinds in the order of the list. */
function toCourseKinds(rows: readonly Record<string, unknown>[]): CourseThresholdKind[] | null {
  const kinds = rows[0]?.kinds;
  if (rows.length !== 1 || (kinds !== null && !Array.isArray(kinds))) throw new Malformed();
  if (kinds === null) return null;
  const named = kinds.map((kind: unknown) => originOf(kind, COURSE_THRESHOLD_KINDS));
  inOrder(named, COURSE_THRESHOLD_KINDS);
  return named;
}

export function createFacultyThresholds(withActor: WithActor): FacultyThresholds {
  async function write(
    token: string,
    text: string,
    values: readonly unknown[],
  ): Promise<ThresholdWriteOutcome> {
    try {
      return await withActor(token, async (tx): Promise<ThresholdWriteOutcome> => {
        const rows = (await tx.query<Record<string, unknown>>(text, values)).rows;
        const changed = rows[0]?.changed;
        if (rows.length !== 1 || typeof changed !== "boolean") throw new Malformed();
        return { status: "ok", changed };
      });
    } catch (thrown) {
      return failureOf(thrown);
    }
  }
  async function readWith<Origin extends string>(
    token: string,
    reader: string,
    order: readonly Origin[],
  ): Promise<ThresholdsReadOutcome<Origin>> {
    try {
      return await withActor(token, async (tx): Promise<ThresholdsReadOutcome<Origin>> => {
        const rows = (
          await tx.query<Record<string, unknown>>(
            `SELECT kind, threshold_percent AS "thresholdPercent", strictness FROM ${reader}()`,
          )
        ).rows;
        return { status: "ok", thresholds: toThresholds(rows, order) };
      });
    } catch (thrown) {
      return failureOf(thrown);
    }
  }
  async function compareWith<Origin extends string>(
    token: string,
    documentId: string,
    order: readonly Origin[],
  ): Promise<ThresholdComparisonOutcome<Origin>> {
    try {
      return await withWork(
        withActor,
        token,
        documentId,
        async (tx, { id }): Promise<ThresholdComparisonOutcome<Origin>> => {
          const rows = (
            await tx.query<Record<string, unknown>>(
              `SELECT basis, differs, kind, status, measured_percent, threshold_percent
                 FROM app.work_origin_comparison($1)`,
              [id],
            )
          ).rows;
          return { status: "ok", ...toAnswer(rows, order) };
        },
      );
    } catch (thrown) {
      return failureOf(thrown);
    }
  }
  async function courseKinds(
    token: string,
    text: string,
    values: readonly unknown[],
  ): Promise<CourseKindsOutcome> {
    try {
      return await withActor(token, async (tx): Promise<CourseKindsOutcome> => {
        const rows = (await tx.query<Record<string, unknown>>(text, values)).rows;
        return { status: "ok", kinds: toCourseKinds(rows) };
      });
    } catch (thrown) {
      return failureOf(thrown);
    }
  }
  return {
    async read(token) {
      return readWith(token, "app.origin_thresholds_read", THRESHOLD_ORIGINS);
    },
    async readSecond(token) {
      return readWith(token, "app.origin_thresholds_read_v2", THRESHOLD_ORIGINS_WITH_UNKNOWN);
    },
    async put(token, threshold) {
      return write(token, "SELECT app.origin_threshold_put($1, $2::numeric, $3) AS changed", [
        threshold.origin,
        threshold.thresholdPercent,
        threshold.strictness,
      ]);
    },
    async clear(token, origin) {
      return write(token, "SELECT app.origin_threshold_clear($1) AS changed", [origin]);
    },
    async compare(token, documentId) {
      return compareWith(token, documentId, THRESHOLD_ORIGINS);
    },
    async compareSecond(token, documentId) {
      return compareWith(token, documentId, THRESHOLD_ORIGINS_WITH_UNKNOWN);
    },
    async readCourseKinds(token, courseId) {
      return courseKinds(token, "SELECT kinds FROM app.course_origin_kinds_read($1::uuid)", [
        courseId,
      ]);
    },
    async putCourseKinds(token, courseId, kinds) {
      return courseKinds(
        token,
        "SELECT kinds FROM app.course_origin_kinds_put($1::uuid, $2::text[])",
        [courseId, kinds],
      );
    },
  };
}
