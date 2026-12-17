import { Value } from "@sinclair/typebox/value";

import {
  studioAssessmentsGet,
  studioAssessmentsPost,
  workIdFromPath,
} from "../../contracts/index.ts";
import { createStudioAssessments, type WithActor } from "../../database/index.ts";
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

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;

// The schemas close every object and bound each string. Also refuse semantic
// blanks, unpaired surrogates, control characters other than tab and line
// breaks, and bidirectional overrides, as the database does for a comment.
function validText(value: string): boolean {
  return (
    value.trim() !== "" &&
    value === value.normalize("NFC") &&
    !/[\p{Cs}\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(value.replace(/[\t\n]/gu, ""))
  );
}

type Answer = { level: string | null; note: string } | null;
type Item = {
  kind: string;
  topic: string;
  own: Answer;
  other: Answer;
  otherAnswered: boolean;
};

// The seal must hold even if the database returned too much: the other answer
// only beside the caller's own, and a level exactly where the kind takes one.
function sealedFeed(body: { items: Item[] }): boolean {
  return body.items.every((item) => {
    const levelled = item.kind !== "understanding";
    const fits = (answer: Answer) =>
      answer === null || ((answer.level !== null) === levelled && validText(answer.note));
    return (
      validText(item.topic) &&
      fits(item.own) &&
      fits(item.other) &&
      (item.other === null || (item.own !== null && item.otherAnswered))
    );
  });
}

export function createStudioAssessmentRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const store = createStudioAssessments(withActor);
  return [studioAssessmentsGet, studioAssessmentsPost].map((contract) => ({
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null) return refuse(response, 404, "not_found");

      let command: object | undefined;
      if (contract.method === "POST") {
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          contract.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const value: unknown = json.value;
        if (
          !Value.Check(contract.request.body!, value) ||
          !Object.entries(value as object).every(
            ([field, text]) =>
              typeof text !== "string" || !["topic", "note"].includes(field) || validText(text),
          )
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        command = value as object;
      }

      const result = command
        ? await store.write(token, documentId, command)
        : await store.list(token, documentId);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "not_found") return sendProblem(response, 404, "not_found");
      if (command && result.status === "conflict") return sendProblem(response, 409, "conflict");
      if (command && result.status === "invalid")
        return sendProblem(response, 422, "invalid_input");

      const success = contract.responses.find((spec) => spec.status === 200)!;
      if (
        result.status !== "ok" ||
        !Value.Check(success.body!, result.body) ||
        (!command && !sealedFeed(result.body as { items: Item[] }))
      ) {
        reportServerError(
          "route",
          new Error("Studio assessments unavailable"),
          requestIdOf(response),
          contract.id,
        );
        return sendProblem(response, 503, "unavailable");
      }
      sendJson(response, 200, result.body);
      if (command) void recordActivity(token, withActor).catch(() => undefined);
    },
  }));
}
