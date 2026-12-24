// SRV-0910 (Ductus#2052): the database port of the rhythm of typing
// (20261213100300, app.input_rhythm_*). The rhythm is the gaps in milliseconds
// between inputs inside one burst and nothing else: no key, no content. This
// port holds no function that sums, averages or compares gaps, and none that
// returns anything but the stored gaps (a test fails on any derived measure).
// The recording is on by default; the switch is the teacher's, per assignment
// (20261213110100, Daniel 22. 11. 2026.), and holds from the moment of
// switching off; the student only reads its state. Every refusal of access is
// one not_found (C-23).
// PIL-P1-RITAM-PREDMET-SRV (20261214120000): the switch also exists per course;
// the assignment's, if set, holds before the course's, else the course's, else
// on. Every state names the level it comes from (source).
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

/** The most values the server keeps of one burst; longer bursts are thinned. */
export const RHYTHM_MAX_GAPS_PER_BURST = 130;

type Failure = { readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable" };

export type RhythmBurst = {
  readonly id: string;
  readonly gapsMs: readonly number[];
  readonly recordedAt: string;
};

/** Who changed the switch last: the role in the assignment and the name, if known. */
export type RhythmSwitchChanger = {
  readonly role: "teacher" | "mentor";
  readonly name: string | null;
};

/** The level a state comes from. */
export type RhythmSwitchSource = "faculty" | "assignment" | "course" | "default";

/**
 * The state of the teacher's switch; changedBy and changedAt are null while the default holds. While
 * the faculty has the recording switched off (D-338), changedBy is null and changedAt is when.
 */
export type RhythmSwitch = {
  readonly enabled: boolean;
  readonly source: RhythmSwitchSource;
  readonly changedBy: RhythmSwitchChanger | null;
  readonly changedAt: string | null;
};

type SwitchOutcome = ({ readonly status: "ok" } & RhythmSwitch) | Failure;

export type InputRhythm = {
  /** The student owner records a burst; recorded is false while the switch is off. */
  record(
    token: string,
    documentId: string,
    gapsMs: readonly number[],
    /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
    requestKey?: string,
  ): Promise<{ readonly status: "ok"; readonly recorded: boolean } | Failure>;
  /** The teacher of the assignment switches the recording; answers the new state. */
  setEnabled(token: string, assignmentId: string, enabled: boolean): Promise<SwitchOutcome>;
  /** The teacher of the assignment reads the switch. */
  readEnabled(token: string, assignmentId: string): Promise<SwitchOutcome>;
  /** The teacher of the assignment clears its own switch; answers the state that now holds. */
  clearEnabled(token: string, assignmentId: string): Promise<SwitchOutcome>;
  /** A teacher of the course switches the course's recording; answers the new state. */
  setCourseEnabled(token: string, courseId: string, enabled: boolean): Promise<SwitchOutcome>;
  /** A teacher of the course reads the course's switch. */
  readCourseEnabled(token: string, courseId: string): Promise<SwitchOutcome>;
  /** The owner and the readers of a work read the state that holds for its assignment. */
  state(token: string, documentId: string): Promise<SwitchOutcome>;
  /** The student deletes the recorded rhythm of a work on request. */
  remove(
    token: string,
    documentId: string,
  ): Promise<{ readonly status: "ok"; readonly deleted: number } | Failure>;
  /** The bursts of a work for its owner and readers; none while the switch is off. */
  read(
    token: string,
    documentId: string,
  ): Promise<{ readonly status: "ok"; readonly bursts: readonly RhythmBurst[] } | Failure>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class Malformed extends Error {}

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
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function toBurst(row: Record<string, unknown>): RhythmBurst {
  const { id, gaps_ms: gaps, recorded_at: at } = row;
  if (
    typeof id !== "string" ||
    !UUID.test(id) ||
    !Array.isArray(gaps) ||
    gaps.length < 1 ||
    gaps.length > RHYTHM_MAX_GAPS_PER_BURST ||
    !gaps.every((gap) => typeof gap === "number" && Number.isInteger(gap) && gap >= 0) ||
    !(at instanceof Date)
  ) {
    throw new Malformed();
  }
  return { id, gapsMs: gaps as number[], recordedAt: at.toISOString() };
}

const SWITCH_COLUMNS = "enabled, source, changed_by_role, changed_by_name, changed_at";
const SOURCES: readonly unknown[] = ["faculty", "assignment", "course", "default"];

function toSwitch(row: Record<string, unknown>): RhythmSwitch {
  const { enabled, source, changed_by_role: role, changed_by_name: name, changed_at: at } = row;
  if (typeof enabled !== "boolean" || !SOURCES.includes(source)) throw new Malformed();
  const level = source as RhythmSwitchSource;
  if (level === "default") {
    if (!enabled || role !== null || name !== null || at !== null) throw new Malformed();
    return { enabled, source: level, changedBy: null, changedAt: null };
  }
  if (level === "faculty") {
    if (enabled || role !== null || name !== null || !(at instanceof Date)) throw new Malformed();
    return { enabled, source: level, changedBy: null, changedAt: at.toISOString() };
  }
  if (
    (role !== "teacher" && role !== "mentor") ||
    (name !== null && (typeof name !== "string" || name.length < 1 || name.length > 511)) ||
    !(at instanceof Date)
  ) {
    throw new Malformed();
  }
  return { enabled, source: level, changedBy: { role, name }, changedAt: at.toISOString() };
}

export function createInputRhythm(withActor: WithActor): InputRhythm {
  async function switchOf(tx: ActorTransaction, text: string, values: readonly unknown[]) {
    const rows = (await tx.query<Record<string, unknown>>(text, [...values])).rows;
    if (rows.length !== 1) throw new Malformed();
    return { status: "ok" as const, ...toSwitch(rows[0]!) };
  }
  async function oneSwitch(
    token: string,
    text: string,
    values: readonly unknown[],
  ): Promise<SwitchOutcome> {
    try {
      return await withActor(token, (tx) => switchOf(tx, text, values));
    } catch (thrown) {
      return failureOf(thrown);
    }
  }
  return {
    async record(token, documentId, gapsMs, requestKey) {
      try {
        return await withWork(withActor, token, documentId, async (tx, { id }) => {
          const rows = (
            requestKey === undefined
              ? await tx.query<Record<string, unknown>>(
                  "SELECT app.input_rhythm_record($1, $2::integer[]) AS recorded",
                  [id, [...gapsMs]],
                )
              : await tx.query<Record<string, unknown>>(
                  "SELECT recorded FROM app.input_rhythm_record_with_key($1, $2::uuid, $3::integer[])",
                  [id, requestKey, [...gapsMs]],
                )
          ).rows;
          const recorded = rows[0]?.recorded;
          if (rows.length !== 1 || typeof recorded !== "boolean") throw new Malformed();
          return { status: "ok" as const, recorded };
        });
      } catch (thrown) {
        // ZD409 is only the request key with other content; the route declares no 409.
        if (codeOf(thrown) === "ZD409") return { status: "invalid" };
        return failureOf(thrown);
      }
    },
    setEnabled: (token, assignmentId, enabled) =>
      oneSwitch(token, `SELECT ${SWITCH_COLUMNS} FROM app.input_rhythm_switch($1, $2)`, [
        assignmentId,
        enabled,
      ]),
    readEnabled: (token, assignmentId) =>
      oneSwitch(token, `SELECT ${SWITCH_COLUMNS} FROM app.input_rhythm_switch_read($1)`, [
        assignmentId,
      ]),
    clearEnabled: (token, assignmentId) =>
      oneSwitch(token, `SELECT ${SWITCH_COLUMNS} FROM app.input_rhythm_switch_clear($1)`, [
        assignmentId,
      ]),
    setCourseEnabled: (token, courseId, enabled) =>
      oneSwitch(token, `SELECT ${SWITCH_COLUMNS} FROM app.input_rhythm_course_switch($1, $2)`, [
        courseId,
        enabled,
      ]),
    readCourseEnabled: (token, courseId) =>
      oneSwitch(token, `SELECT ${SWITCH_COLUMNS} FROM app.input_rhythm_course_switch_read($1)`, [
        courseId,
      ]),
    async state(token, documentId) {
      try {
        return await withWork(withActor, token, documentId, (tx, { id }) =>
          switchOf(tx, `SELECT ${SWITCH_COLUMNS} FROM app.input_rhythm_state($1)`, [id]),
        );
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async remove(token, documentId) {
      try {
        return await withWork(withActor, token, documentId, async (tx, { id }) => {
          const rows = (
            await tx.query<Record<string, unknown>>(
              "SELECT app.input_rhythm_delete($1) AS deleted",
              [id],
            )
          ).rows;
          const deleted = rows[0]?.deleted;
          if (rows.length !== 1 || typeof deleted !== "number") throw new Malformed();
          return { status: "ok" as const, deleted };
        });
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async read(token, documentId) {
      try {
        return await withWork(withActor, token, documentId, async (tx, work) => {
          const rows = (
            await tx.query<Record<string, unknown>>(
              "SELECT id::text AS id, gaps_ms, recorded_at FROM app.input_rhythm_read($1)",
              [work.id],
            )
          ).rows;
          return { status: "ok" as const, bursts: rows.map(toBurst) };
        });
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
  };
}
