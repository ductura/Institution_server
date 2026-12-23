// ANON-OCJENJIVANJE-SRV: the database port of anonymous grading of one assignment
// (20261226150000: collaboration.anonymous_grading_state, set_anonymous_grading,
// reveal_anonymous_grading; 20261227480000: anonymous_grading_works_started). One withActor transaction over one RPC, which decides who may:
// the course teacher sets and reveals, a teacher of the course or of one of its seminar groups
// reads (ZD403 otherwise, the same for an unknown assignment). ZD401 is unauthenticated, ZD422
// invalid, ZD409 a change the state does not allow; anything else, and a row of an unexpected
// shape, is unavailable.
import type { WithActor } from "../index.ts";

export type AnonymousGradingState = "off" | "hidden" | "revealed";

export type AnonymousGradingView = {
  readonly state: AnonymousGradingState;
  /** The time of the latest change (on, off or the reveal), ISO; null while never changed. */
  readonly changedAt: string | null;
  /** The name of the teacher of the latest change; null without a change or a name pair. */
  readonly changedByName: string | null;
  /** Submitted works of the assignment that still have no published grade. */
  readonly ungradedCount: number;
};

export type AnonymousGradingSecondView = AnonymousGradingView & {
  /** Whether a student has started a work of the assignment that the caller reads. */
  readonly worksStarted: boolean;
};

type Failure = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "conflict" | "unavailable";
};
export type AnonymousGradingReadOutcome =
  { readonly status: "ok"; readonly view: AnonymousGradingView } | Failure;
export type AnonymousGradingSecondReadOutcome =
  { readonly status: "ok"; readonly view: AnonymousGradingSecondView } | Failure;
export type AnonymousGradingWriteOutcome =
  { readonly status: "ok"; readonly changed: boolean } | Failure;

export type AnonymousGradingStore = {
  /** A teacher of the assignment reads the state. */
  read(token: string, assignmentId: string): Promise<AnonymousGradingReadOutcome>;
  /** The same state with whether work on the assignment has started. */
  readSecond(token: string, assignmentId: string): Promise<AnonymousGradingSecondReadOutcome>;
  /** The course teacher turns it on or off; changed is false when it already held the value. */
  put(token: string, assignmentId: string, enabled: boolean): Promise<AnonymousGradingWriteOutcome>;
  /** The course teacher reveals the names; changed is false when they already were. */
  reveal(token: string, assignmentId: string): Promise<AnonymousGradingWriteOutcome>;
};

export const ANONYMOUS_GRADING_SQL = {
  read:
    'SELECT state, changed_at AS "changedAt", changed_by_name AS "changedByName", ungraded ' +
    "FROM collaboration.anonymous_grading_state($1::uuid)",
  readSecond:
    'SELECT state, changed_at AS "changedAt", changed_by_name AS "changedByName", ungraded, ' +
    'collaboration.anonymous_grading_works_started($1::uuid) AS "worksStarted" ' +
    "FROM collaboration.anonymous_grading_state($1::uuid)",
  put: "SELECT collaboration.set_anonymous_grading($1::uuid, $2::boolean) AS changed",
  reveal: "SELECT collaboration.reveal_anonymous_grading($1::uuid) AS changed",
} as const;

const STATES: readonly AnonymousGradingState[] = ["off", "hidden", "revealed"];
const NAME_MAX = 512;

class Malformed extends Error {}

function failureOf(thrown: unknown): Failure {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  let code: unknown;
  try {
    code = thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    code = undefined;
  }
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid" };
  if (code === "ZD409") return { status: "conflict" };
  return { status: "unavailable" };
}

/** One checked row of the state, or throws Malformed. */
export function anonymousGradingViewOf(
  row: Record<string, unknown> | undefined,
): AnonymousGradingView {
  if (row === undefined) throw new Malformed();
  const { state, changedAt: at, changedByName: name, ungraded } = row;
  if (!STATES.includes(state as AnonymousGradingState)) throw new Malformed();
  if (at !== null && !(at instanceof Date && Number.isFinite(at.getTime()))) throw new Malformed();
  if (name !== null && (typeof name !== "string" || name.length === 0 || name.length > NAME_MAX)) {
    throw new Malformed();
  }
  if (typeof ungraded !== "number" || !Number.isSafeInteger(ungraded) || ungraded < 0) {
    throw new Malformed();
  }
  // Never changed is off and names no one; a change always has its time.
  if (at === null && (state !== "off" || name !== null)) throw new Malformed();
  return {
    state: state as AnonymousGradingState,
    changedAt: at === null ? null : at.toISOString(),
    changedByName: name,
    ungradedCount: ungraded,
  };
}

/** Reads the one row of a state query. */
async function stateRow(
  withActor: WithActor,
  token: string,
  text: string,
  assignmentId: string,
): Promise<Record<string, unknown> | undefined> {
  return withActor(token, async (tx) => {
    const rows = (await tx.query<Record<string, unknown>>(text, [assignmentId])).rows;
    if (rows.length !== 1) throw new Malformed();
    return rows[0];
  });
}

async function flag(
  withActor: WithActor,
  token: string,
  text: string,
  values: readonly unknown[],
): Promise<boolean> {
  return withActor(token, async (tx) => {
    const rows = (await tx.query<Record<string, unknown>>(text, [...values])).rows;
    const value = rows[0]?.changed;
    if (rows.length !== 1 || typeof value !== "boolean") throw new Malformed();
    return value;
  });
}

export function createAnonymousGrading(withActor: WithActor): AnonymousGradingStore {
  return {
    async read(token, assignmentId) {
      try {
        const row = await stateRow(withActor, token, ANONYMOUS_GRADING_SQL.read, assignmentId);
        return { status: "ok", view: anonymousGradingViewOf(row) };
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async readSecond(token, assignmentId) {
      try {
        const text = ANONYMOUS_GRADING_SQL.readSecond;
        const row = await stateRow(withActor, token, text, assignmentId);
        const worksStarted = row?.worksStarted;
        if (typeof worksStarted !== "boolean") throw new Malformed();
        return { status: "ok", view: { ...anonymousGradingViewOf(row), worksStarted } };
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async put(token, assignmentId, enabled) {
      try {
        const changed = await flag(withActor, token, ANONYMOUS_GRADING_SQL.put, [
          assignmentId,
          enabled,
        ]);
        return { status: "ok", changed };
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async reveal(token, assignmentId) {
      try {
        const changed = await flag(withActor, token, ANONYMOUS_GRADING_SQL.reveal, [assignmentId]);
        return { status: "ok", changed };
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
  };
}
