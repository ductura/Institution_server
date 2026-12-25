// STUDIO-15-SRV (Ductus#2074, "Ductura Studio 60" functions 55-57): the
// database port of the live defence of a work (20261223990000). Each call is
// one withActor transaction over one RPC of schema collaboration; the RPCs
// decide who may (a teacher of the work asks and closes, its student answers)
// and whose turn it is. Nothing here reads or writes the document. The answer
// is a closed status, never a database message or SQLSTATE: ZD401 is
// unauthenticated, ZD403 not_found (one answer for "not yours", "not there" and
// "no relation", C-23), ZD409 conflict (not this side's turn or a stale step),
// ZD422 invalid, anything else unavailable. A row of an unexpected shape is
// unavailable too.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { holdShownSubmission } from "../shown-submission/index.ts";
import { withWork } from "../work-ref/index.ts";

export const DEFENCE_KINDS = ["open", "reply", "follow_up", "counter", "conclude", "stop"] as const;
export type DefenceKind = (typeof DEFENCE_KINDS)[number];

export type DefenceEvent = {
  readonly round: number;
  readonly step: number;
  readonly kind: DefenceKind;
  readonly body: string | null;
  /** The claim (open) or the evidence (reply) as stored; null otherwise. */
  readonly anchor: Readonly<Record<string, unknown>> | null;
  readonly feedback: string | null;
  readonly own: boolean;
};

/** One step as its author writes it; the RPC checks the side and the turn. */
export type DefenceAct = {
  readonly round: number;
  readonly after: number;
  readonly kind: DefenceKind;
  readonly body: string | null;
  readonly anchor: Readonly<Record<string, unknown>> | null;
  readonly feedback: string | null;
};

export type DefenceRefusal = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};

export type WorkDefence = {
  read(
    token: string,
    documentId: string,
  ): Promise<{ readonly status: "ok"; readonly events: readonly DefenceEvent[] } | DefenceRefusal>;
  act(
    token: string,
    documentId: string,
    act: DefenceAct,
    /** ARH-C1: the submission the teacher was shown (null: none), if given. */
    expectedSubmissionId?: string | null,
  ): Promise<
    | {
        readonly status: "written";
        readonly round: number;
        readonly step: number;
        readonly revision: number;
      }
    | DefenceRefusal
  >;
};

const SQL = {
  read: 'SELECT round_no AS "round", step, kind, body, anchor, feedback, own FROM collaboration.read_work_defence($1)',
  act: 'SELECT round_no AS "round", step, revision FROM collaboration.act_in_work_defence($1, $2, $3, $4, $5, $6::jsonb, $7)',
} as const;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): DefenceRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function count(value: unknown): number {
  // bigint columns arrive as decimal strings.
  const number = typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0)
    throw new Malformed();
  return number;
}
function textOrNull(value: unknown): string | null {
  if (value !== null && typeof value !== "string") throw new Malformed();
  return value;
}
function objectOrNull(value: unknown): Readonly<Record<string, unknown>> | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Malformed();
  return value as Record<string, unknown>;
}
function kindOf(value: unknown): DefenceKind {
  if (!(DEFENCE_KINDS as readonly unknown[]).includes(value)) throw new Malformed();
  return value as DefenceKind;
}

function toEvent(row: Record<string, unknown>): DefenceEvent {
  if (typeof row.own !== "boolean") throw new Malformed();
  return {
    round: count(row.round),
    step: count(row.step),
    kind: kindOf(row.kind),
    body: textOrNull(row.body),
    anchor: objectOrNull(row.anchor),
    feedback: textOrNull(row.feedback),
    own: row.own,
  };
}

export function createWorkDefence(withActor: WithActor): WorkDefence {
  async function run<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | DefenceRefusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  return {
    read: (token, documentId) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        events: (await rowsOf(tx, SQL.read, [workId])).map(toEvent),
      })),
    act: (token, documentId, act, expectedSubmissionId) =>
      run(token, documentId, async (tx, workId) => {
        await holdShownSubmission(tx, workId, expectedSubmissionId);
        const rows = await rowsOf(tx, SQL.act, [
          workId,
          act.round,
          act.after,
          act.kind,
          act.body,
          act.anchor === null ? null : JSON.stringify(act.anchor),
          act.feedback,
        ]);
        if (rows.length !== 1) throw new Malformed();
        return {
          status: "written" as const,
          round: count(rows[0]!.round),
          step: count(rows[0]!.step),
          revision: count(rows[0]!.revision),
        };
      }),
  };
}
