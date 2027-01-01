// The teacher links a changed block of a comparison of two versions to one
// criterion of the rubric (docs/contracts/change-criteria-v1.md, OC-60):
//   GET /api/v1/teacher/works/{documentId}/change-criteria?fromRevision=&toRevision=
//   PUT /api/v1/teacher/works/{documentId}/change-criteria
// The session decides who asks and the database who may; the student, another
// teacher, an unknown and a malformed work read one 404 (C-23). An answer is
// checked against its contract before it leaves.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  type ChangeCriteria,
  type ChangeCriterionWrite,
  createChangeCriteria,
  type WithActor,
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

const BODY_TIMEOUT_MS = 5_000;

function contractOf(id: "teacher.change-criteria.get" | "teacher.change-criterion.put") {
  const contract = ROUTES.find((route) => route.id === id);
  const answer = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || answer === undefined) throw new Error(`no contract ${id}`);
  return { contract, answer };
}
const GET = contractOf("teacher.change-criteria.get");
const PUT = contractOf("teacher.change-criterion.put");

const workOf = (params: Record<string, string> | undefined): string | null => {
  const id = workIdFromPath(params?.documentId ?? "");
  return id !== null && isWorkId(id) ? id : null;
};

function revisionOf(value: string | null): number | null {
  const revision = value !== null && /^[1-9][0-9]{0,15}(?![\s\S])/u.test(value) ? +value : NaN;
  return Number.isSafeInteger(revision) ? revision : null;
}

/** Exactly the two revisions, each once; whether they are a pair is for the database. */
function pairOf(request: IncomingMessage): { from: number; to: number } | null {
  const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
  const from = revisionOf(query.get("fromRevision"));
  const to = revisionOf(query.get("toRevision"));
  return [...query].length === 2 && from !== null && to !== null ? { from, to } : null;
}

function answer(
  response: ServerResponse,
  { contract, answer: schema }: typeof GET,
  status: string,
  body: unknown,
): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  if (status !== "ok" || !Value.Check(schema, body)) {
    const reason = new Error(status === "ok" ? "answer outside the contract" : "unavailable");
    reportServerError("route", reason, requestIdOf(response), contract.id);
    return sendProblem(response, 503, "unavailable");
  }
  sendJson(response, 200, body);
}

/** `saved` runs after a link is written, with the token of the teacher. */
export function createChangeCriteriaRoutes(
  port: ChangeCriteria,
  saved: (token: string) => void = () => undefined,
): Route[] {
  return [
    {
      contract: GET.contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workOf(params);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const pair = pairOf(request);
        if (pair === null) return sendProblem(response, 422, "invalid_input");
        const { status, ...rest } = await port.list(token, documentId, pair.from, pair.to);
        const body = { fromRevision: pair.from, toRevision: pair.to, ...rest };
        answer(response, GET, status, body);
      },
    },
    {
      contract: PUT.contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (
          types?.length !== 1 ||
          types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
        ) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          PUT.contract.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const documentId = workOf(params);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(PUT.contract.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const link = json.value as ChangeCriterionWrite;
        const { status, ...rest } = await port.set(token, documentId, link);
        if (status === "ok") saved(token);
        answer(response, PUT, status, { ...link, ...rest });
      },
    },
  ];
}

export function createChangeCriteriaRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  return createChangeCriteriaRoutes(createChangeCriteria(withActor), (token) => {
    void recordActivity(token, withActor).catch(() => undefined);
  });
}
