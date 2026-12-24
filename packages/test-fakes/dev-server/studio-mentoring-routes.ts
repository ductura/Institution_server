// The five channels of mentoring on the dev fake server (STUDIO-13-SRV). The
// real rules, bounds and refusals are the RPCs in PostgreSQL (20261225200000).
// This fake keeps the same channels: preparation for a review, two mentors
// (teachers of the work only), reading notes by aspect (private ones for their
// author alone), agreements with a revision, and guides for a group (the marks
// are the student's own). A step out of turn or from a stale tab is 409, and
// every caller without the relation gets 404.
import type { Operations } from "../../contracts/index.ts";

import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import {
  readerOf,
  teachesCourse,
  type Account,
  type Assignment,
  type State,
  type Work,
} from "./state.ts";

type Anchor = Operations["work.reading-notes.get"]["success"]["body"]["notes"][number]["anchor"];

type Prep = {
  documentId: string;
  round: number;
  step: number;
  kind: "plan" | "reflect" | "extra" | "confirm";
  items: string[] | null;
  text: string | null;
  authorId: string;
};
type Two = {
  documentId: string;
  proposal: number;
  step: number;
  kind: "propose" | "revise" | "return" | "agree";
  text: string | null;
  anchor: Anchor | null;
  authorId: string;
};
type Note = {
  documentId: string;
  id: string;
  aspect: "methodology" | "argument" | "structure" | "literature";
  visibility: "private" | "shared";
  text: string;
  anchor: Anchor;
  authorId: string;
};
type Agreement = {
  documentId: string;
  id: string;
  text: string;
  before: Anchor;
  after: Anchor | null;
  state: "open" | "done" | "dropped";
  revision: number;
};
type Guide = {
  assignmentId: string;
  id: string;
  title: string;
  group: string;
  intro: string;
  steps: string[];
  withdrawn: boolean;
};
type Store = {
  prep: Prep[];
  two: Two[];
  notes: Note[];
  agreements: Agreement[];
  guides: Guide[];
  marks: { guideId: string; studentId: string; step: number }[];
  next: number;
};

// Keyed by the State object, which a reset replaces.
const STORES = new WeakMap<State, Store>();
const storeOf = (state: State): Store => {
  let store = STORES.get(state);
  if (store === undefined) {
    store = { prep: [], two: [], notes: [], agreements: [], guides: [], marks: [], next: 1 };
    STORES.set(state, store);
  }
  return store;
};
/** A made-up id in the shape of a UUID, one per call. */
const newId = (store: Store): string =>
  `00000000-0000-4000-8000-${String(store.next++).padStart(12, "0")}`;

const workOf = (state: State, documentId: string): Work | undefined =>
  state.works.find((w) => w.documentId === documentId);
const assignmentOf = (
  state: State,
  account: Account,
  id: string,
  as: "teacher" | "student",
): Assignment | null => {
  const assignment = state.assignments.find((a) => a.id === id.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  if (assignment === undefined || course === undefined) return null;
  const ok =
    as === "teacher" ? teachesCourse(course, account) : course.studentIds.includes(account.id);
  return ok ? assignment : null;
};

const blank = (text: string | null): boolean => text !== null && text.trim() === "";
const lineBad = (text: string): boolean => blank(text) || /\p{Cc}/u.test(text);

const PREP_ROUNDS_MAX = 10;
const PROPOSALS_MAX = 20;
const RETURNS_MAX = 50;
const NOTES_MAX = 200;
const AGREEMENTS_MAX = 50;
const GUIDES_MAX = 100;

export const STUDIO_MENTORING_HANDLERS: Handlers = {
  "work.prep.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    if (readerOf(state, work, account) === null) return { error: "not_found" };
    const events = storeOf(state).prep.filter((e) => e.documentId === work!.documentId);
    const rounds: Operations["work.prep.get"]["success"]["body"]["rounds"][number][] = [];
    for (const e of events) {
      if (rounds.at(-1)?.round !== e.round)
        rounds.push({ round: e.round, state: "open", steps: [] });
      const round = rounds.at(-1)!;
      round.steps.push({
        step: e.step,
        kind: e.kind,
        items: e.items,
        text: e.text,
        own: e.authorId === account.id,
      });
      round.state = e.kind === "confirm" ? "confirmed" : "open";
    }
    return { status: 200, body: { revision: events.length, rounds } };
  },
  "teacher.prep.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    if (body.round > PREP_ROUNDS_MAX) return { error: "invalid_input" };
    const text = body.action === "plan" ? null : body.text;
    if (blank(text) || (body.action === "plan" && body.items.some(lineBad))) {
      return { error: "invalid_input" };
    }
    return prepStep(state, account, work!, {
      round: body.round,
      after: body.after,
      kind: body.action,
      items: body.action === "plan" ? [...body.items] : null,
      text,
    });
  },
  "student.prep.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    if (readerOf(state, work, account) !== "owner") return { error: "not_found" };
    if (blank(body.reflection)) return { error: "invalid_input" };
    return prepStep(state, account, work!, {
      round: body.round,
      after: body.after,
      kind: "reflect",
      items: null,
      text: body.reflection,
    });
  },
  "teacher.two-mentors.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const events = storeOf(state).two.filter((e) => e.documentId === work!.documentId);
    const mentors: string[] = [];
    for (const e of events) if (!mentors.includes(e.authorId)) mentors.push(e.authorId);
    const proposals: Operations["teacher.two-mentors.get"]["success"]["body"]["proposals"][number][] =
      [];
    for (const e of events) {
      if (proposals.at(-1)?.proposal !== e.proposal) {
        proposals.push({ proposal: e.proposal, state: "open", steps: [] });
      }
      const proposal = proposals.at(-1)!;
      proposal.steps.push({
        step: e.step,
        kind: e.kind,
        text: e.text,
        anchor: e.anchor,
        own: e.authorId === account.id,
        mentor: mentors.indexOf(e.authorId) + 1,
      });
      proposal.state = e.kind === "agree" ? "agreed" : e.kind === "return" ? "returned" : "open";
    }
    return { status: 200, body: { revision: events.length, proposals } };
  },
  "teacher.two-mentors.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const text = body.text;
    if (body.proposal > PROPOSALS_MAX || (body.action !== "agree" && blank(text))) {
      return { error: "invalid_input" };
    }
    const store = storeOf(state);
    const thread = store.two.filter(
      (e) => e.documentId === work!.documentId && e.proposal === body.proposal,
    );
    const last = thread.at(-1);
    const proposer = thread[0]?.authorId;
    let allowed: boolean;
    if (body.action === "propose") {
      const latest = store.two
        .filter((e) => e.documentId === work!.documentId)
        .reduce((max, e) => Math.max(max, e.proposal), 0);
      allowed = body.after === 0 && body.proposal === latest + 1;
    } else {
      allowed =
        last !== undefined &&
        last.step === body.after &&
        last.kind !== "agree" &&
        (body.action === "revise"
          ? last.kind === "return" && account.id === proposer
          : (last.kind === "propose" || last.kind === "revise") && account.id !== proposer);
    }
    if (!allowed) return { error: "conflict" };
    if (
      body.action === "return" &&
      thread.filter((e) => e.kind === "return").length >= RETURNS_MAX
    ) {
      return { error: "invalid_input" };
    }
    store.two.push({
      documentId: work!.documentId,
      proposal: body.proposal,
      step: body.after + 1,
      kind: body.action,
      text,
      anchor: "anchor" in body && body.anchor !== null ? { ...body.anchor } : null,
      authorId: account.id,
    });
    return {
      status: 201,
      body: {
        proposal: body.proposal,
        step: body.after + 1,
        revision: store.two.filter((e) => e.documentId === work!.documentId).length,
      },
    };
  },
  "work.reading-notes.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    const role = readerOf(state, work, account);
    if (role === null) return { error: "not_found" };
    const notes = storeOf(state)
      .notes.filter(
        (n) =>
          n.documentId === work!.documentId &&
          (n.visibility === "shared" || (role === "teacher" && n.authorId === account.id)),
      )
      .map((n) => ({
        id: n.id,
        aspect: n.aspect,
        visibility: n.visibility,
        text: n.text,
        anchor: n.anchor,
        own: n.authorId === account.id,
      }));
    return { status: 200, body: { notes } };
  },
  "teacher.reading-note.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const store = storeOf(state);
    if (body.action === "add") {
      if (blank(body.text) || body.anchor.startHint >= body.anchor.endHint) {
        return { error: "invalid_input" };
      }
      if (store.notes.filter((n) => n.documentId === work!.documentId).length >= NOTES_MAX) {
        return { error: "invalid_input" };
      }
      const id = newId(store);
      store.notes.push({
        documentId: work!.documentId,
        id,
        aspect: body.aspect,
        visibility: body.visibility,
        text: body.text,
        anchor: { ...body.anchor },
        authorId: account.id,
      });
      return { status: 201, body: { id } };
    }
    const note = store.notes.find(
      (n) => n.id === body.id && n.documentId === work!.documentId && n.authorId === account.id,
    );
    if (note === undefined) return { error: "not_found" };
    if (body.action === "visibility") note.visibility = body.visibility;
    else store.notes.splice(store.notes.indexOf(note), 1);
    return { status: 201, body: { id: note.id } };
  },
  "work.agreements.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    if (readerOf(state, work, account) === null) return { error: "not_found" };
    const agreements = storeOf(state)
      .agreements.filter((a) => a.documentId === work!.documentId)
      .map((a) => ({
        id: a.id,
        text: a.text,
        before: a.before,
        after: a.after,
        state: a.state,
        revision: a.revision,
      }));
    return { status: 200, body: { agreements } };
  },
  "teacher.agreement.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const store = storeOf(state);
    if (body.action === "create") {
      if (blank(body.text)) return { error: "invalid_input" };
      // ARH-S9b: a repeat answers with the agreement as it is now, past the limit too.
      const key = requestKeyOf(state, account.id, "teacher.agreement.post", body.requestKey, [
        work!.documentId,
        body.text,
        body.before,
        body.after,
      ]);
      if (key.use === "other") return { error: "conflict" };
      if (key.use === "repeat") {
        const made = store.agreements.find((a) => a.id === key.outcomeId);
        if (made === undefined) return { error: "not_found" };
        return { status: 201, body: { id: made.id, revision: made.revision } };
      }
      if (
        store.agreements.filter((a) => a.documentId === work!.documentId).length >= AGREEMENTS_MAX
      ) {
        return { error: "invalid_input" };
      }
      const id = newId(store);
      key.remember(id);
      store.agreements.push({
        documentId: work!.documentId,
        id,
        text: body.text,
        before: { ...body.before },
        after: body.after === null ? null : { ...body.after },
        state: "open",
        revision: 1,
      });
      return { status: 201, body: { id, revision: 1 } };
    }
    if (body.state === undefined && body.after === undefined) return { error: "invalid_input" };
    const agreement = store.agreements.find(
      (a) => a.id === body.id && a.documentId === work!.documentId,
    );
    if (agreement === undefined) return { error: "not_found" };
    const state2 = body.state ?? agreement.state;
    const changes = state2 !== agreement.state || body.after !== undefined;
    if (agreement.revision !== body.revision || !changes) return { error: "conflict" };
    agreement.state = state2;
    if (body.after !== undefined) agreement.after = { ...body.after };
    agreement.revision += 1;
    return { status: 201, body: { id: agreement.id, revision: agreement.revision } };
  },
  "student.agreement.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = workOf(state, params.documentId);
    if (readerOf(state, work, account) !== "owner") return { error: "not_found" };
    const agreement = storeOf(state).agreements.find(
      (a) => a.id === body.id && a.documentId === work!.documentId,
    );
    if (agreement === undefined) return { error: "not_found" };
    if (agreement.revision !== body.revision || agreement.state !== "open") {
      return { error: "conflict" };
    }
    agreement.state = "done";
    agreement.revision += 1;
    return { status: 201, body: { id: agreement.id, revision: agreement.revision } };
  },
  "teacher.group-guides.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    const guides = storeOf(state)
      .guides.filter((g) => g.assignmentId === assignment.id)
      .map((g) => ({
        id: g.id,
        title: g.title,
        group: g.group,
        intro: g.intro,
        steps: g.steps,
        withdrawn: g.withdrawn,
      }));
    return { status: 200, body: { guides } };
  },
  "teacher.group-guides.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    const store = storeOf(state);
    if (body.action === "withdraw") {
      const guide = store.guides.find((g) => g.id === body.id && g.assignmentId === assignment.id);
      if (guide === undefined) return { error: "not_found" };
      if (guide.withdrawn) return { error: "conflict" };
      guide.withdrawn = true;
      return { status: 201, body: { id: guide.id } };
    }
    if (
      lineBad(body.title) ||
      lineBad(body.group) ||
      /@|\d{6}/u.test(body.group) ||
      blank(body.intro) ||
      body.steps.some(lineBad)
    ) {
      return { error: "invalid_input" };
    }
    const key = requestKeyOf(state, account.id, "teacher.group-guides.post", body.requestKey, [
      assignment.id,
      body.title,
      body.group,
      body.intro,
      body.steps,
    ]);
    if (key.use === "other") return { error: "conflict" };
    if (key.use === "repeat") return { status: 201, body: { id: key.outcomeId! } };
    if (store.guides.filter((g) => g.assignmentId === assignment.id).length >= GUIDES_MAX) {
      return { error: "invalid_input" };
    }
    const id = newId(store);
    key.remember(id);
    store.guides.push({
      assignmentId: assignment.id,
      id,
      title: body.title,
      group: body.group,
      intro: body.intro,
      steps: [...body.steps],
      withdrawn: false,
    });
    return { status: 201, body: { id } };
  },
  "student.group-guides.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "student");
    if (assignment === null) return { error: "not_found" };
    const store = storeOf(state);
    const guides = store.guides
      .filter((g) => g.assignmentId === assignment.id && !g.withdrawn)
      .map((g) => ({
        id: g.id,
        title: g.title,
        group: g.group,
        intro: g.intro,
        steps: g.steps,
        done: marked(store, g.id, account.id),
      }));
    return { status: 200, body: { guides } };
  },
  "student.group-guide-step.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "student");
    if (assignment === null) return { error: "not_found" };
    const store = storeOf(state);
    const guide = store.guides.find(
      (g) =>
        g.id === params.guideId.toLowerCase() && g.assignmentId === assignment.id && !g.withdrawn,
    );
    if (guide === undefined) return { error: "not_found" };
    if (body.step > guide.steps.length) return { error: "invalid_input" };
    const at = store.marks.findIndex(
      (m) => m.guideId === guide.id && m.studentId === account.id && m.step === body.step,
    );
    if (body.done && at < 0)
      store.marks.push({ guideId: guide.id, studentId: account.id, step: body.step });
    if (!body.done && at >= 0) store.marks.splice(at, 1);
    return { status: 201, body: { done: marked(store, guide.id, account.id) } };
  },
};

const marked = (store: Store, guideId: string, studentId: string): number[] =>
  store.marks
    .filter((m) => m.guideId === guideId && m.studentId === studentId)
    .map((m) => m.step)
    .sort((a, b) => a - b);

/** The rule of act_in_work_prep: is this step the side's turn after what it saw? */
function prepStep(
  state: State,
  account: Account,
  work: Work,
  step: {
    round: number;
    after: number;
    kind: Prep["kind"];
    items: string[] | null;
    text: string | null;
  },
) {
  const store = storeOf(state);
  const events = store.prep.filter((e) => e.documentId === work.documentId);
  const latest = events.at(-1);
  const closed = latest === undefined || latest.kind === "confirm";
  let allowed: boolean;
  if (step.kind === "plan") {
    allowed = step.after === 0 && closed && step.round === (latest?.round ?? 0) + 1;
  } else {
    allowed =
      latest !== undefined &&
      !closed &&
      latest.round === step.round &&
      latest.step === step.after &&
      (step.kind === "reflect"
        ? latest.kind === "plan" || latest.kind === "extra"
        : step.kind === "extra"
          ? latest.kind === "plan" || latest.kind === "reflect"
          : true);
  }
  if (!allowed) return { error: "conflict" } as const;
  // The last step of a round is kept for the confirmation.
  if (step.kind !== "confirm" && step.after >= 29) return { error: "invalid_input" } as const;
  store.prep.push({
    documentId: work.documentId,
    round: step.round,
    step: step.after + 1,
    kind: step.kind,
    items: step.items,
    text: step.text,
    authorId: account.id,
  });
  return {
    status: 201,
    body: { round: step.round, step: step.after + 1, revision: events.length + 1 },
  } as const;
}
