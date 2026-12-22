// In-memory counterpart of 20261223960000_studio_assessment.sql (STUDIO-09-SRV).
// The author or a teacher of the work answers once; the other answer stays
// sealed until the caller has committed its own.
import { randomUUID } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";
import { taughtWork } from "./teacher-routes.ts";

type Item = Operations["work.studio-assessments.get"]["success"]["body"]["items"][number];
type Answer = NonNullable<Item["own"]>;
type Round = Pick<Item, "id" | "kind" | "nodeId" | "topic"> & {
  teacher: string;
  student: Answer | null;
  teaching: Answer | null;
};
type Command =
  | { op: "open"; kind: Item["kind"]; nodeId: string; topic: string; requestKey?: string }
  | { op: "answer"; id: string; level?: Answer["level"]; note: string }
  | { op: "withdraw"; id: string };

const storage = new WeakMap<State, Map<string, Round[]>>();
const LIMIT = 100;

function context(state: State, account: Account, documentId: string) {
  const work = state.works.find((w) => w.documentId === documentId);
  if (!work) return;
  const assignment = state.assignments.find((a) => a.id === work.assignmentId);
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  if (!course) return;
  const student = account.id === work.studentId;
  if (student) {
    if (!account.roles.includes("student") || !course.studentIds.includes(account.id)) return;
  } else if (!taughtWork(state, account, documentId)) return;
  if (!storage.has(state)) storage.set(state, new Map());
  const byWork = storage.get(state)!;
  if (!byWork.has(documentId)) byWork.set(documentId, []);
  const rounds = byWork.get(documentId)!;
  const mine = (r: Round) => student || r.teacher === account.id;
  return { student, rounds, mine };
}

export const STUDIO_ASSESSMENT_HANDLERS: Handlers = {
  "work.studio-assessments.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const scope = context(state, account, params.documentId);
    if (!scope) return { error: "not_found" };
    const items = scope.rounds
      .filter(scope.mine)
      .map(({ id, kind, nodeId, topic, student, teaching }): Item => {
        const own = scope.student ? student : teaching;
        const other = scope.student ? teaching : student;
        return { id, kind, nodeId, topic, own, other: own && other, otherAnswered: other !== null };
      });
    return { status: 200, body: { items } };
  },
  "work.studio-assessments.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const scope = context(state, account, params.documentId);
    if (!scope) return { error: "not_found" };
    const command = body as Command;
    if (command.op !== "answer" && scope.student) return { error: "not_found" };
    if (command.op === "open") {
      const { kind, nodeId, topic, requestKey } = command;
      const key = requestKeyOf(state, account.id, "work.studio-assessments.post", requestKey, [
        params.documentId,
        kind,
        nodeId,
        topic,
      ]);
      if (key.use === "other") return { error: "conflict" };
      if (key.use === "repeat") return { status: 200, body: { saved: true } };
      if (scope.rounds.length >= LIMIT) return { error: "conflict" };
      scope.rounds.unshift({
        id: randomUUID(),
        kind,
        nodeId,
        topic,
        teacher: account.id,
        student: null,
        teaching: null,
      });
      key.remember();
      return { status: 200, body: { saved: true } };
    }
    const round = scope.rounds.find((r) => r.id === command.id && scope.mine(r));
    if (!round) return { error: "conflict" };
    if (command.op === "withdraw") {
      if (round.student) return { error: "conflict" };
      scope.rounds.splice(scope.rounds.indexOf(round), 1);
      return { status: 200, body: { saved: true } };
    }
    if ((round.kind === "understanding") === (command.level !== undefined)) {
      return { error: "invalid_input" };
    }
    const answer = { level: command.level ?? null, note: command.note };
    if (scope.student ? round.student : round.teaching) return { error: "conflict" };
    if (scope.student) round.student = answer;
    else round.teaching = answer;
    return { status: 200, body: { saved: true } };
  },
};
