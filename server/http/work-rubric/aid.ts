// STUDIO-07-SRV (Ductura Studio 60, functions 11, 12 and 19): the HTTP edge of the teacher's own
// aids on a criterion of a work, the passages linked to it and the reasoned examples kept beside
// it. The session decides who asks; the RPCs decide the relation to the work. Nothing of the work
// is read and the answer never reaches a student: a student, another teacher, an unknown work and
// a criterion outside the latest rubric version all read the same 404. Input outside the contract
// is 422, an answer outside it or a throw is 503 and the throw is reported.
import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createWorkRubricAid,
  type WithActor,
  type WorkRubricAidExample,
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

const LIST = ROUTES.find((route) => route.id === "teacher.work-rubric-aids.get")!;
const PASSAGES = ROUTES.find((route) => route.id === "teacher.work-rubric-passages.put")!;
const EXAMPLES = ROUTES.find((route) => route.id === "teacher.work-rubric-examples.put")!;
const PASSAGES_FOR_SUBMISSION = ROUTES.find(
  (route) => route.id === "teacher.work-rubric-passages-for-submission.put",
)!;
const PASSAGES_FOR_VERSION = ROUTES.find(
  (route) => route.id === "teacher.work-rubric-passages-for-version.put",
)!;
const EXAMPLES_FOR_SUBMISSION = ROUTES.find(
  (route) => route.id === "teacher.work-rubric-examples-for-submission.put",
)!;
const bodyOf = (route: typeof LIST) => route.responses.find((r) => r.status === 200)!.body!;
const LIST_BODY = bodyOf(LIST);
const PASSAGES_BODY = bodyOf(PASSAGES);
const EXAMPLES_BODY = bodyOf(EXAMPLES);

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;
const CRITERION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/u;

/** NFC, not blank, no control character (a line break only when `lines`), no bidirectional override. */
function validText(text: string, lines: boolean): boolean {
  return (
    text.trim() !== "" &&
    text === text.normalize("NFC") &&
    !/\p{Cc}/u.test(lines ? text.replace(/[\n\t]/gu, "") : text) &&
    !BIDI.test(text)
  );
}

function validExample(example: WorkRubricAidExample): boolean {
  return (
    validText(example.title, false) && validText(example.text, true) && validText(example.why, true)
  );
}

type Response = Parameters<typeof sendProblem>[0];

function unavailable(response: Response, id: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

function refusedStatus(response: Response, id: string, status: string) {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "conflict") return sendProblem(response, 409, "conflict");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  return unavailable(response, id, new Error("work rubric aid unavailable"));
}

export function createWorkRubricAidRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const aids = createWorkRubricAid(withActor);

  function savingRoute(
    contract: typeof PASSAGES,
    answer: typeof PASSAGES_BODY,
    kind: "passages" | "examples",
  ): Route {
    return {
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
        const criterionId = params?.criterionId ?? "";
        if (documentId === null || !CRITERION_ID.test(criterionId)) {
          return sendProblem(response, 404, "not_found");
        }
        if (!Value.Check(contract.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const change =
          kind === "passages"
            ? { kind, list: (json.value as { passages: string[] }).passages }
            : { kind, list: (json.value as { examples: WorkRubricAidExample[] }).examples };
        if (
          change.kind === "examples"
            ? !change.list.every(validExample)
            : new Set(change.list).size !== change.list.length
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { expectedSubmissionId, expectedRubricVersion } = json.value as {
          expectedSubmissionId?: string | null;
          expectedRubricVersion?: number;
        };
        const result = await aids.save(
          token,
          documentId,
          criterionId,
          change,
          expectedSubmissionId,
          expectedRubricVersion,
        );
        if (result.status !== "saved") return refusedStatus(response, contract.id, result.status);
        const { criterionId: id, passages, examples } = result.aid;
        const body = { criterionId: id, passages, examples };
        if (!Value.Check(answer, body)) {
          return unavailable(response, contract.id, new Error("invalid work rubric aid"));
        }
        sendJson(response, 200, body);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    };
  }

  return [
    {
      contract: LIST,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await aids.list(token, documentId);
        if (result.status !== "ok") return refusedStatus(response, LIST.id, result.status);
        const body = {
          rubricVersion: result.rubricVersion,
          criteria: result.criteria.map(({ criterionId, passages, examples }) => ({
            criterionId,
            passages,
            examples,
          })),
        };
        if (!Value.Check(LIST_BODY, body)) {
          return unavailable(response, LIST.id, new Error("invalid work rubric aids"));
        }
        sendJson(response, 200, body);
      },
    },
    savingRoute(PASSAGES, PASSAGES_BODY, "passages"),
    savingRoute(PASSAGES_FOR_SUBMISSION, PASSAGES_BODY, "passages"),
    savingRoute(PASSAGES_FOR_VERSION, PASSAGES_BODY, "passages"),
    savingRoute(EXAMPLES, EXAMPLES_BODY, "examples"),
    savingRoute(EXAMPLES_FOR_SUBMISSION, EXAMPLES_BODY, "examples"),
  ];
}
