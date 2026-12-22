// The live defence of a work on the dev fake server (STUDIO-15-SRV). The real
// rules, bounds and refusals are read/act_in_work_defence in PostgreSQL
// (20261223990000). This fake keeps the same channel: a teacher of the work
// opens, asks and closes, its student answers with evidence, both read the
// same steps; a step out of turn or from a stale tab is 409, and every other
// caller gets 404.
import type { Operations } from "../../contracts/index.ts";

import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";
import { submissionChanged } from "./work-rubric-routes.ts";

type Anchor = Operations["student.defence.post"]["body"]["evidence"];
type Kind = "open" | "reply" | "follow_up" | "counter" | "conclude" | "stop";
type Event = {
  readonly documentId: string;
  readonly round: number;
  readonly step: number;
  readonly kind: Kind;
  readonly text: string | null;
  readonly anchor: Anchor | null;
  readonly feedback: string | null;
  readonly authorId: string;
};

const ROUNDS_MAX = 10;
const EVENTS = new WeakMap<State, Event[]>();

const eventsOf = (state: State, documentId: string) => {
  let all = EVENTS.get(state);
  if (all === undefined) EVENTS.set(state, (all = []));
  return { all, work: all.filter((e) => e.documentId === documentId) };
};

/** The rule of act_in_work_defence: is this step the side's turn after what it saw? */
function allowed(work: readonly Event[], kind: Kind, round: number, after: number): boolean {
  const latest = work.at(-1);
  const closed = latest === undefined || latest.kind === "conclude" || latest.kind === "stop";
  if (kind === "open") return after === 0 && closed && round === (latest?.round ?? 0) + 1;
  if (latest === undefined || closed || latest.round !== round || latest.step !== after)
    return false;
  const counter = work.some((e) => e.round === round && e.kind === "counter");
  if (kind === "reply") return ["open", "follow_up", "counter"].includes(latest.kind);
  if (kind === "follow_up") return latest.kind === "reply";
  if (kind === "counter") return latest.kind === "reply" && !counter;
  if (kind === "conclude") return latest.kind === "reply" && counter;
  return true;
}

function act(
  state: State,
  documentId: string,
  authorId: string,
  step: Omit<Event, "documentId" | "authorId" | "step">,
  after: number,
) {
  const { all, work } = eventsOf(state, documentId);
  if (step.round > ROUNDS_MAX) return { error: "invalid_input" } as const;
  if (!allowed(work, step.kind, step.round, after)) return { error: "conflict" } as const;
  all.push({ ...step, documentId, authorId, step: after + 1 });
  return {
    status: 201,
    body: { round: step.round, step: after + 1, revision: work.length + 1 },
  } as const;
}

export const WORK_DEFENCE_HANDLERS: Handlers = {
  "work.defence.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) === null) return { error: "not_found" };
    const events = eventsOf(state, work!.documentId).work;
    const rounds: Operations["work.defence.get"]["success"]["body"]["rounds"][number][] = [];
    for (const e of events) {
      if (rounds.at(-1)?.round !== e.round)
        rounds.push({ round: e.round, state: "open", steps: [] });
      const round = rounds.at(-1)!;
      round.steps.push({
        step: e.step,
        kind: e.kind,
        text: e.text,
        anchor: e.anchor,
        feedback: e.feedback,
        own: e.authorId === account.id,
      });
      round.state = e.kind === "conclude" ? "concluded" : e.kind === "stop" ? "stopped" : "open";
    }
    return { status: 200, body: { revision: events.length, rounds } };
  },
  "teacher.defence.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId)) {
      return { error: "conflict" };
    }
    const text = "question" in body ? body.question : null;
    if (text !== null && text.trim() === "") return { error: "invalid_input" };
    return act(
      state,
      work!.documentId,
      account.id,
      {
        round: body.round,
        kind: body.action,
        text,
        anchor: body.action === "open" ? { ...body.claim } : null,
        feedback: "feedback" in body ? body.feedback : null,
      },
      body.after,
    );
  },
  "student.defence.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "owner") return { error: "not_found" };
    const claim = eventsOf(state, work!.documentId).work.find(
      (e) => e.round === body.round && e.step === 1,
    )?.anchor;
    if (
      body.argument.trim() === "" ||
      body.evidence.startHint >= body.evidence.endHint ||
      (claim && body.evidence.quote.trim() === claim.quote.trim())
    ) {
      return { error: "invalid_input" };
    }
    return act(
      state,
      work!.documentId,
      account.id,
      {
        round: body.round,
        kind: "reply",
        text: body.argument,
        anchor: { ...body.evidence },
        feedback: null,
      },
      body.after,
    );
  },
};
