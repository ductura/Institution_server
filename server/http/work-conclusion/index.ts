import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES, WORK_CONCLUSION_EXPORT_FORMAT, workIdFromPath } from "../../contracts/index.ts";
import {
  createWorkConclusions,
  type TeacherWorkConclusion,
  type TeacherWorkConclusionState,
  type WithActor,
  type WorkConclusionLockedDraft,
  type WorkConclusionPackage,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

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

// SRV-PREDANO-4 (Ductus#2071): the mentor's closing review of a submitted work.
// GET and PUT /api/v1/teacher/works/{documentId}/conclusion (the caller's own
// draft and the latest publication), POST .../conclusion/publish, and the
// owner's GET /api/v1/works/{documentId}/conclusion (only after a publication;
// 404 before). The session decides who asks; the RPCs decide the relation to the
// work, so a student, another person, an unknown work and a malformed id all
// read the same 404. No grade is read or written.
const find = (id: string) => ROUTES.find((route) => route.id === id)!;
const GET = find("teacher.work-conclusion.get");
const PUT = find("teacher.work-conclusion.put");
const PUT_FOR_SUBMISSION = find("teacher.work-conclusion-for-submission.put");
const PUBLISH = find("teacher.work-conclusion-publish.post");
const PUBLISH_FOR_SUBMISSION = find("teacher.work-conclusion-publish-for-submission.post");
const STUDENT = find("student.work-conclusion.get");
// SRV-PREDANO-6 (Ductus#2071 c.7667436658): the locked draft, the idempotent package and the
// export of the published fields, beside the four routes above.
const DRAFT_GET = find("teacher.work-conclusion-draft.get");
const DRAFT_PUT = find("teacher.work-conclusion-draft.put");
const PACKAGES = find("teacher.work-conclusion-packages.post");
// ED-PREDANO-STUDENT-OSVRT-SRV (Ductus#2077): the withdrawal of the package the teacher was shown.
const WITHDRAW = find("teacher.work-conclusion-withdraw.post");
const TEACHER_EXPORT = find("teacher.work-conclusion-export.get");
const STUDENT_EXPORT = find("student.work-conclusion-export.get");
const bodyOf = (route: typeof GET) => route.responses.find((r) => r.status === 200)!.body!;

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;

/** The text rules of collaboration.is_consultation_text, so a refusal never reaches the database. */
function validText(text: string): boolean {
  return (
    text.trim() !== "" &&
    text === text.normalize("NFC") &&
    !/\p{Cc}/u.test(text.replace(/[\n\t]/gu, "")) &&
    !BIDI.test(text)
  );
}

function unavailable(response: ServerResponse, id: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

function scopeOf(
  request: IncomingMessage,
  response: ServerResponse,
  params: Record<string, string> | undefined,
  mutation: boolean,
): { token: string; documentId: string } | null {
  const answer = mutation ? refuse : sendProblem;
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) {
    answer(response, 401, "unauthorized");
    return null;
  }
  const documentId = workIdFromPath(params?.documentId ?? "");
  if (documentId === null) {
    answer(response, 404, "not_found");
    return null;
  }
  return { token, documentId };
}

type Refused = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};

function refusalOf(response: ServerResponse, id: string, result: Refused) {
  if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (result.status === "not_found") return sendProblem(response, 404, "not_found");
  if (result.status === "conflict") return sendProblem(response, 409, "conflict");
  if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
  return unavailable(response, id, new Error("work conclusion unavailable"));
}

/** A fresh object of only the contract's fields, checked against the 200 body. */
function sendView(
  response: ServerResponse,
  route: typeof GET,
  view: TeacherWorkConclusion,
): boolean {
  const body = {
    draft: view.draft === null ? null : { text: view.draft.text, updatedAt: view.draft.updatedAt },
    published:
      view.published === null
        ? null
        : { text: view.published.text, publishedAt: view.published.publishedAt },
  };
  if (!Value.Check(bodyOf(route), body)) {
    unavailable(response, route.id, new Error("invalid work conclusion"));
    return false;
  }
  sendJson(response, 200, body);
  return true;
}

/** A JSON body of a mutation: the token, the document and the parsed value, or null once answered. */
async function readMutation(
  request: IncomingMessage,
  response: ServerResponse,
  params: Record<string, string> | undefined,
  route: typeof GET,
): Promise<{ token: string; documentId: string; value: unknown } | null> {
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) {
    refuse(response, 401, "unauthorized");
    return null;
  }
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
    refuse(response, 415, "unsupported_media_type");
    return null;
  }
  const raw = await readBodyWithLimit(request, route.request.maxBodyBytes ?? 0, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return null;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return null;
  }
  const documentId = workIdFromPath(params?.documentId ?? "");
  if (documentId === null) {
    sendProblem(response, 404, "not_found");
    return null;
  }
  if (!Value.Check(route.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return null;
  }
  return { token, documentId, value: json.value };
}

const draftBody = (draft: WorkConclusionLockedDraft) => ({
  text: draft.text,
  rev: draft.rev,
  updatedAt: draft.updatedAt,
});
const packageBody = (pkg: WorkConclusionPackage) => ({
  id: pkg.id,
  version: pkg.version,
  text: pkg.text,
  publishedAt: pkg.publishedAt,
  contentSha256: pkg.contentSha256,
});

/** A fresh object of only the contract's fields, checked against the 200 body. */
function sendChecked(response: ServerResponse, route: typeof GET, body: unknown): boolean {
  if (!Value.Check(bodyOf(route), body)) {
    unavailable(response, route.id, new Error("invalid work conclusion"));
    return false;
  }
  sendJson(response, 200, body);
  return true;
}

function stateBody(state: TeacherWorkConclusionState) {
  return {
    draft: state.draft === null ? null : draftBody(state.draft),
    published: state.published === null ? null : packageBody(state.published),
  };
}

/**
 * The export of a package: only its published fields, as a file. The name carries only the
 * version, so it never echoes the work id into a header.
 */
function sendExport(
  response: ServerResponse,
  route: typeof GET,
  documentId: string,
  pkg: WorkConclusionPackage,
): void {
  const body = {
    format: WORK_CONCLUSION_EXPORT_FORMAT,
    documentId,
    packageId: pkg.id,
    version: pkg.version,
    text: pkg.text,
    publishedAt: pkg.publishedAt,
    contentSha256: pkg.contentSha256,
  };
  if (!Value.Check(bodyOf(route), body)) {
    return unavailable(response, route.id, new Error("invalid work conclusion export"));
  }
  sendJson(response, 200, body, {
    "content-disposition": `attachment; filename="zavrsni-osvrt-v${pkg.version}.json"`,
  });
}

export function createWorkConclusionRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const conclusions = createWorkConclusions(withActor);
  return [
    {
      contract: GET,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, false);
        if (scope === null) return;
        const result = await conclusions.forTeacher(scope.token, scope.documentId);
        if (result.status !== "ok") return refusalOf(response, GET.id, result);
        sendView(response, GET, result.view);
      },
    },
    // ARH-C1: the route for the submission shown differs only by the field its body requires.
    ...[PUT, PUT_FOR_SUBMISSION].map((contract): Route => ({
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          contract.request.maxBodyBytes ?? 0,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(contract.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { text, expectedSubmissionId } = json.value as {
          text: string | null;
          expectedSubmissionId?: string | null;
        };
        if (text !== null && !validText(text)) return sendProblem(response, 422, "invalid_input");
        const result = await conclusions.saveDraft(token, documentId, text, expectedSubmissionId);
        if (result.status !== "ok") return refusalOf(response, contract.id, result);
        if (sendView(response, contract, result.view)) {
          void recordActivity(token, withActor).catch(() => undefined);
        }
      },
    })),
    {
      contract: PUBLISH,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, true);
        if (scope === null) return;
        // No body (as work.review.post): the layers bound and refuse what is sent.
        const result = await conclusions.publish(scope.token, scope.documentId);
        if (result.status !== "ok") return refusalOf(response, PUBLISH.id, result);
        if (sendView(response, PUBLISH, result.view)) {
          void recordActivity(scope.token, withActor).catch(() => undefined);
        }
      },
    },
    {
      contract: PUBLISH_FOR_SUBMISSION,
      async handle(request, response, params) {
        const input = await readMutation(request, response, params, PUBLISH_FOR_SUBMISSION);
        if (input === null) return;
        const { expectedSubmissionId } = input.value as { expectedSubmissionId: string | null };
        const result = await conclusions.publish(
          input.token,
          input.documentId,
          expectedSubmissionId,
        );
        if (result.status !== "ok") {
          return refusalOf(response, PUBLISH_FOR_SUBMISSION.id, result);
        }
        if (sendView(response, PUBLISH_FOR_SUBMISSION, result.view)) {
          void recordActivity(input.token, withActor).catch(() => undefined);
        }
      },
    },
    {
      contract: STUDENT,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, false);
        if (scope === null) return;
        const result = await conclusions.forStudent(scope.token, scope.documentId);
        if (result.status !== "ok") return refusalOf(response, STUDENT.id, result);
        // Before the first publication the student reads the same 404 as everyone else.
        if (result.published === null) return sendProblem(response, 404, "not_found");
        const body = { text: result.published.text, publishedAt: result.published.publishedAt };
        if (!Value.Check(bodyOf(STUDENT), body)) {
          return unavailable(response, STUDENT.id, new Error("invalid work conclusion"));
        }
        sendJson(response, 200, body);
      },
    },
    {
      contract: DRAFT_GET,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, false);
        if (scope === null) return;
        const result = await conclusions.stateForTeacher(scope.token, scope.documentId);
        if (result.status !== "ok") return refusalOf(response, DRAFT_GET.id, result);
        sendChecked(response, DRAFT_GET, stateBody(result.state));
      },
    },
    {
      contract: DRAFT_PUT,
      async handle(request, response, params) {
        const input = await readMutation(request, response, params, DRAFT_PUT);
        if (input === null) return;
        const { text, rev, expectedSubmissionId } = input.value as {
          text: string | null;
          rev: number | null;
          expectedSubmissionId?: string | null;
        };
        if (text !== null && !validText(text)) return sendProblem(response, 422, "invalid_input");
        const result = await conclusions.saveDraftAt(
          input.token,
          input.documentId,
          text,
          rev,
          expectedSubmissionId,
        );
        if (result.status !== "ok") return refusalOf(response, DRAFT_PUT.id, result);
        if (sendChecked(response, DRAFT_PUT, stateBody(result.state))) {
          void recordActivity(input.token, withActor).catch(() => undefined);
        }
      },
    },
    {
      contract: PACKAGES,
      async handle(request, response, params) {
        const input = await readMutation(request, response, params, PACKAGES);
        if (input === null) return;
        const { rev, expectedSubmissionId } = input.value as {
          rev: number;
          expectedSubmissionId?: string | null;
        };
        const result = await conclusions.publishPackage(
          input.token,
          input.documentId,
          rev,
          expectedSubmissionId,
        );
        if (result.status !== "ok") return refusalOf(response, PACKAGES.id, result);
        const { draft, published, package: made } = result.publication;
        const body = {
          draft: draftBody(draft),
          published: packageBody(published),
          package: packageBody(made),
        };
        if (sendChecked(response, PACKAGES, body)) {
          void recordActivity(input.token, withActor).catch(() => undefined);
        }
      },
    },
    {
      contract: WITHDRAW,
      async handle(request, response, params) {
        const input = await readMutation(request, response, params, WITHDRAW);
        if (input === null) return;
        const { expectedPackageId } = input.value as { expectedPackageId: string };
        const result = await conclusions.withdraw(input.token, input.documentId, expectedPackageId);
        if (result.status !== "ok") return refusalOf(response, WITHDRAW.id, result);
        if (sendChecked(response, WITHDRAW, stateBody(result.state))) {
          void recordActivity(input.token, withActor).catch(() => undefined);
        }
      },
    },
    {
      contract: TEACHER_EXPORT,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, false);
        if (scope === null) return;
        const result = await conclusions.stateForTeacher(scope.token, scope.documentId);
        if (result.status !== "ok") return refusalOf(response, TEACHER_EXPORT.id, result);
        // Only the published fields leave: never the draft or its revision. Nothing published: 404.
        if (result.state.published === null) return sendProblem(response, 404, "not_found");
        sendExport(response, TEACHER_EXPORT, scope.documentId, result.state.published);
      },
    },
    {
      contract: STUDENT_EXPORT,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, false);
        if (scope === null) return;
        const result = await conclusions.packageForStudent(scope.token, scope.documentId);
        if (result.status !== "ok") return refusalOf(response, STUDENT_EXPORT.id, result);
        // Before the first publication the student reads the same 404 as everyone else.
        if (result.package === null) return sendProblem(response, 404, "not_found");
        sendExport(response, STUDENT_EXPORT, scope.documentId, result.package);
      },
    },
  ];
}
