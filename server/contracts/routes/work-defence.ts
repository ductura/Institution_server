import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { CommentText, TextAnchor, WorkId } from "./comments.ts";
import { ExpectedShownSubmissionId, MUTATION_GUARD } from "./shared.ts";

// STUDIO-15-SRV (Ductus#2074, package "Ductura Studio 60", LAB-EDITOR
// c.7663626718, functions 55, 56 and 57 "Obrana uživo"): the live defence of a
// work as one confirmed channel between its teachers and its student, over the
// RPCs of 20261223990000 (server/database/work-defence). A teacher of the work
// opens a round with a question on a claim (55); the student answers with an
// explanation and hands in another exact span of the work as evidence (56); a
// teacher asks a follow-up question or for the opposite stance, then concludes
// the round (only after the opposite stance was answered) or stops it at any
// time, each with optional feedback (57). Both sides read the same steps, in
// order; no person is named (own marks the caller's steps) and no time is
// given. Each write names the round and the last step its author saw, so a
// second tab or the other side's step in the meantime is a 409, never an
// overwrite: a tab polls the read and compares the revision. Identity,
// institution and role are never in a body; the RPCs take them from the
// session and the relation (C-23). Nothing of the work, its revisions or its
// hash chain changes, and no number, grade or ranking comes from a defence.

/** At most this many rounds of one work (422 above it). */
export const DEFENCE_ROUNDS_MAX = 10;
/** At most this many steps of one round; the last two only close it (422). */
export const DEFENCE_STEPS_MAX = 30;

const Round = Type.Integer({ minimum: 1, maximum: DEFENCE_ROUNDS_MAX });
const After = Type.Integer({ minimum: 0, maximum: DEFENCE_STEPS_MAX - 1 });
const Step = Type.Integer({ minimum: 1, maximum: DEFENCE_STEPS_MAX });
const Revision = Type.Integer({ minimum: 0, maximum: DEFENCE_ROUNDS_MAX * DEFENCE_STEPS_MAX });
const Feedback = Type.Union([CommentText, Type.Null()]);
const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** One step of a round as both sides read it. */
const DefenceStep = closed({
  step: Step,
  kind: literals(["open", "reply", "follow_up", "counter", "conclude", "stop"]),
  /** The question (open, follow_up, counter) or the explanation (reply); null for a close. */
  text: Type.Union([CommentText, Type.Null()]),
  /** The claim (open) or the evidence (reply): the exact span in the work; null otherwise. */
  anchor: Type.Union([TextAnchor, Type.Null()]),
  /** The teacher's feedback on the answer before (follow_up, counter, conclude, stop). */
  feedback: Feedback,
  /** True for the caller's own step. */
  own: Type.Boolean(),
});

const DefenceRound = closed({
  round: Round,
  state: literals(["open", "concluded", "stopped"]),
  steps: Type.Array(DefenceStep, { minItems: 1, maxItems: DEFENCE_STEPS_MAX }),
});

const Written = closed({ round: Round, step: Step, revision: Revision });

const WRITE_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(404, "not_found"),
  error(409, "conflict"),
  error(503, "unavailable"),
];

export const workDefenceGet = defineRoute({
  id: "work.defence.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/defence",
  inventory: "app/api/works/[documentId]/defence/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The live defence of a work: its rounds, oldest first, each with its steps in order and its state (open, concluded or stopped), and the revision of the channel (the number of steps of the work; a tab polls and compares it). The student of the work and its teachers read the same steps; own marks the caller's, no other person is named and no time is given. Everyone else gets the same 404 as for a work that is not there (C-23). Reading writes nothing in the access log.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the rounds of the defence, possibly none",
      body: closed({
        revision: Revision,
        rounds: Type.Array(DefenceRound, { maxItems: DEFENCE_ROUNDS_MAX }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

const seen = { round: Round, after: After };
/** A step of a teacher may also name the submission it was made for (ARH-C1). */
const shown = { ...seen, expectedSubmissionId: ExpectedShownSubmissionId };

export const teacherDefencePost = defineRoute({
  id: "teacher.defence.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/defence",
  inventory: "app/api/teacher/works/[documentId]/defence/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the work takes a step of the live defence. open: {round (the next one), after 0, question, claim} starts a round on a span of the work once the last one is closed. follow_up or counter: {round, after, question, feedback} asks again or for the opposite stance (once per round), after the student's answer. conclude: {round, after, feedback} closes the round after the opposite stance was answered; stop: {round, after, feedback} closes it at any time. after is the last step the caller saw: anything else, or a step that is not the teacher's turn, is 409 and changes nothing. Text as a comment's (1 to 2000 characters, NFC, no control character but newline and tab, no bidi control), feedback null or the same; at most 10 rounds of a work and 30 steps of a round, the last two only to close it (422). At most 8 KiB, sent as application/json. Only a teacher of the work may; every other caller gets 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: Type.Union([
      closed({ action: Type.Literal("open"), ...shown, question: CommentText, claim: TextAnchor }),
      closed({
        action: literals(["follow_up", "counter"]),
        ...shown,
        question: CommentText,
        feedback: Feedback,
      }),
      closed({ action: literals(["conclude", "stop"]), ...shown, feedback: Feedback }),
    ]),
  },
  responses: [{ status: 201, description: "the step written", body: Written }],
  errors: WRITE_ERRORS,
});

export const studentDefencePost = defineRoute({
  id: "student.defence.post",
  method: "POST",
  path: "/api/v1/student/works/{documentId}/defence",
  inventory: "app/api/student/works/[documentId]/defence/route.ts",
  access: "student_owner",
  summary:
    "The student of the work answers the last question of the open round: {round, after, argument, evidence}, the explanation as a comment's text and the evidence a text anchor of the exact span in the work it rests on, never the claim itself nor its words elsewhere (422). One answer per question; after is the last step the caller saw: anything else, a closed round or a question already answered is 409 and changes nothing. At most 8 KiB, sent as application/json. Only the student of the work (a current member of its team) may; every other caller gets 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({ ...seen, argument: CommentText, evidence: TextAnchor }),
  },
  responses: [{ status: 201, description: "the answer written", body: Written }],
  errors: WRITE_ERRORS,
});

export const workDefenceRoutes = [workDefenceGet, teacherDefencePost, studentDefencePost] as const;
