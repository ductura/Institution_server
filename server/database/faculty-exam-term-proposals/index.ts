// SRV-ROK-PRIJEDLOZI: the database port of the exam term proposals
// (20261221600000_rok_prijedlozi.sql). A confirmed administrator of the
// institution loads proposals of the own faculty, lists the pending ones and
// confirms (through institution.add_faculty_exam_term_v2) or rejects one,
// through four definer functions; the institution, the author and the time come
// from the session and the database clock. The checks here are the table's own,
// so an input they refuse never reaches the database; the database checks all
// of them again.
import {
  EXAM_TERM_GRANULARITIES,
  EXAM_TERM_KINDS,
  isExamTermDay,
  isExamTermName,
  isExamTermNote,
  isExamTermSource,
  type ExamTermGranularity,
  type ExamTermKind,
  type ExamTermResult,
} from "../faculty-exam-terms/index.ts";
import type { WithActor } from "../index.ts";

/** The most terms one load may propose (the function's limit). */
export const EXAM_TERM_PROPOSALS_LOAD_LIMIT = 200;

/** One term of a load, in the shape the database function reads. */
export type ExamTermProposalInput = {
  readonly name: string;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly kind: ExamTermKind;
  readonly granularity: ExamTermGranularity;
  /** The period of a written window by its day and name; null for a period. */
  readonly parent: { readonly name: string; readonly startsOn: string } | null;
  readonly scopeNote: string | null;
  readonly sourceUrl: string;
  readonly sourceSha256: string;
  /** An instant as YYYY-MM-DDTHH:MM:SS.sssZ. */
  readonly fetchedAt: string;
};

export type ExamTermProposal = ExamTermProposalInput & {
  readonly proposalId: string;
  readonly tool: string;
  readonly loadedAt: string;
};

export type ExamTermProposalLoad = {
  readonly added: number;
  readonly unchanged: number;
  readonly superseded: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const TOOL = /^[A-Za-z0-9][A-Za-z0-9._/@+-]{0,63}$/u;
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/** The tool's label as institution.is_exam_term_tool accepts it. */
export function isExamTermTool(tool: unknown): tool is string {
  return typeof tool === "string" && TOOL.test(tool);
}

/** The SHA-256 of a source: 64 lower-case hex digits. */
export function isSourceSha256(sha: unknown): sha is string {
  return typeof sha === "string" && SHA256.test(sha);
}

/** An instant that parses and is the same instant written back. */
export function isInstant(at: unknown): at is string {
  if (typeof at !== "string" || !INSTANT.test(at)) return false;
  const time = Date.parse(at);
  return Number.isFinite(time) && new Date(time).toISOString() === at;
}

const isKind = (value: unknown): value is ExamTermKind =>
  (EXAM_TERM_KINDS as readonly unknown[]).includes(value);
const isGranularity = (value: unknown): value is ExamTermGranularity =>
  (EXAM_TERM_GRANULARITIES as readonly unknown[]).includes(value);

/** Everything the database checks of one term that needs no other term. */
export function isExamTermProposalInput(input: ExamTermProposalInput): boolean {
  return (
    isExamTermName(input.name) &&
    isExamTermDay(input.startsOn) &&
    isExamTermDay(input.endsOn) &&
    input.endsOn >= input.startsOn &&
    isKind(input.kind) &&
    isGranularity(input.granularity) &&
    (input.parent === null) === (input.granularity === "period") &&
    (input.parent === null ||
      (isExamTermName(input.parent.name) && isExamTermDay(input.parent.startsOn))) &&
    (input.scopeNote === null || isExamTermNote(input.scopeNote)) &&
    isExamTermSource(input.sourceUrl) &&
    isSourceSha256(input.sourceSha256) &&
    isInstant(input.fetchedAt)
  );
}

const LOAD_SQL = `SELECT added, unchanged, superseded
  FROM institution.load_faculty_exam_term_proposals($1, $2::jsonb)`;
const LIST_SQL = `SELECT id::text AS proposal_id, name,
       to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on,
       kind, granularity, parent_name, to_char(parent_starts_on, 'YYYY-MM-DD') AS parent_starts_on,
       scope_note, source_url, source_sha256,
       to_char(fetched_at AT TIME ZONE 'UTC', ${ISO}) AS fetched_at, tool,
       to_char(loaded_at AT TIME ZONE 'UTC', ${ISO}) AS loaded_at
  FROM institution.faculty_exam_term_proposals()`;
const CONFIRM_SQL =
  "SELECT institution.confirm_faculty_exam_term_proposal($1::uuid)::text AS term_id";
const REJECT_SQL = "SELECT institution.reject_faculty_exam_term_proposal($1::uuid)";

const REFUSALS: ReadonlyMap<string, Exclude<ExamTermResult<unknown>["status"], "ok">> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** A known refusal of the database as its outcome; anything else is thrown on. */
async function outcomeOf<T>(work: () => Promise<T>): Promise<ExamTermResult<T>> {
  try {
    return { status: "ok", value: await work() };
  } catch (error) {
    const code = codeOf(error);
    const refusal = typeof code === "string" ? REFUSALS.get(code) : undefined;
    if (refusal !== undefined) return { status: refusal };
    throw error;
  }
}

const valueOf = (row: unknown, key: string): unknown =>
  typeof row === "object" && row !== null && Object.hasOwn(row, key)
    ? (row as Record<string, unknown>)[key]
    : undefined;

/** One listed row in the shape of the contract, or a throw. */
export function examTermProposalOf(row: unknown): ExamTermProposal {
  const parentName = valueOf(row, "parent_name");
  const parentStartsOn = valueOf(row, "parent_starts_on");
  const proposalId = valueOf(row, "proposal_id");
  const tool = valueOf(row, "tool");
  const loadedAt = valueOf(row, "loaded_at");
  const fail = (): never => {
    throw new Error("exam term proposal row outside its shape");
  };
  if ((parentName === null) !== (parentStartsOn === null)) return fail();
  const proposal = {
    proposalId,
    name: valueOf(row, "name"),
    startsOn: valueOf(row, "starts_on"),
    endsOn: valueOf(row, "ends_on"),
    kind: valueOf(row, "kind"),
    granularity: valueOf(row, "granularity"),
    parent: parentName === null ? null : { name: parentName, startsOn: parentStartsOn },
    scopeNote: valueOf(row, "scope_note"),
    sourceUrl: valueOf(row, "source_url"),
    sourceSha256: valueOf(row, "source_sha256"),
    fetchedAt: valueOf(row, "fetched_at"),
    tool,
    loadedAt,
  } as ExamTermProposal;
  if (
    typeof proposalId !== "string" ||
    !UUID.test(proposalId) ||
    !isExamTermTool(tool) ||
    !isInstant(loadedAt) ||
    !isExamTermProposalInput(proposal)
  ) {
    return fail();
  }
  return proposal;
}

// A malformed id goes to the database as the nil UUID, which no proposal has
// (gen_random_uuid never makes it): the role is checked first, as for any id,
// so a non-administrator is 403 and an administrator 404 (review c.7398641278 #2).
const NO_PROPOSAL = "00000000-0000-0000-0000-000000000000";
const idOrNoProposal = (proposalId: string): string =>
  UUID.test(proposalId) ? proposalId : NO_PROPOSAL;

const isCount = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= EXAM_TERM_PROPOSALS_LOAD_LIMIT;

export function createFacultyExamTermProposals(withActor: WithActor) {
  return {
    /** The pending proposals of the own institution. */
    list: (token: string): Promise<ExamTermResult<ExamTermProposal[]>> =>
      outcomeOf(() =>
        withActor(token, async (tx) =>
          (await tx.query<Record<string, unknown>>(LIST_SQL, [])).rows.map(examTermProposalOf),
        ),
      ),

    /** Loads the terms of one document, all or nothing. */
    load: async (
      token: string,
      tool: string,
      terms: readonly ExamTermProposalInput[],
    ): Promise<ExamTermResult<ExamTermProposalLoad>> => {
      if (
        !isExamTermTool(tool) ||
        terms.length < 1 ||
        terms.length > EXAM_TERM_PROPOSALS_LOAD_LIMIT ||
        !terms.every(isExamTermProposalInput)
      ) {
        return { status: "invalid" };
      }
      const rows = terms.map(({ parent, ...term }) => ({
        ...term,
        parentName: parent?.name ?? null,
        parentStartsOn: parent?.startsOn ?? null,
      }));
      return outcomeOf(() =>
        withActor(token, async (tx) => {
          const answer = (
            await tx.query<Record<string, unknown>>(LOAD_SQL, [tool, JSON.stringify(rows)])
          ).rows;
          const [row] = answer;
          const added = valueOf(row, "added");
          const unchanged = valueOf(row, "unchanged");
          const superseded = valueOf(row, "superseded");
          if (
            answer.length !== 1 ||
            !isCount(added) ||
            !isCount(unchanged) ||
            !isCount(superseded)
          ) {
            throw new Error("exam term proposal load outside its shape");
          }
          return { added, unchanged, superseded };
        }),
      );
    },

    /** Confirms a proposal and answers its term; a malformed id is not_found after the role. */
    confirm: (token: string, proposalId: string): Promise<ExamTermResult<string>> =>
      outcomeOf(() =>
        withActor(token, async (tx) => {
          const rows = (
            await tx.query<Record<string, unknown>>(CONFIRM_SQL, [idOrNoProposal(proposalId)])
          ).rows;
          const termId = rows.length === 1 ? rows[0]?.term_id : undefined;
          if (typeof termId !== "string" || !UUID.test(termId)) {
            throw new Error("exam term id outside its shape");
          }
          return termId;
        }),
      ),

    /** Rejects a proposal; a malformed id is not_found after the role. */
    reject: (token: string, proposalId: string): Promise<ExamTermResult<null>> =>
      outcomeOf(() =>
        withActor(token, async (tx) => {
          await tx.query(REJECT_SQL, [idOrNoProposal(proposalId)]);
          return null;
        }),
      ),
  };
}

export type FacultyExamTermProposals = ReturnType<typeof createFacultyExamTermProposals>;
