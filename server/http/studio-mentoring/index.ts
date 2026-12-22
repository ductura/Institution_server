// STUDIO-13-SRV ("Ductura Studio 60" functions 20, 25, 39, 40 and 42
// "Mentorstvo"): the HTTP edge of five small channels of mentoring, over the
// port of server/database/studio-mentoring. The edge only, as work-defence/: a
// live session cookie (401), the id of the path decoded once (one that is not an
// id is the same 404 as another's work or assignment, C-23), for a POST the
// media type, the bounded body, its shape and the text rule, then the port. The
// RPCs decide who may and whose turn it is: a refusal of the relation is 404 (a
// student on the two mentors, a teacher on the marks of a guide, a stranger
// everywhere), a step out of turn, a stale revision or a state that does not
// allow it is 409 and changes nothing. A reading the contract does not allow is
// 503, never sent half-checked; a throw is 503 and reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  studentAgreementPost,
  studentGroupGuideStepPost,
  studentGroupGuidesGet,
  studentPrepPost,
  teacherAgreementPost,
  teacherGroupGuidesGet,
  teacherGroupGuidesPost,
  teacherPrepPost,
  teacherReadingNotePost,
  teacherTwoMentorsGet,
  teacherTwoMentorsPost,
  workAgreementsGet,
  workIdFromPath,
  workPrepGet,
  workReadingNotesGet,
} from "../../contracts/index.ts";
import {
  createStudioMentoring,
  type PrepEvent,
  type StudioMentoring,
  type TwoMentorEvent,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;

type Status = "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
type Anchor = Record<string, unknown>;
type Contract = { id: string; request: { maxBodyBytes?: number; body?: unknown } };

/** Answers a closed refusal of the port with its status and problem code. */
function refusalOf(response: ServerResponse, status: Status): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "conflict") return sendProblem(response, 409, "conflict");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  return sendProblem(response, 503, "unavailable");
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** NFC, no control character but newline and tab, no bidi control: the server's side of a text. */
const wellFormed = (text: string) =>
  text === text.normalize("NFC") &&
  !/\p{Cc}/u.test(text.replace(/[\n\t]/gu, "")) &&
  !BIDI.test(text);

/** PostgreSQL's text and jsonb refuse U+0000 before the database could judge it: it is input outside the contract. */
function hasNul(value: unknown): boolean {
  if (typeof value === "string") return value.includes("\u0000");
  if (Array.isArray(value)) return value.some(hasNul);
  if (value !== null && typeof value === "object") return Object.values(value).some(hasNul);
  return false;
}

/** The text fields of a body (a string or a list of strings) all pass the text rule. */
function textsAreWellFormed(body: unknown, fields: readonly string[]): boolean {
  if (hasNul(body)) return false;
  const record = body as Record<string, unknown>;
  return fields.every((field) => {
    const value = record[field];
    if (typeof value === "string") return wellFormed(value);
    if (Array.isArray(value)) return value.every((v) => typeof v !== "string" || wellFormed(v));
    return true;
  });
}

type Session = { token: string };
type WorkScope = Session & { documentId: string };
type AssignmentScope = Session & { assignmentId: string };

function sessionOf(
  request: IncomingMessage,
  response: ServerResponse,
  mutation: boolean,
): Session | null {
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) {
    (mutation ? refuse : sendProblem)(response, 401, "unauthorized");
    return null;
  }
  return { token };
}

/** The session and the work of a route, or the answer sent and null. */
function workScope(
  request: IncomingMessage,
  response: ServerResponse,
  params: Record<string, string> | undefined,
  mutation: boolean,
): WorkScope | null {
  const session = sessionOf(request, response, mutation);
  if (session === null) return null;
  const documentId = workIdFromPath(params?.documentId ?? "");
  if (documentId === null || !isWorkId(documentId)) {
    (mutation ? refuse : sendProblem)(response, 404, "not_found");
    return null;
  }
  return { ...session, documentId };
}

/** The session and the assignment (and guide, if the route has one) of a route, or the answer sent and null. */
function assignmentScope(
  request: IncomingMessage,
  response: ServerResponse,
  params: Record<string, string> | undefined,
  mutation: boolean,
  withGuide = false,
): (AssignmentScope & { guideId: string }) | null {
  const session = sessionOf(request, response, mutation);
  if (session === null) return null;
  const assignmentId = params?.assignmentId ?? "";
  const guideId = withGuide ? (params?.guideId ?? "") : "";
  if (!UUID.test(assignmentId) || (withGuide && !UUID.test(guideId))) {
    (mutation ? refuse : sendProblem)(response, 404, "not_found");
    return null;
  }
  return { ...session, assignmentId, guideId };
}

/** The body of a POST checked against its contract, or the answer sent and null. */
async function readBody(
  request: IncomingMessage,
  response: ServerResponse,
  contract: Contract,
  fields: readonly string[],
): Promise<unknown> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return null;
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return null;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return null;
  }
  if (
    !Value.Check(contract.request.body as never, json.value) ||
    !textsAreWellFormed(json.value, fields)
  ) {
    sendProblem(response, 422, "invalid_input");
    return null;
  }
  return json.value;
}

/** The body of a read as its contract's 200 shape, checked before it is sent. */
const readBodyOf = (contract: { responses: readonly { status: number; body?: unknown }[] }) =>
  contract.responses.find((response) => response.status === 200)!.body as never;
const PREP_READ = readBodyOf(workPrepGet);
const TWO_READ = readBodyOf(teacherTwoMentorsGet);
const NOTES_READ = readBodyOf(workReadingNotesGet);
const AGREEMENTS_READ = readBodyOf(workAgreementsGet);
const GUIDES_TEACHER_READ = readBodyOf(teacherGroupGuidesGet);
const GUIDES_STUDENT_READ = readBodyOf(studentGroupGuidesGet);

/** The steps of the preparation as the contract's rounds, oldest first. */
export function prepRoundsOf(events: readonly PrepEvent[]) {
  const rounds: { round: number; state: string; steps: object[] }[] = [];
  for (const event of events) {
    let round = rounds.at(-1);
    if (round?.round !== event.round) {
      round = { round: event.round, state: "open", steps: [] };
      rounds.push(round);
    }
    round.steps.push({
      step: event.step,
      kind: event.kind,
      items: event.items,
      text: event.body,
      own: event.own,
    });
    round.state = event.kind === "confirm" ? "confirmed" : "open";
  }
  return { revision: events.length, rounds };
}

/** The steps of the two mentors as the contract's proposals, oldest first. */
export function proposalsOf(events: readonly TwoMentorEvent[]) {
  const proposals: { proposal: number; state: string; steps: object[] }[] = [];
  for (const event of events) {
    let proposal = proposals.at(-1);
    if (proposal?.proposal !== event.proposal) {
      proposal = { proposal: event.proposal, state: "open", steps: [] };
      proposals.push(proposal);
    }
    proposal.steps.push({
      step: event.step,
      kind: event.kind,
      text: event.body,
      anchor: event.anchor,
      own: event.own,
      mentor: event.mentor,
    });
    proposal.state =
      event.kind === "agree" ? "agreed" : event.kind === "return" ? "returned" : "open";
  }
  return { revision: events.length, proposals };
}

type PrepBody =
  | { action: "plan"; round: number; after: number; items: string[] }
  | { action: "extra"; round: number; after: number; text: string }
  | { action: "confirm"; round: number; after: number; text: string | null };
type TwoBody =
  | {
      action: "propose" | "revise";
      proposal: number;
      after: number;
      text: string;
      anchor: Anchor | null;
    }
  | { action: "return"; proposal: number; after: number; text: string }
  | { action: "agree"; proposal: number; after: number; text: string | null };
type NoteBody =
  | {
      action: "add";
      aspect: "methodology" | "argument" | "structure" | "literature";
      visibility: "private" | "shared";
      text: string;
      anchor: Anchor;
    }
  | { action: "visibility"; id: string; visibility: "private" | "shared" }
  | { action: "withdraw"; id: string };
type AgreementBody =
  | {
      action: "create";
      text: string;
      before: Anchor;
      after: Anchor | null;
      requestKey?: string;
    }
  | {
      action: "update";
      id: string;
      revision: number;
      state?: "open" | "done" | "dropped";
      after?: Anchor;
    };
type GuideBody =
  | {
      action: "publish";
      title: string;
      group: string;
      intro: string;
      steps: string[];
      requestKey?: string;
    }
  | { action: "withdraw"; id: string };

export function createStudioMentoringRoutes(port: StudioMentoring): Route[] {
  /** A read: the session, the port, the shape of the contract. */
  function reader<Scope extends Session>(
    contract: { id: string },
    scopeOf: (
      request: IncomingMessage,
      response: ServerResponse,
      params: Record<string, string> | undefined,
    ) => Scope | null,
    shape: unknown,
    call: (scope: Scope) => Promise<{ status: string } & Record<string, unknown>>,
    body: (answer: never) => unknown,
  ) {
    return async (
      request: IncomingMessage,
      response: ServerResponse,
      params: Record<string, string> | undefined,
    ) => {
      const scope = scopeOf(request, response, params);
      if (scope === null) return;
      try {
        const answer = await call(scope);
        if (answer.status !== "ok") return refusalOf(response, answer.status as Status);
        const sent = body(answer as never);
        // A stored row the contract does not allow is never sent half-checked.
        if (!Value.Check(shape as never, sent)) {
          return unavailable(response, contract.id, new Error("invalid reading"));
        }
        return sendJson(response, 200, sent);
      } catch (error) {
        return unavailable(response, contract.id, error);
      }
    };
  }

  /** A write: the session, the body, the port; a written answer is 201 with `shape`. */
  function writer<Scope extends Session, Body>(
    contract: Contract,
    scopeOf: (
      request: IncomingMessage,
      response: ServerResponse,
      params: Record<string, string> | undefined,
    ) => Scope | null,
    fields: readonly string[],
    call: (scope: Scope, body: Body) => Promise<{ status: string } & Record<string, unknown>>,
    shape: (answer: never) => unknown,
  ) {
    return async (
      request: IncomingMessage,
      response: ServerResponse,
      params: Record<string, string> | undefined,
    ) => {
      const scope = scopeOf(request, response, params);
      if (scope === null) return;
      const body = (await readBody(request, response, contract, fields)) as Body | null;
      if (body === null) return;
      try {
        const answer = await call(scope, body);
        if (answer.status !== "written") return refusalOf(response, answer.status as Status);
        return sendJson(response, 201, shape(answer as never));
      } catch (error) {
        return unavailable(response, contract.id, error);
      }
    };
  }

  const work =
    (mutation: boolean) => (r: IncomingMessage, s: ServerResponse, p?: Record<string, string>) =>
      workScope(r, s, p, mutation);
  const assignment =
    (mutation: boolean, withGuide = false) =>
    (r: IncomingMessage, s: ServerResponse, p?: Record<string, string>) =>
      assignmentScope(r, s, p, mutation, withGuide);

  return [
    {
      contract: workPrepGet,
      handle: reader(
        workPrepGet,
        work(false),
        PREP_READ,
        (scope) => port.prep.read(scope.token, scope.documentId),
        (answer: { events: readonly PrepEvent[] }) => prepRoundsOf(answer.events),
      ),
    },
    {
      contract: teacherPrepPost,
      handle: writer<WorkScope, PrepBody>(
        teacherPrepPost,
        work(true),
        ["text", "items"],
        (scope, body) =>
          port.prep.act(scope.token, scope.documentId, {
            round: body.round,
            after: body.after,
            kind: body.action,
            items: body.action === "plan" ? body.items : null,
            body: body.action === "plan" ? null : body.text,
          }),
        (a: { round: number; step: number; revision: number }) => ({
          round: a.round,
          step: a.step,
          revision: a.revision,
        }),
      ),
    },
    {
      contract: studentPrepPost,
      handle: writer<WorkScope, { round: number; after: number; reflection: string }>(
        studentPrepPost,
        work(true),
        ["reflection"],
        (scope, body) =>
          port.prep.act(scope.token, scope.documentId, {
            round: body.round,
            after: body.after,
            kind: "reflect",
            items: null,
            body: body.reflection,
          }),
        (a: { round: number; step: number; revision: number }) => ({
          round: a.round,
          step: a.step,
          revision: a.revision,
        }),
      ),
    },
    {
      contract: teacherTwoMentorsGet,
      handle: reader(
        teacherTwoMentorsGet,
        work(false),
        TWO_READ,
        (scope) => port.twoMentors.read(scope.token, scope.documentId),
        (answer: { events: readonly TwoMentorEvent[] }) => proposalsOf(answer.events),
      ),
    },
    {
      contract: teacherTwoMentorsPost,
      handle: writer<WorkScope, TwoBody>(
        teacherTwoMentorsPost,
        work(true),
        ["text"],
        (scope, body) =>
          port.twoMentors.act(scope.token, scope.documentId, {
            proposal: body.proposal,
            after: body.after,
            kind: body.action,
            body: body.text,
            anchor: "anchor" in body ? body.anchor : null,
          }),
        (a: { proposal: number; step: number; revision: number }) => ({
          proposal: a.proposal,
          step: a.step,
          revision: a.revision,
        }),
      ),
    },
    {
      contract: workReadingNotesGet,
      handle: reader(
        workReadingNotesGet,
        work(false),
        NOTES_READ,
        (scope) => port.readingNotes.list(scope.token, scope.documentId),
        (answer: { notes: readonly Record<string, unknown>[] }) => ({
          notes: answer.notes.map((n) => ({
            id: n.id,
            aspect: n.aspect,
            visibility: n.visibility,
            text: n.body,
            anchor: n.anchor,
            own: n.own,
          })),
        }),
      ),
    },
    {
      contract: teacherReadingNotePost,
      handle: writer<WorkScope, NoteBody>(
        teacherReadingNotePost,
        work(true),
        ["text"],
        (scope, body) => {
          if (body.action === "add") {
            return port.readingNotes.add(scope.token, scope.documentId, {
              aspect: body.aspect,
              visibility: body.visibility,
              body: body.text,
              anchor: body.anchor,
            });
          }
          if (body.action === "visibility") {
            return port.readingNotes.setVisibility(
              scope.token,
              scope.documentId,
              body.id,
              body.visibility,
            );
          }
          return port.readingNotes.withdraw(scope.token, scope.documentId, body.id);
        },
        (a: { id: string }) => ({ id: a.id }),
      ),
    },
    {
      contract: workAgreementsGet,
      handle: reader(
        workAgreementsGet,
        work(false),
        AGREEMENTS_READ,
        (scope) => port.agreements.list(scope.token, scope.documentId),
        (answer: { agreements: readonly Record<string, unknown>[] }) => ({
          agreements: answer.agreements.map((a) => ({
            id: a.id,
            text: a.body,
            before: a.before,
            after: a.after,
            state: a.state,
            revision: a.revision,
          })),
        }),
      ),
    },
    {
      contract: teacherAgreementPost,
      handle: writer<WorkScope, AgreementBody>(
        teacherAgreementPost,
        work(true),
        ["text"],
        (scope, body) =>
          body.action === "create"
            ? port.agreements.create(scope.token, scope.documentId, {
                body: body.text,
                before: body.before,
                after: body.after,
                requestKey: body.requestKey?.toLowerCase(),
              })
            : port.agreements.update(scope.token, scope.documentId, body.id, body.revision, {
                state: body.state ?? null,
                after: body.after ?? null,
              }),
        (a: { id: string; revision: number }) => ({ id: a.id, revision: a.revision }),
      ),
    },
    {
      contract: studentAgreementPost,
      handle: writer<WorkScope, { id: string; revision: number }>(
        studentAgreementPost,
        work(true),
        [],
        (scope, body) =>
          port.agreements.complete(scope.token, scope.documentId, body.id, body.revision),
        (a: { id: string; revision: number }) => ({ id: a.id, revision: a.revision }),
      ),
    },
    {
      contract: teacherGroupGuidesGet,
      handle: reader(
        teacherGroupGuidesGet,
        assignment(false),
        GUIDES_TEACHER_READ,
        (scope) => port.groupGuides.listForTeacher(scope.token, scope.assignmentId),
        (answer: { guides: readonly Record<string, unknown>[] }) => ({
          guides: answer.guides.map((g) => ({
            id: g.id,
            title: g.title,
            group: g.group,
            intro: g.intro,
            steps: g.steps,
            withdrawn: g.withdrawn,
          })),
        }),
      ),
    },
    {
      contract: teacherGroupGuidesPost,
      handle: writer<AssignmentScope, GuideBody>(
        teacherGroupGuidesPost,
        assignment(true),
        ["title", "group", "intro", "steps"],
        (scope, body) =>
          body.action === "publish"
            ? port.groupGuides.publish(scope.token, scope.assignmentId, {
                title: body.title,
                group: body.group,
                intro: body.intro,
                steps: body.steps,
                requestKey: body.requestKey?.toLowerCase(),
              })
            : port.groupGuides.withdraw(scope.token, scope.assignmentId, body.id),
        (a: { id: string }) => ({ id: a.id }),
      ),
    },
    {
      contract: studentGroupGuidesGet,
      handle: reader(
        studentGroupGuidesGet,
        assignment(false),
        GUIDES_STUDENT_READ,
        (scope) => port.groupGuides.listForStudent(scope.token, scope.assignmentId),
        (answer: { guides: readonly Record<string, unknown>[] }) => ({
          guides: answer.guides.map((g) => ({
            id: g.id,
            title: g.title,
            group: g.group,
            intro: g.intro,
            steps: g.steps,
            done: g.done,
          })),
        }),
      ),
    },
    {
      contract: studentGroupGuideStepPost,
      handle: writer<AssignmentScope & { guideId: string }, { step: number; done: boolean }>(
        studentGroupGuideStepPost,
        assignment(true, true),
        [],
        (scope, body) =>
          port.groupGuides.markStep(
            scope.token,
            scope.assignmentId,
            scope.guideId,
            body.step,
            body.done,
          ),
        (a: { done: readonly number[] }) => ({ done: a.done }),
      ),
    },
  ];
}

/** The routes over main's application withActor. */
export function createStudioMentoringRoutesFor(main: { withActor: WithActor }): Route[] {
  return createStudioMentoringRoutes(createStudioMentoring(main.withActor));
}
