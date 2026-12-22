import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { CommentText, Id, TextAnchor, WorkId } from "./comments.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { RequestKeyWithConflict } from "./request-key.ts";

// STUDIO-13-SRV (package "Ductura Studio 60", functions 20, 25, 39, 40 and 42
// "Mentorstvo"): five small channels of mentoring over the RPCs of
// 20261225200000 (server/database/studio-mentoring). Work routes decide through
// the relation of the caller to the work (collaboration.actor_role), assignment
// routes through the relation to the assignment; identity, institution and role
// are never in a body. Every caller without the relation, a work or assignment
// that is not there and another institution get the same 404 (C-23). A write
// that names what its author saw (round and last step, or the revision of a
// row) and finds something else is a 409 and changes nothing; no time, no name
// of a person and no number, grade or ranking is ever given, and nothing here
// touches the work, its revisions or its hash chain.
//
//   20  preparation for a review     work.prep.get, teacher.prep.post, student.prep.post
//   25  two mentors (teachers only)  teacher.two-mentors.get, teacher.two-mentors.post
//   40  reading perspectives         work.reading-notes.get, teacher.reading-note.post
//   42  follow-up of agreements      work.agreements.get, teacher.agreement.post, student.agreement.post
//   39  guide for a group            teacher.group-guides.get, teacher.group-guides.post,
//                                    student.group-guides.get, student.group-guide-step.post

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const END = "(?![\\s\\S])";

/** At most this many rounds of the preparation of one work, and steps of a round. */
export const PREP_ROUNDS_MAX = 10;
export const PREP_STEPS_MAX = 30;
/** At most this many items of a plan, each at most PREP_ITEM_MAX characters. */
export const PREP_ITEMS_MAX = 10;
export const PREP_ITEM_MAX = 200;
/** At most this many proposals of a work and returns of a proposal. */
export const TWO_MENTORS_PROPOSALS_MAX = 20;
export const TWO_MENTORS_RETURNS_MAX = 50;
/** At most this many reading notes and agreements of a work. */
export const READING_NOTES_MAX = 200;
export const AGREEMENTS_MAX = 50;
/** At most this many guides (withdrawn ones too) of an assignment, steps of a guide. */
export const GROUP_GUIDES_MAX = 100;
export const GROUP_GUIDE_STEPS_MAX = 20;
export const GROUP_GUIDE_STEP_MAX = 300;
export const GROUP_GUIDE_TITLE_MAX = 200;
export const GROUP_GUIDE_GROUP_MAX = 80;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));
/** One line of 1 to max code points with a non-space and no control character (NFC and bidi are the server's, 422). */
const Short = (max: number) =>
  Type.String({
    pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\uD800-\\uDFFF\\u0000-\\u001f\\u007f-\\u009f]){1,${max}}${END}`,
  });
const Text = Type.Union([CommentText, Type.Null()]);
const Anchor = Type.Union([TextAnchor, Type.Null()]);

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
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
];
const workParams = closed({ documentId: WorkId });
const assignmentParams = closed({ assignmentId: Id });
const NO_RELATION = "every other caller gets the same 404 as for a work that is not there (C-23)";

// ---------------------------------------------------------------------------
// 20. Preparation for a review.

const PrepRevision = Type.Integer({
  minimum: 0,
  maximum: PREP_ROUNDS_MAX * PREP_STEPS_MAX,
});
const PrepRound = Type.Integer({ minimum: 1, maximum: PREP_ROUNDS_MAX });
const PrepAfter = Type.Integer({ minimum: 0, maximum: PREP_STEPS_MAX - 1 });
const PrepStepNo = Type.Integer({ minimum: 1, maximum: PREP_STEPS_MAX });
const PrepSeen = { round: PrepRound, after: PrepAfter };

const PrepStep = closed({
  step: PrepStepNo,
  kind: literals(["plan", "reflect", "extra", "confirm"]),
  /** The items to prepare (plan); null otherwise. */
  items: Type.Union([
    Type.Array(Short(PREP_ITEM_MAX), { minItems: 1, maxItems: PREP_ITEMS_MAX }),
    Type.Null(),
  ]),
  /** The reflection (reflect), the further practice asked for (extra) or the words of the confirmation (confirm); null otherwise. */
  text: Text,
  /** True for the caller's own step. */
  own: Type.Boolean(),
});
const PrepRoundOut = closed({
  round: PrepRound,
  state: literals(["open", "confirmed"]),
  steps: Type.Array(PrepStep, { minItems: 1, maxItems: PREP_STEPS_MAX }),
});
const PrepWritten = closed({ round: PrepRound, step: PrepStepNo, revision: PrepRevision });

export const workPrepGet = defineRoute({
  id: "work.prep.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/prep",
  inventory: "app/api/works/[documentId]/prep/route.ts",
  access: "owner_or_course_teacher",
  summary: `The preparation for a review of a work: its rounds, oldest first, each with its steps in order and its state (open, or confirmed once a teacher confirmed readiness), and the revision of the channel (the number of steps of the work; a tab polls and compares it). The student of the work and its teachers read the same steps; own marks the caller's, no other person is named and no time is given; ${NO_RELATION}. Reading writes nothing in the access log.`,
  request: { params: workParams },
  responses: [
    {
      status: 200,
      description: "the rounds of the preparation, possibly none",
      body: closed({
        revision: PrepRevision,
        rounds: Type.Array(PrepRoundOut, { maxItems: PREP_ROUNDS_MAX }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const teacherPrepPost = defineRoute({
  id: "teacher.prep.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/prep",
  inventory: "app/api/teacher/works/[documentId]/prep/route.ts",
  access: "course_teacher",
  summary: `A teacher of the work takes a step of the preparation. plan: {round (the next one), after 0, items} starts a round once the last one is confirmed, with 1 to ${PREP_ITEMS_MAX} items of 1 to ${PREP_ITEM_MAX} characters each. extra: {round, after, text} asks for further practice after the plan or a reflection. confirm: {round, after, text or null} confirms readiness and closes the round, at any time of an open round. after is the last step the caller saw: anything else, or a step the round does not allow, is 409 and changes nothing. Text as a comment's (1 to 2000 characters, NFC, no control character but newline and tab, no bidi control); at most ${PREP_ROUNDS_MAX} rounds of a work and ${PREP_STEPS_MAX} steps of a round, the last only to confirm (422). At most 8 KiB, sent as application/json. Only a teacher of the work may; ${NO_RELATION}.`,
  request: {
    params: workParams,
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: Type.Union([
      closed({
        action: Type.Literal("plan"),
        ...PrepSeen,
        items: Type.Array(Short(PREP_ITEM_MAX), { minItems: 1, maxItems: PREP_ITEMS_MAX }),
      }),
      closed({ action: Type.Literal("extra"), ...PrepSeen, text: CommentText }),
      closed({ action: Type.Literal("confirm"), ...PrepSeen, text: Text }),
    ]),
  },
  responses: [{ status: 201, description: "the step written", body: PrepWritten }],
  errors: WRITE_ERRORS,
});

export const studentPrepPost = defineRoute({
  id: "student.prep.post",
  method: "POST",
  path: "/api/v1/student/works/{documentId}/prep",
  inventory: "app/api/student/works/[documentId]/prep/route.ts",
  access: "student_owner",
  summary: `The student of the work answers the plan or the further practice of the open round with a reflection: {round, after, reflection}, a comment's text. Optional: a teacher may confirm without one. One reflection per step of a teacher; after is the last step the caller saw: anything else, a confirmed round or a step already answered is 409 and changes nothing. At most 8 KiB, sent as application/json. Only the student of the work (a current member of its team) may; ${NO_RELATION}.`,
  request: {
    params: workParams,
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({ ...PrepSeen, reflection: CommentText }),
  },
  responses: [{ status: 201, description: "the reflection written", body: PrepWritten }],
  errors: WRITE_ERRORS,
});

// ---------------------------------------------------------------------------
// 25. Two mentors.

const TwoRevision = Type.Integer({
  minimum: 0,
  maximum: TWO_MENTORS_PROPOSALS_MAX * (2 * TWO_MENTORS_RETURNS_MAX + 2),
});
const Proposal = Type.Integer({ minimum: 1, maximum: TWO_MENTORS_PROPOSALS_MAX });
const TwoAfter = Type.Integer({ minimum: 0, maximum: 2 * TWO_MENTORS_RETURNS_MAX + 1 });
const TwoStepNo = Type.Integer({ minimum: 1, maximum: 2 * TWO_MENTORS_RETURNS_MAX + 2 });
const TwoSeen = { proposal: Proposal, after: TwoAfter };

const TwoStep = closed({
  step: TwoStepNo,
  kind: literals(["propose", "revise", "return", "agree"]),
  /** The proposal (propose, revise), the note for the rework (return) or the word with the agreement (agree); null for a bare agreement. */
  text: Text,
  /** The passage a proposal or revision rests on; null otherwise. */
  anchor: Anchor,
  /** True for the caller's own step. */
  own: Type.Boolean(),
  /** The ordinal of the teacher who took the step among those who wrote, in the order of their first step: 1, 2 ... Never a name. */
  mentor: Type.Integer({ minimum: 1, maximum: 1000 }),
});
const TwoProposal = closed({
  proposal: Proposal,
  state: literals(["open", "returned", "agreed"]),
  steps: Type.Array(TwoStep, { minItems: 1, maxItems: 2 * TWO_MENTORS_RETURNS_MAX + 2 }),
});

export const teacherTwoMentorsGet = defineRoute({
  id: "teacher.two-mentors.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/two-mentors",
  inventory: "app/api/teacher/works/[documentId]/two-mentors/route.ts",
  access: "course_teacher",
  summary: `The proposals of two mentors on a work, oldest first, each with its steps in order and its state (open after a proposal or a revision, returned after a return, agreed once the other teacher agreed), and the revision of the channel (the number of steps of the work). Every teacher of the work reads every proposal; own marks the caller's steps and mentor is the ordinal of the author, never a name; no time is given. The student of the work has no access at all and, like every other caller, gets the same 404 as for a work that is not there (C-23). The final instruction to the student is not part of this channel: it goes through the comments. Reading writes nothing in the access log.`,
  request: { params: workParams },
  responses: [
    {
      status: 200,
      description: "the proposals of the work, possibly none",
      body: closed({
        revision: TwoRevision,
        proposals: Type.Array(TwoProposal, { maxItems: TWO_MENTORS_PROPOSALS_MAX }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const teacherTwoMentorsPost = defineRoute({
  id: "teacher.two-mentors.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/two-mentors",
  inventory: "app/api/teacher/works/[documentId]/two-mentors/route.ts",
  access: "course_teacher",
  summary: `A teacher of the work takes a step of the two mentors. propose: {proposal (the next one), after 0, text, anchor or null} proposes a text, with the passage it concerns as a text anchor. return: {proposal, after, text} sends a proposal or a revision back with a note for the rework, by a teacher OTHER than the proposer. agree: {proposal, after, text or null} confirms the agreement, by a teacher other than the proposer. revise: {proposal, after, text, anchor or null} is the proposer's rework after a return. after is the last step the caller saw: anything else, or a step the thread does not allow (an own proposal returned or agreed, a revision by another teacher, anything after an agreement), is 409 and changes nothing. Text as a comment's; at most ${TWO_MENTORS_PROPOSALS_MAX} proposals of a work and ${TWO_MENTORS_RETURNS_MAX} returns of a proposal (422). At most 8 KiB, sent as application/json. Only a teacher of the work may; the student and every other caller get 404.`,
  request: {
    params: workParams,
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: Type.Union([
      closed({
        action: literals(["propose", "revise"]),
        ...TwoSeen,
        text: CommentText,
        anchor: Anchor,
      }),
      closed({ action: Type.Literal("return"), ...TwoSeen, text: CommentText }),
      closed({ action: Type.Literal("agree"), ...TwoSeen, text: Text }),
    ]),
  },
  responses: [
    {
      status: 201,
      description: "the step written",
      body: closed({ proposal: Proposal, step: TwoStepNo, revision: TwoRevision }),
    },
  ],
  errors: WRITE_ERRORS,
});

// ---------------------------------------------------------------------------
// 40. Reading perspectives.

const Aspect = literals(["methodology", "argument", "structure", "literature"]);
const Visibility = literals(["private", "shared"]);
const ReadingNote = closed({
  id: Id,
  aspect: Aspect,
  visibility: Visibility,
  text: CommentText,
  anchor: TextAnchor,
  /** True for the caller's own note. */
  own: Type.Boolean(),
});

export const workReadingNotesGet = defineRoute({
  id: "work.reading-notes.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/reading-notes",
  inventory: "app/api/works/[documentId]/reading-notes/route.ts",
  access: "owner_or_course_teacher",
  summary: `The reading notes of a work the caller may read, oldest first: a teacher of the work reads their own notes (private and shared) and the shared notes of the other teachers, the student of the work reads the shared notes only; a private note is never given to anyone but its author. Each is {id, aspect (methodology, argument, structure or literature), visibility, text, anchor (the passage), own}; no author is named and no time is given. At most ${READING_NOTES_MAX} notes. ${NO_RELATION}. Reading writes nothing in the access log.`,
  request: { params: workParams },
  responses: [
    {
      status: 200,
      description: "the notes the caller may read, possibly none",
      body: closed({ notes: Type.Array(ReadingNote, { maxItems: READING_NOTES_MAX }) }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const teacherReadingNotePost = defineRoute({
  id: "teacher.reading-note.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/reading-notes",
  inventory: "app/api/teacher/works/[documentId]/reading-notes/route.ts",
  access: "course_teacher",
  summary: `A teacher of the work writes a note on a passage or changes one of their own. add: {aspect, visibility, text, anchor} writes a note (at most ${READING_NOTES_MAX} notes of a work, whoever wrote them, 422 above); the answer is its id. visibility: {id, visibility} shares a private note or takes a shared one back; withdraw: {id} deletes it. Only the author changes or withdraws a note: a note of another teacher, one that is not there and one of another work are the same 404. Text as a comment's. At most 8 KiB, sent as application/json. Only a teacher of the work may; the student and every other caller get 404.`,
  request: {
    params: workParams,
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: Type.Union([
      closed({
        action: Type.Literal("add"),
        aspect: Aspect,
        visibility: Visibility,
        text: CommentText,
        anchor: TextAnchor,
      }),
      closed({ action: Type.Literal("visibility"), id: Id, visibility: Visibility }),
      closed({ action: Type.Literal("withdraw"), id: Id }),
    ]),
  },
  responses: [{ status: 201, description: "the note written", body: closed({ id: Id }) }],
  errors: WRITE_ERRORS,
});

// ---------------------------------------------------------------------------
// 42. Follow-up of agreements.

const AgreementState = literals(["open", "done", "dropped"]);
const AgreementRevision = Type.Integer({ minimum: 1, maximum: 1_000_000 });
const Agreement = closed({
  id: Id,
  text: CommentText,
  /** The passage as it stood when the task was agreed. */
  before: TextAnchor,
  /** The passage as it stands once reworked; null until then. */
  after: Anchor,
  state: AgreementState,
  revision: AgreementRevision,
});
const AgreementWritten = closed({ id: Id, revision: AgreementRevision });

export const workAgreementsGet = defineRoute({
  id: "work.agreements.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/agreements",
  inventory: "app/api/works/[documentId]/agreements/route.ts",
  access: "owner_or_course_teacher",
  summary: `The agreed tasks of a work, oldest first: {id, text, before (the passage as it stood when the task was agreed), after (the passage once reworked, or null until then), state (open, done or dropped), revision}. The student of the work and its teachers read the same list; no author is named and no time is given. At most ${AGREEMENTS_MAX}. ${NO_RELATION}. Reading writes nothing in the access log.`,
  request: { params: workParams },
  responses: [
    {
      status: 200,
      description: "the agreements of the work, possibly none",
      body: closed({ agreements: Type.Array(Agreement, { maxItems: AGREEMENTS_MAX }) }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const teacherAgreementPost = defineRoute({
  id: "teacher.agreement.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/agreements",
  inventory: "app/api/teacher/works/[documentId]/agreements/route.ts",
  access: "course_teacher",
  summary: `A teacher of the work agrees a task or changes one. create: {text, before, after or null} agrees a task with the passage as it stands now (at most ${AGREEMENTS_MAX} agreements of a work, 422 above); the answer is {id, revision 1}. update: {id, revision, state?, after?} changes the state (open, done or dropped) and/or sets the passage after the rework, at least one of them; revision is what the caller saw, anything else, or a change that changes nothing, is 409. Text as a comment's. At most 8 KiB, sent as application/json. Only a teacher of the work may; every other caller gets 404 (the student marks done through student.agreement.post).`,
  request: {
    params: workParams,
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: Type.Union([
      closed({
        action: Type.Literal("create"),
        text: CommentText,
        before: TextAnchor,
        after: Anchor,
        requestKey: RequestKeyWithConflict,
      }),
      closed({
        action: Type.Literal("update"),
        id: Id,
        revision: AgreementRevision,
        state: Type.Optional(AgreementState),
        after: Type.Optional(TextAnchor),
      }),
    ]),
  },
  responses: [{ status: 201, description: "the agreement written", body: AgreementWritten }],
  errors: WRITE_ERRORS,
});

export const studentAgreementPost = defineRoute({
  id: "student.agreement.post",
  method: "POST",
  path: "/api/v1/student/works/{documentId}/agreements",
  inventory: "app/api/student/works/[documentId]/agreements/route.ts",
  access: "student_owner",
  summary: `The student of the work marks an open agreed task done: {id, revision}. revision is what the caller saw: anything else, or a task that is not open, is 409 and changes nothing. The answer is {id, revision}. At most 8 KiB, sent as application/json. Only the student of the work (a current member of its team) may; ${NO_RELATION}.`,
  request: {
    params: workParams,
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({ id: Id, revision: AgreementRevision }),
  },
  responses: [{ status: 201, description: "the agreement marked done", body: AgreementWritten }],
  errors: WRITE_ERRORS,
});

// ---------------------------------------------------------------------------
// 39. Guide for a group.

const GuideSteps = Type.Array(Short(GROUP_GUIDE_STEP_MAX), {
  minItems: 1,
  maxItems: GROUP_GUIDE_STEPS_MAX,
});
const GuideBase = {
  id: Id,
  title: Short(GROUP_GUIDE_TITLE_MAX),
  /** The name of the group: never a person (no address, no run of six digits, 422). */
  group: Short(GROUP_GUIDE_GROUP_MAX),
  intro: CommentText,
  steps: GuideSteps,
};
const Done = Type.Array(Type.Integer({ minimum: 1, maximum: GROUP_GUIDE_STEPS_MAX }), {
  maxItems: GROUP_GUIDE_STEPS_MAX,
  uniqueItems: true,
});

export const teacherGroupGuidesGet = defineRoute({
  id: "teacher.group-guides.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/group-guides",
  inventory: "app/api/teacher/assignments/[assignmentId]/group-guides/route.ts",
  access: "course_teacher",
  summary: `The guides for a group of an assignment, oldest first, withdrawn ones too: {id, title, group, intro, steps, withdrawn}. No mark of any student is given, not even a count: what a student marked is the student's own. At most ${GROUP_GUIDES_MAX}. Only a teacher of the assignment may; a student, a teacher of another course or institution, an unknown and a malformed assignment id all get the same 404.`,
  request: { params: assignmentParams },
  responses: [
    {
      status: 200,
      description: "the guides of the assignment, possibly none",
      body: closed({
        guides: Type.Array(closed({ ...GuideBase, withdrawn: Type.Boolean() }), {
          maxItems: GROUP_GUIDES_MAX,
        }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const teacherGroupGuidesPost = defineRoute({
  id: "teacher.group-guides.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/group-guides",
  inventory: "app/api/teacher/assignments/[assignmentId]/group-guides/route.ts",
  access: "course_teacher",
  summary: `A teacher of the assignment publishes a guide for a group or withdraws one. publish: {title (1 to ${GROUP_GUIDE_TITLE_MAX} characters), group (the name of the group, 1 to ${GROUP_GUIDE_GROUP_MAX} characters, without an address or a run of six digits: no personal data), intro (a comment's text), steps (1 to ${GROUP_GUIDE_STEPS_MAX} lines of at most ${GROUP_GUIDE_STEP_MAX} characters)}; at most ${GROUP_GUIDES_MAX} guides of an assignment, withdrawn ones included (422 above). withdraw: {id} takes a published guide of this assignment back; a withdrawn one is 409. The answer is the id. The students of the assignment read the published guides at once through student.group-guides.get. At most 16 KiB, sent as application/json. Only a teacher of the assignment may; every other caller gets 404.`,
  request: {
    params: assignmentParams,
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: Type.Union([
      closed({
        action: Type.Literal("publish"),
        title: GuideBase.title,
        group: GuideBase.group,
        intro: GuideBase.intro,
        steps: GuideSteps,
        requestKey: RequestKeyWithConflict,
      }),
      closed({ action: Type.Literal("withdraw"), id: Id }),
    ]),
  },
  responses: [{ status: 201, description: "the guide written", body: closed({ id: Id }) }],
  errors: WRITE_ERRORS,
});

export const studentGroupGuidesGet = defineRoute({
  id: "student.group-guides.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/group-guides",
  inventory: "app/api/student/assignments/[assignmentId]/group-guides/route.ts",
  access: "student_enrolled",
  summary: `The published guides for a group of an assignment (withdrawn ones are never given), oldest first: {id, title, group, intro, steps, done}, where done lists the numbers of the steps the caller marked, in order: the marks are the caller's own and no teacher reads them. At most ${GROUP_GUIDES_MAX}. Only a student of the assignment may; a teacher, a student of another course or institution, an unknown and a malformed assignment id all get the same 404.`,
  request: { params: assignmentParams },
  responses: [
    {
      status: 200,
      description: "the published guides, possibly none",
      body: closed({
        guides: Type.Array(closed({ ...GuideBase, done: Done }), { maxItems: GROUP_GUIDES_MAX }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const studentGroupGuideStepPost = defineRoute({
  id: "student.group-guide-step.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/group-guides/{guideId}/steps",
  inventory: "app/api/student/assignments/[assignmentId]/group-guides/[guideId]/steps/route.ts",
  access: "student_enrolled",
  summary: `A student of the assignment marks a step of a published guide done or takes the mark back: {step (1 to ${GROUP_GUIDE_STEPS_MAX}), done}. Marking a marked step changes nothing. A step the guide does not have is 422. The answer is the steps the caller has marked. The mark is the student's own: no teacher reads it, not even summed. At most 1 KiB, sent as application/json. Only a student of the assignment may; a withdrawn guide, one of another assignment, an unknown id and every other caller get the same 404.`,
  request: {
    params: closed({ assignmentId: Id, guideId: Id }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      step: Type.Integer({ minimum: 1, maximum: GROUP_GUIDE_STEPS_MAX }),
      done: Type.Boolean(),
    }),
  },
  responses: [
    { status: 201, description: "the marks after the change", body: closed({ done: Done }) },
  ],
  errors: WRITE_ERRORS,
});

export const studioMentoringRoutes = [
  workPrepGet,
  teacherPrepPost,
  studentPrepPost,
  teacherTwoMentorsGet,
  teacherTwoMentorsPost,
  workReadingNotesGet,
  teacherReadingNotePost,
  workAgreementsGet,
  teacherAgreementPost,
  studentAgreementPost,
  teacherGroupGuidesGet,
  teacherGroupGuidesPost,
  studentGroupGuidesGet,
  studentGroupGuideStepPost,
] as const;
