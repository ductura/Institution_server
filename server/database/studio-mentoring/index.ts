// STUDIO-13-SRV ("Ductura Studio 60" functions 20, 25, 39, 40 and 42
// "Mentorstvo"): the database port of five small channels of mentoring
// (20261225200000). Each call is one withActor transaction over one RPC of
// schema collaboration; the RPCs decide who may (the relation to the work or to
// the assignment, never the role alone, C-23) and whose turn it is. Nothing here
// reads or writes the document. The answer is a closed status, never a database
// message or SQLSTATE: ZD401 is unauthenticated, ZD403 not_found (one answer for
// "not yours", "not there" and "no relation"), ZD409 conflict (not this side's
// turn, a stale revision or a state that does not allow it), ZD422 invalid,
// anything else unavailable. A row of an unexpected shape is unavailable too.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

type Anchor = Readonly<Record<string, unknown>>;

export type MentoringRefusal = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};

export const PREP_KINDS = ["plan", "reflect", "extra", "confirm"] as const;
export type PrepKind = (typeof PREP_KINDS)[number];
export type PrepEvent = {
  readonly round: number;
  readonly step: number;
  readonly kind: PrepKind;
  readonly items: readonly string[] | null;
  readonly body: string | null;
  readonly own: boolean;
};
/** One step as its author writes it; the RPC checks the side and the turn. */
export type PrepAct = {
  readonly round: number;
  readonly after: number;
  readonly kind: PrepKind;
  readonly items: readonly string[] | null;
  readonly body: string | null;
};

export const TWO_MENTOR_KINDS = ["propose", "revise", "return", "agree"] as const;
export type TwoMentorKind = (typeof TWO_MENTOR_KINDS)[number];
export type TwoMentorEvent = {
  readonly proposal: number;
  readonly step: number;
  readonly kind: TwoMentorKind;
  readonly body: string | null;
  readonly anchor: Anchor | null;
  readonly own: boolean;
  readonly mentor: number;
};
export type TwoMentorAct = {
  readonly proposal: number;
  readonly after: number;
  readonly kind: TwoMentorKind;
  readonly body: string | null;
  readonly anchor: Anchor | null;
};

export type ReadingAspect = "methodology" | "argument" | "structure" | "literature";
export type Visibility = "private" | "shared";
export type ReadingNote = {
  readonly id: string;
  readonly aspect: ReadingAspect;
  readonly visibility: Visibility;
  readonly body: string;
  readonly anchor: Anchor;
  readonly own: boolean;
};
export type NewReadingNote = {
  readonly aspect: ReadingAspect;
  readonly visibility: Visibility;
  readonly body: string;
  readonly anchor: Anchor;
};

export type AgreementState = "open" | "done" | "dropped";
export type Agreement = {
  readonly id: string;
  readonly body: string;
  readonly before: Anchor;
  readonly after: Anchor | null;
  readonly state: AgreementState;
  readonly revision: number;
};
export type NewAgreement = {
  readonly body: string;
  readonly before: Anchor;
  readonly after: Anchor | null;
  /** ARH-S9b: one per press of the button; a repeated request writes nothing more. */
  readonly requestKey?: string | undefined;
};
export type AgreementChange = {
  readonly state: AgreementState | null;
  readonly after: Anchor | null;
};

export type GroupGuide = {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  readonly intro: string;
  readonly steps: readonly string[];
};
export type TeacherGroupGuide = GroupGuide & { readonly withdrawn: boolean };
export type StudentGroupGuide = GroupGuide & { readonly done: readonly number[] };
export type NewGroupGuide = Omit<GroupGuide, "id"> & { readonly requestKey?: string | undefined };

type Written = {
  readonly status: "written";
  readonly step: number;
  readonly revision: number;
};

export type StudioMentoring = {
  prep: {
    read(
      token: string,
      documentId: string,
    ): Promise<{ readonly status: "ok"; readonly events: readonly PrepEvent[] } | MentoringRefusal>;
    act(
      token: string,
      documentId: string,
      act: PrepAct,
    ): Promise<(Written & { readonly round: number }) | MentoringRefusal>;
  };
  twoMentors: {
    read(
      token: string,
      documentId: string,
    ): Promise<
      { readonly status: "ok"; readonly events: readonly TwoMentorEvent[] } | MentoringRefusal
    >;
    act(
      token: string,
      documentId: string,
      act: TwoMentorAct,
    ): Promise<(Written & { readonly proposal: number }) | MentoringRefusal>;
  };
  readingNotes: {
    list(
      token: string,
      documentId: string,
    ): Promise<
      { readonly status: "ok"; readonly notes: readonly ReadingNote[] } | MentoringRefusal
    >;
    add(
      token: string,
      documentId: string,
      note: NewReadingNote,
    ): Promise<{ readonly status: "written"; readonly id: string } | MentoringRefusal>;
    setVisibility(
      token: string,
      documentId: string,
      id: string,
      visibility: Visibility,
    ): Promise<{ readonly status: "written"; readonly id: string } | MentoringRefusal>;
    withdraw(
      token: string,
      documentId: string,
      id: string,
    ): Promise<{ readonly status: "written"; readonly id: string } | MentoringRefusal>;
  };
  agreements: {
    list(
      token: string,
      documentId: string,
    ): Promise<
      { readonly status: "ok"; readonly agreements: readonly Agreement[] } | MentoringRefusal
    >;
    create(
      token: string,
      documentId: string,
      agreement: NewAgreement,
    ): Promise<
      | { readonly status: "written"; readonly id: string; readonly revision: number }
      | MentoringRefusal
    >;
    update(
      token: string,
      documentId: string,
      id: string,
      revision: number,
      change: AgreementChange,
    ): Promise<
      | { readonly status: "written"; readonly id: string; readonly revision: number }
      | MentoringRefusal
    >;
    complete(
      token: string,
      documentId: string,
      id: string,
      revision: number,
    ): Promise<
      | { readonly status: "written"; readonly id: string; readonly revision: number }
      | MentoringRefusal
    >;
  };
  groupGuides: {
    listForTeacher(
      token: string,
      assignmentId: string,
    ): Promise<
      { readonly status: "ok"; readonly guides: readonly TeacherGroupGuide[] } | MentoringRefusal
    >;
    publish(
      token: string,
      assignmentId: string,
      guide: NewGroupGuide,
    ): Promise<{ readonly status: "written"; readonly id: string } | MentoringRefusal>;
    withdraw(
      token: string,
      assignmentId: string,
      guideId: string,
    ): Promise<{ readonly status: "written"; readonly id: string } | MentoringRefusal>;
    listForStudent(
      token: string,
      assignmentId: string,
    ): Promise<
      { readonly status: "ok"; readonly guides: readonly StudentGroupGuide[] } | MentoringRefusal
    >;
    markStep(
      token: string,
      assignmentId: string,
      guideId: string,
      step: number,
      done: boolean,
    ): Promise<{ readonly status: "written"; readonly done: readonly number[] } | MentoringRefusal>;
  };
};

const SQL = {
  prepRead:
    'SELECT round_no AS "round", step, kind, items, body, own FROM collaboration.read_work_prep($1)',
  prepAct:
    'SELECT round_no AS "round", step, revision FROM collaboration.act_in_work_prep($1, $2, $3, $4, $5::jsonb, $6)',
  twoRead:
    'SELECT proposal_no AS "proposal", step, kind, body, anchor, own, mentor_no AS "mentor" FROM collaboration.read_two_mentors($1)',
  twoAct:
    'SELECT proposal_no AS "proposal", step, revision FROM collaboration.act_in_two_mentors($1, $2, $3, $4, $5, $6::jsonb)',
  notesList:
    "SELECT id, aspect, visibility, body, anchor, own FROM collaboration.list_reading_notes($1)",
  noteAdd: "SELECT collaboration.add_reading_note($1, $2, $3, $4, $5::jsonb) AS id",
  noteVisibility: "SELECT collaboration.set_reading_note_visibility($1, $2, $3) AS id",
  noteWithdraw: "SELECT collaboration.withdraw_reading_note($1, $2) AS id",
  agreementsList:
    "SELECT id, body, anchor_before AS before, anchor_after AS after, state, revision FROM collaboration.list_work_agreements($1)",
  agreementCreate: "SELECT collaboration.create_work_agreement($1, $2, $3::jsonb, $4::jsonb) AS id",
  agreementCreateWithKey:
    "SELECT id, revision FROM collaboration.create_work_agreement_with_key($1, $2::uuid, $3, $4::jsonb, $5::jsonb)",
  agreementUpdate:
    "SELECT collaboration.update_work_agreement($1, $2, $3, $4, $5::jsonb) AS revision",
  agreementComplete: "SELECT collaboration.complete_work_agreement($1, $2, $3) AS revision",
  guidesTeacher:
    'SELECT id, title, group_name AS "group", intro, steps, withdrawn FROM collaboration.list_group_guides_teacher($1)',
  guidePublish: "SELECT collaboration.publish_group_guide($1, $2, $3, $4, $5::jsonb) AS id",
  guidePublishWithKey:
    "SELECT collaboration.publish_group_guide_with_key($1, $2::uuid, $3, $4, $5, $6::jsonb) AS id",
  guideWithdraw: "SELECT collaboration.withdraw_group_guide($1, $2) AS id",
  guidesStudent:
    'SELECT id, title, group_name AS "group", intro, steps, done FROM collaboration.list_group_guides_student($1)',
  guideMark: "SELECT collaboration.mark_group_guide_step($1, $2, $3, $4) AS done",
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

function refusal(thrown: unknown): MentoringRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403" || code === "ZD404") return { status: "not_found" };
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
function text(value: unknown): string {
  if (typeof value !== "string") throw new Malformed();
  return value;
}
function textOrNull(value: unknown): string | null {
  return value === null ? null : text(value);
}
function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Malformed();
  return value;
}
function object(value: unknown): Anchor {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Malformed();
  return value as Anchor;
}
function objectOrNull(value: unknown): Anchor | null {
  return value === null ? null : object(value);
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (!(allowed as readonly unknown[]).includes(value)) throw new Malformed();
  return value as T;
}
function list<T>(value: unknown, each: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Malformed();
  return value.map(each);
}
function integerList(value: unknown): number[] {
  return list(value, (item) => count(item));
}
const ASPECTS = ["methodology", "argument", "structure", "literature"] as const;
const VISIBILITIES = ["private", "shared"] as const;
const AGREEMENT_STATES = ["open", "done", "dropped"] as const;

export function createStudioMentoring(withActor: WithActor): StudioMentoring {
  async function settled<T>(call: () => Promise<T>): Promise<T | MentoringRefusal> {
    try {
      return await call();
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const run = <T>(
    token: string,
    fn: (tx: ActorTransaction) => Promise<T>,
  ): Promise<T | MentoringRefusal> => settled(() => withActor(token, fn));
  /** One call on a work: the reference of the request names it first. */
  const onWork = <T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | MentoringRefusal> =>
    settled(() => withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id)));
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;
  /** The one row of a write. */
  const oneRow = async (tx: ActorTransaction, sql: string, params: unknown[]) => {
    const rows = await rowsOf(tx, sql, params);
    if (rows.length !== 1) throw new Malformed();
    return rows[0]!;
  };
  const json = (value: unknown) => (value === null ? null : JSON.stringify(value));

  return {
    prep: {
      read: (token, documentId) =>
        onWork(token, documentId, async (tx, workId) => ({
          status: "ok" as const,
          events: (await rowsOf(tx, SQL.prepRead, [workId])).map((row): PrepEvent => ({
            round: count(row.round),
            step: count(row.step),
            kind: oneOf(row.kind, PREP_KINDS),
            items: row.items === null ? null : list(row.items, text),
            body: textOrNull(row.body),
            own: bool(row.own),
          })),
        })),
      act: (token, documentId, act) =>
        onWork(token, documentId, async (tx, workId) => {
          const row = await oneRow(tx, SQL.prepAct, [
            workId,
            act.round,
            act.after,
            act.kind,
            json(act.items),
            act.body,
          ]);
          return {
            status: "written" as const,
            round: count(row.round),
            step: count(row.step),
            revision: count(row.revision),
          };
        }),
    },
    twoMentors: {
      read: (token, documentId) =>
        onWork(token, documentId, async (tx, workId) => ({
          status: "ok" as const,
          events: (await rowsOf(tx, SQL.twoRead, [workId])).map((row): TwoMentorEvent => ({
            proposal: count(row.proposal),
            step: count(row.step),
            kind: oneOf(row.kind, TWO_MENTOR_KINDS),
            body: textOrNull(row.body),
            anchor: objectOrNull(row.anchor),
            own: bool(row.own),
            mentor: count(row.mentor),
          })),
        })),
      act: (token, documentId, act) =>
        onWork(token, documentId, async (tx, workId) => {
          const row = await oneRow(tx, SQL.twoAct, [
            workId,
            act.proposal,
            act.after,
            act.kind,
            act.body,
            json(act.anchor),
          ]);
          return {
            status: "written" as const,
            proposal: count(row.proposal),
            step: count(row.step),
            revision: count(row.revision),
          };
        }),
    },
    readingNotes: {
      list: (token, documentId) =>
        onWork(token, documentId, async (tx, workId) => ({
          status: "ok" as const,
          notes: (await rowsOf(tx, SQL.notesList, [workId])).map((row): ReadingNote => ({
            id: text(row.id),
            aspect: oneOf(row.aspect, ASPECTS),
            visibility: oneOf(row.visibility, VISIBILITIES),
            body: text(row.body),
            anchor: object(row.anchor),
            own: bool(row.own),
          })),
        })),
      add: (token, documentId, note) =>
        onWork(token, documentId, async (tx, workId) => ({
          status: "written" as const,
          id: text(
            (
              await oneRow(tx, SQL.noteAdd, [
                workId,
                note.aspect,
                note.visibility,
                note.body,
                JSON.stringify(note.anchor),
              ])
            ).id,
          ),
        })),
      setVisibility: (token, documentId, id, visibility) =>
        onWork(token, documentId, async (tx, workId) => ({
          status: "written" as const,
          id: text((await oneRow(tx, SQL.noteVisibility, [workId, id, visibility])).id),
        })),
      withdraw: (token, documentId, id) =>
        onWork(token, documentId, async (tx, workId) => ({
          status: "written" as const,
          id: text((await oneRow(tx, SQL.noteWithdraw, [workId, id])).id),
        })),
    },
    agreements: {
      list: (token, documentId) =>
        onWork(token, documentId, async (tx, workId) => ({
          status: "ok" as const,
          agreements: (await rowsOf(tx, SQL.agreementsList, [workId])).map((row): Agreement => ({
            id: text(row.id),
            body: text(row.body),
            before: object(row.before),
            after: objectOrNull(row.after),
            state: oneOf(row.state, AGREEMENT_STATES),
            revision: count(row.revision),
          })),
        })),
      create: (token, documentId, agreement) =>
        onWork(token, documentId, async (tx, workId) => {
          const content = [
            agreement.body,
            JSON.stringify(agreement.before),
            json(agreement.after),
          ] as const;
          if (agreement.requestKey !== undefined) {
            // A repeated request answers with the agreement as it is now.
            const row = await oneRow(tx, SQL.agreementCreateWithKey, [
              workId,
              agreement.requestKey,
              ...content,
            ]);
            return { status: "written" as const, id: text(row.id), revision: count(row.revision) };
          }
          const { id } = await oneRow(tx, SQL.agreementCreate, [workId, ...content]);
          // A new agreement is at revision 1.
          return { status: "written" as const, id: text(id), revision: 1 };
        }),
      update: (token, documentId, id, revision, change) =>
        onWork(token, documentId, async (tx, workId) => ({
          status: "written" as const,
          id,
          revision: count(
            (
              await oneRow(tx, SQL.agreementUpdate, [
                workId,
                id,
                revision,
                change.state,
                json(change.after),
              ])
            ).revision,
          ),
        })),
      complete: (token, documentId, id, revision) =>
        onWork(token, documentId, async (tx, workId) => ({
          status: "written" as const,
          id,
          revision: count(
            (await oneRow(tx, SQL.agreementComplete, [workId, id, revision])).revision,
          ),
        })),
    },
    groupGuides: {
      listForTeacher: (token, assignmentId) =>
        run(token, async (tx) => ({
          status: "ok" as const,
          guides: (await rowsOf(tx, SQL.guidesTeacher, [assignmentId])).map(
            (row): TeacherGroupGuide => ({
              id: text(row.id),
              title: text(row.title),
              group: text(row.group),
              intro: text(row.intro),
              steps: list(row.steps, text),
              withdrawn: bool(row.withdrawn),
            }),
          ),
        })),
      publish: (token, assignmentId, guide) =>
        run(token, async (tx) => {
          const content = [
            guide.title,
            guide.group,
            guide.intro,
            JSON.stringify(guide.steps),
          ] as const;
          const { id } =
            guide.requestKey === undefined
              ? await oneRow(tx, SQL.guidePublish, [assignmentId, ...content])
              : await oneRow(tx, SQL.guidePublishWithKey, [
                  assignmentId,
                  guide.requestKey,
                  ...content,
                ]);
          return { status: "written" as const, id: text(id) };
        }),
      withdraw: (token, assignmentId, guideId) =>
        run(token, async (tx) => ({
          status: "written" as const,
          id: text((await oneRow(tx, SQL.guideWithdraw, [assignmentId, guideId])).id),
        })),
      listForStudent: (token, assignmentId) =>
        run(token, async (tx) => ({
          status: "ok" as const,
          guides: (await rowsOf(tx, SQL.guidesStudent, [assignmentId])).map(
            (row): StudentGroupGuide => ({
              id: text(row.id),
              title: text(row.title),
              group: text(row.group),
              intro: text(row.intro),
              steps: list(row.steps, text),
              done: integerList(row.done),
            }),
          ),
        })),
      markStep: (token, assignmentId, guideId, step, done) =>
        run(token, async (tx) => ({
          status: "written" as const,
          done: integerList(
            (await oneRow(tx, SQL.guideMark, [assignmentId, guideId, step, done])).done,
          ),
        })),
    },
  };
}
