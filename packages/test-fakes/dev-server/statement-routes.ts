import { randomUUID } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";
import {
  checkExternalAttachmentBytes,
  declarationSha256,
  incompleteFields,
  isExternalFormat,
  parseDeclarationPutBody,
  parseDeclarationQuestionAnswer,
} from "../../../server/domain/declaration/index.ts";
import { questionOf, questionTextOf } from "./declaration-question-routes.ts";
import type { Context, Handlers } from "./server.ts";
import { teachesCourse, visibleStudents, type State } from "./state.ts";

type Statement = Operations["student.declaration.get"]["success"]["body"];
type Upload = Operations["student.declaration-attachments.post"]["success"]["body"];
type Saved = { latest: Statement; confirmed: Statement | null };
const FORM = {
  formId: "test-izjava",
  formVersion: 1,
  formSha256: "a".repeat(64),
  text: "Obrazac.",
};
const SAVED = new WeakMap<State, Map<string, Saved>>();
const UPLOADS = new WeakMap<State, Map<string, Upload[]>>();

function stateFor<T>(map: WeakMap<State, Map<string, T>>, state: State) {
  let data = map.get(state);
  if (data === undefined) {
    data = new Map();
    map.set(state, data);
  }
  return data;
}

function workOf({
  state,
  account,
  params,
}: Pick<Context<"student.declaration.get">, "state" | "account" | "params">) {
  return state.works.find(
    (work) => work.assignmentId === params.assignmentId && work.studentId === account?.id,
  );
}

function answerOf(state: State, work: NonNullable<ReturnType<typeof workOf>>): Statement {
  const submitted = work.state === "submitted";
  const records = stateFor(SAVED, state).get(work.documentId);
  const saved = submitted ? (records?.confirmed ?? undefined) : records?.latest;
  const fresh = saved?.payload?.revision === work.revision;
  const uploads = stateFor(UPLOADS, state).get(work.documentId) ?? [];
  const empty: Statement = {
    state: "none",
    submitted,
    currentRevision: work.revision,
    version: 0,
    formText: null,
    currentForm: FORM,
    draft: null,
    payload: null,
    declarationSha256: null,
    uploads,
    // SRV-IZJAVA-PITANJE: the question in force and the answer of the saved row.
    teacherQuestion: questionOf(state, work.assignmentId),
    questionAnswer: null,
  };
  if (saved === undefined || (submitted && !fresh)) return empty;
  return {
    ...saved,
    submitted,
    currentRevision: work.revision,
    uploads,
    teacherQuestion: questionOf(state, work.assignmentId),
    questionAnswer: saved.questionAnswer ?? null,
    state: submitted ? "bound" : saved.state === "confirmed" && !fresh ? "stale" : saved.state,
  };
}

/** PIL-K-IZJAVA-SRV: whether the work's declaration is confirmed for its current revision. */
export function declarationConfirmedFor(
  state: State,
  work: { readonly documentId: string; readonly revision: number },
): boolean {
  const saved = stateFor(SAVED, state).get(work.documentId)?.latest;
  return saved?.state === "confirmed" && saved.payload?.revision === work.revision;
}

const DECLARATION_V1 = {
  // SRV-1213. P-5: the access-log surface stays closed, so the fake records no opening.
  "teacher.declaration.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = state.assignments.find((a) => a.id === params.assignmentId.toLowerCase());
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    const studentId = params.studentId.toLowerCase();
    if (
      assignment === undefined ||
      course === undefined ||
      !teachesCourse(course, account) ||
      !visibleStudents(course, account).includes(studentId)
    )
      return { error: "not_found" };
    const work = state.works.find(
      (item) => item.assignmentId === assignment.id && item.studentId === studentId,
    );
    const bound = work === undefined ? undefined : answerOf(state, work);
    const question = questionOf(state, assignment.id);
    if (bound?.state !== "bound" || bound.payload === null || bound.declarationSha256 === null)
      return {
        status: 200,
        body: {
          state: "none",
          payload: null,
          declarationSha256: null,
          question,
          questionAnswer: null,
        },
      };
    return {
      status: 200,
      body: {
        state: "bound",
        payload: bound.payload,
        declarationSha256: bound.declarationSha256,
        question,
        questionAnswer: bound.questionAnswer ?? null,
      },
    };
  },
  // F4-NAS-R04-SRV: the dev fake stores no assistant conversation (see
  // assistant-routes.ts), so no conversation is ever attached to a declaration
  // and every well-formed read is the not_found the production route gives for
  // an unattached one. An unauthenticated caller is 401; one that is not the
  // course teacher of the student's work is not_found.
  "teacher.declaration-conversation.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = state.assignments.find((a) => a.id === params.assignmentId.toLowerCase());
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    if (
      assignment === undefined ||
      course === undefined ||
      !teachesCourse(course, account) ||
      !visibleStudents(course, account).includes(params.studentId.toLowerCase())
    )
      return { error: "not_found" };
    return { error: "not_found" };
  },
  "student.declaration.get": (ctx) => {
    const work = workOf(ctx);
    return work === undefined
      ? { error: "not_found" }
      : { status: 200, body: answerOf(ctx.state, work) };
  },
  // The dev server keeps no assistant conversations (as student.assistant-conversations.get).
  "student.declaration-conversations.get": (ctx) =>
    workOf(ctx) === undefined
      ? { error: "not_found" }
      : { status: 200, body: { conversations: [] } },
  "student.declaration.put": (ctx) => {
    const work = workOf(ctx);
    if (work === undefined) return { error: "not_found" };
    const previous = answerOf(ctx.state, work);
    const { questionAnswer, ...declaration } = ctx.body;
    const parsed = parseDeclarationPutBody(declaration);
    const answer = parseDeclarationQuestionAnswer(questionAnswer);
    if (!parsed.ok || !answer.ok || parsed.body.ai.attachments.length !== 0)
      return { error: "invalid_input" };
    const body = parsed.body;
    if (previous.submitted) return { error: "already_submitted" };
    if (body.confirm && incompleteFields(body).length > 0) return { error: "incomplete" };
    if (
      body.form.formSha256 !== FORM.formSha256 ||
      body.form.formVersion !== FORM.formVersion ||
      body.form.formId !== FORM.formId
    ) {
      return { error: "form_outdated" };
    }
    if (body.revision !== work.revision || body.baseVersion !== previous.version) {
      return { error: "conflict" };
    }
    const uploads = previous.uploads.filter((upload) =>
      body.ai.externalAttachmentIds.includes(upload.externalAttachmentId),
    );
    if (uploads.length !== body.ai.externalAttachmentIds.length) return { error: "not_found" };
    const questionText =
      answer.answer === null
        ? null
        : questionTextOf(ctx.state, work.assignmentId, answer.answer.questionId);
    if (answer.answer !== null && questionText === null) return { error: "invalid_input" };
    const version = previous.version + 1;
    const store = stateFor(SAVED, ctx.state);
    const confirmed = store.get(work.documentId)?.confirmed ?? null;
    const payload =
      body.confirm && body.ai.use !== null
        ? {
            declarationSchema: "ductura-declaration-v1" as const,
            declarationId: confirmed?.payload?.declarationId ?? randomUUID(),
            declarationVersion: (confirmed?.payload?.declarationVersion ?? 0) + 1,
            principalId: work.studentId,
            assignmentId: work.assignmentId,
            assignmentVersion:
              ctx.state.assignments.find((assignment) => assignment.id === work.assignmentId)
                ?.version ?? 1,
            documentId: work.documentId,
            revision: work.revision,
            form: body.form,
            ownWork: { confirmed: true as const },
            humanHelp: body.humanHelp,
            ai: {
              use: body.ai.use,
              declaredTools: body.ai.declaredTools,
              recorded: [],
              attachments: uploads
                .slice()
                .sort((a, b) => a.externalAttachmentId.localeCompare(b.externalAttachmentId))
                .map((upload) => ({ ...upload, reason: "external_upload" as const })),
            },
            confirmedAt: ctx.now.toISOString().replace(/Z$/u, "000Z"),
          }
        : null;
    const next: Statement = {
      ...previous,
      state: payload === null ? "draft" : "confirmed",
      version,
      formText: FORM.text,
      draft: payload === null ? body : null,
      payload,
      declarationSha256: payload === null ? null : declarationSha256(payload),
      questionAnswer:
        answer.answer === null || questionText === null
          ? null
          : { questionId: answer.answer.questionId, questionText, text: answer.answer.text },
    };
    store.set(work.documentId, { latest: next, confirmed: payload === null ? confirmed : next });
    return { status: 200, body: next };
  },
  "student.declaration-attachments.post": (ctx) => {
    const work = workOf(ctx);
    if (work === undefined) return { error: "not_found" };
    if (work.state === "submitted") return { error: "already_submitted" };
    const format = ctx.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (!isExternalFormat(format ?? "")) return { error: "unsupported_media_type" };
    if (ctx.rawBody.byteLength > 2097152) return { error: "body_too_large" };
    const checked = checkExternalAttachmentBytes(format ?? "", ctx.rawBody);
    if (!checked.ok) return { error: "invalid_input" };
    const { format: accepted, byteLength, contentSha256 } = checked;
    const byWork = stateFor(UPLOADS, ctx.state);
    const files = byWork.get(work.documentId) ?? [];
    const existing = files.find(
      (file) => file.format === accepted && file.contentSha256 === contentSha256,
    );
    if (existing !== undefined) return { status: 200, body: existing };
    if (
      files.length >= 10 ||
      files.reduce((sum, file) => sum + file.byteLength, byteLength) > 10485760
    ) {
      return { error: "conflict" };
    }
    const upload = {
      externalAttachmentId: randomUUID(),
      format: accepted,
      byteLength,
      contentSha256,
    };
    byWork.set(work.documentId, [...files, upload]);
    return { status: 200, body: upload };
  },
} satisfies Handlers;

// F4-PRE-R02-SRV, F4-PRE-R06-SRV: the declaration-v2 routes answer as the v1
// ones over the same store. The dev fake stores no assistant conversation
// (assistant-routes.ts), so every conversation a v2 body attaches is unknown
// and refused with invalid_input, as the save RPC refuses an unknown one; no
// bound declaration here carries a conversation or a recorded transfer.
export const STATEMENT_HANDLERS: Handlers = {
  ...DECLARATION_V1,
  // A spread context compares by shape: the two ids carry the same params and body.
  "teacher.declaration-second.get": (ctx) => DECLARATION_V1["teacher.declaration.get"]({ ...ctx }),
  "student.declaration-second.get": (ctx) => DECLARATION_V1["student.declaration.get"]({ ...ctx }),
  "student.declaration-second.put": (ctx) => DECLARATION_V1["student.declaration.put"]({ ...ctx }),
  // AI-RECORDED-5000: the declaration-v3 routes, alike.
  "teacher.declaration-third.get": (ctx) => DECLARATION_V1["teacher.declaration.get"]({ ...ctx }),
  "teacher.declaration-fourth.get": (ctx) => DECLARATION_V1["teacher.declaration.get"]({ ...ctx }),
  "student.declaration-third.get": (ctx) => DECLARATION_V1["student.declaration.get"]({ ...ctx }),
  "student.declaration-third.put": (ctx) => DECLARATION_V1["student.declaration.put"]({ ...ctx }),
};
