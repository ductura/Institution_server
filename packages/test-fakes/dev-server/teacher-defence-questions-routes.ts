// The mentor's own questions for the defence of a work on the dev fake server
// (SRV-PREDANO-2). The real rules, the 100 bound and the refusals are
// create/list_defence_questions in PostgreSQL (20261223540000). This fake keeps
// the same separation: a question is its author's alone, only a teacher of the
// work writes and lists, and every other caller (the student too) gets 404.
import type { Operations } from "../../contracts/index.ts";

import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";

/** The bound of create_defence_question (and maxItems of the listing). */
const DEFENCE_QUESTIONS_MAX = 100;

type Question = {
  readonly id: string;
  readonly text: string;
  readonly anchor: Operations["teacher.defence-questions.post"]["body"]["anchor"];
  readonly createdAt: string;
  readonly authorId: string;
  readonly documentId: string;
};

const QUESTIONS = new WeakMap<State, Question[]>();
const COUNTERS = new WeakMap<State, number>();

const questionsOf = (state: State) => {
  let all = QUESTIONS.get(state);
  if (all === undefined) QUESTIONS.set(state, (all = []));
  return all;
};

/** Fixed and in order, so a scenario can address what an earlier step wrote. */
function nextId(state: State): string {
  const n = (COUNTERS.get(state) ?? 0) + 1;
  COUNTERS.set(state, n);
  return `d1400000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

export const TEACHER_DEFENCE_QUESTIONS_HANDLERS: Handlers = {
  "teacher.defence-questions.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const questions = questionsOf(state)
      .filter((q) => q.authorId === account.id && q.documentId === params.documentId)
      .map(({ id, text, anchor, createdAt }) => ({ id, text, anchor, createdAt }));
    return { status: 200, body: { questions } };
  },
  "teacher.defence-questions.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    if (body.text.trim() === "") return { error: "invalid_input" };
    const key = requestKeyOf(state, account.id, "teacher.defence-questions.post", body.requestKey, [
      work!.documentId,
      body.text,
      body.anchor,
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    const questions = questionsOf(state);
    const kept = questions.find(({ id }) => id === key.outcomeId);
    if (kept !== undefined) {
      return { status: 201, body: { id: kept.id, createdAt: kept.createdAt } };
    }
    const own = questions.filter(
      (q) => q.authorId === account.id && q.documentId === work!.documentId,
    );
    if (own.length >= DEFENCE_QUESTIONS_MAX) {
      return { error: "invalid_input" };
    }
    const question: Question = {
      id: nextId(state),
      text: body.text,
      anchor: body.anchor === null ? null : { ...body.anchor },
      createdAt: now.toISOString(),
      authorId: account.id,
      documentId: work!.documentId,
    };
    questions.push(question);
    key.remember(question.id);
    return { status: 201, body: { id: question.id, createdAt: question.createdAt } };
  },
};
