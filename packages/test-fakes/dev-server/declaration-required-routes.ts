// PIL-K-IZJAVA-SRV: the required declaration in the dev fake server. The
// teacher of the assignment turns it on or off (off by default); while it is
// on, the second major of the submission refuses a work whose declaration is
// not confirmed for its current revision with 409 declaration_required, and
// writes nothing. Otherwise it is the fake's submission.
//
// IDE-F3-SRV-PREDAJA-BLOK (Daniel 18. 12. 2026): the third major is the second
// plus the word range of the assignment's current version as a warning, read
// on the caller's own work at the submitted revision (as the real server:
// anything else is no warning). The submission always runs; outside the range
// its 200 carries `warnings`. A text that cannot be read gives none. The count
// is the server's documentWordCount of the work's text.
//
// ED-OGL-6-SRV: the fourth major is the third plus the student's message to
// the mentor, normalized as the real server does (normalizeSubmissionMessage):
// a text outside the rule is 422 invalid; the first submitted answer of a
// submission binds its message, and every 200 carries it (null for none).
import {
  documentWordCount,
  unmetWordRange,
  validateVersionedDocument,
} from "../../../server/domain/index.ts";
import { normalizeSubmissionMessage } from "../../../server/evidence/index.ts";

import type { Handlers } from "./server.ts";
import { EVIDENCE_HANDLERS } from "./evidence-routes.ts";
import { teachesCourse, type State } from "./state.ts";
import { declarationConfirmedFor } from "./statement-routes.ts";

type Setting = { required: boolean; changedAt: string | null };
const SETTINGS = new WeakMap<State, Map<string, Setting>>();
// ED-OGL-6-SRV: the message bound to each submission, by its submission id.
const MESSAGES = new WeakMap<State, Map<string, string | null>>();

function settingsOf(state: State): Map<string, Setting> {
  let map = SETTINGS.get(state);
  if (map === undefined) {
    map = new Map();
    SETTINGS.set(state, map);
  }
  return map;
}

const settingOf = (state: State, assignmentId: string): Setting =>
  settingsOf(state).get(assignmentId) ?? { required: false, changedAt: null };

function taught(state: State, account: Parameters<typeof teachesCourse>[1] | null, id: string) {
  const assignment = state.assignments.find((a) => a.id === id.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  return assignment !== undefined &&
    course !== undefined &&
    account !== null &&
    teachesCourse(course, account)
    ? assignment
    : null;
}

const submit = EVIDENCE_HANDLERS["submission.submit.post"]!;

export const DECLARATION_REQUIRED_HANDLERS: Handlers = {
  "teacher.declaration-required.get": ({ state, account, params }) => {
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    return { status: 200, body: settingOf(state, assignment.id) };
  },
  "teacher.declaration-required.put": ({ state, account, params, body, now }) => {
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    const current = settingOf(state, assignment.id);
    if (current.required === body.required) return { status: 200, body: current };
    const next = { required: body.required, changedAt: now.toISOString() };
    settingsOf(state).set(assignment.id, next);
    return { status: 200, body: next };
  },
  "submission.submit-second.post": (ctx) => {
    if (declarationMissing(ctx)) return { error: "declaration_required" };
    return submit(ctx as never) as never;
  },
  "submission.submit-third.post": (ctx) => submitThird(ctx) as never,
  "submission.submit-fourth.post": (ctx) => {
    const message = normalizeSubmissionMessage((ctx.body as { message?: unknown }).message);
    if (!message.ok) return { error: "invalid" };
    const answer = submitThird(ctx) as {
      status?: number;
      body?: { receipt?: { payload?: { submissionId?: string } } };
    };
    const id = answer.body?.receipt?.payload?.submissionId;
    if (answer.status !== 200 || id === undefined) return answer as never;
    let bound = MESSAGES.get(ctx.state);
    if (bound === undefined) {
      bound = new Map();
      MESSAGES.set(ctx.state, bound);
    }
    if (!bound.has(id)) bound.set(id, message.message);
    return { ...answer, body: { ...answer.body, message: bound.get(id) ?? null } } as never;
  },
};

/** The third major: the declaration gate, the submission, the word range as a warning. */
function submitThird(ctx: SubmitContext): { status?: number; body?: object } | { error: string } {
  if (declarationMissing(ctx)) return { error: "declaration_required" };
  const warnings = unmetWordsOf(ctx);
  const answer = submit(ctx as never) as { status?: number; body?: object };
  if (answer.status !== 200 || warnings.length === 0) return answer;
  return { ...answer, body: { ...answer.body, warnings } };
}

type SubmitContext = {
  readonly state: State;
  readonly account: { readonly id: string } | null;
  readonly body: { readonly documentId: string; readonly revision: number };
};

const ownWorkOf = ({ state, account, body }: SubmitContext) =>
  state.works.find((w) => w.documentId === body.documentId && w.studentId === account?.id);

function declarationMissing(ctx: SubmitContext): boolean {
  const work = ownWorkOf(ctx);
  return (
    work !== undefined &&
    work.submittedAt === null &&
    settingOf(ctx.state, work.assignmentId).required &&
    !declarationConfirmedFor(ctx.state, work)
  );
}

/** The bounds the caller's own work at the submitted revision does not meet; none to check or a text that cannot be read is []. */
function unmetWordsOf(ctx: SubmitContext): ReturnType<typeof unmetWordRange> {
  const work = ownWorkOf(ctx);
  if (work === undefined || work.revision !== ctx.body.revision) return [];
  const assignment = ctx.state.assignments.find((a) => a.id === work.assignmentId);
  if (assignment === undefined) return [];
  const { wordMin, wordMax } = assignment.content;
  if (wordMin === null && wordMax === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(work.document, "base64").toString("utf8"));
  } catch {
    return [];
  }
  const checked = validateVersionedDocument(parsed);
  if (!checked.ok) return [];
  return unmetWordRange(documentWordCount(checked.doc), { wordMin, wordMax });
}
