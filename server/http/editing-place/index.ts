// Where the student last edited a work (docs/contracts/editing-place-v1.md, ED-POB-10.a):
//   GET /api/v1/works/{documentId}/editing-place
//   PUT /api/v1/works/{documentId}/editing-place  {place}
// The session decides who asks and the database who may; a teacher, anyone else,
// an unknown and a malformed work read one 404 (C-23). An answer is checked
// against its contract before it leaves.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createEditingPlaces,
  type EditingPlace,
  type EditingPlaceResult,
  type EditingPlaces,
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

function contractOf(id: "work.editing-place.get" | "work.editing-place.put") {
  const contract = ROUTES.find((route) => route.id === id);
  const answer = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || answer === undefined) throw new Error(`no contract ${id}`);
  return { contract, answer };
}
const GET = contractOf("work.editing-place.get");
const PUT = contractOf("work.editing-place.put");

const workOf = (params: Record<string, string> | undefined): string | null => {
  const id = workIdFromPath(params?.documentId ?? "");
  return id !== null && isWorkId(id) ? id : null;
};

function answer(
  response: ServerResponse,
  { contract, answer: schema }: typeof GET,
  { status, ...body }: EditingPlaceResult,
) {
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

export function createEditingPlaceRoutes(port: EditingPlaces): Route[] {
  return [
    {
      contract: GET.contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workOf(params);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        answer(response, GET, await port.read(token, documentId));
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
        const { place } = json.value as { place: EditingPlace | null };
        answer(response, PUT, await port.keep(token, documentId, place));
      },
    },
  ];
}

export function createEditingPlaceRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  return createEditingPlaceRoutes(createEditingPlaces(withActor));
}
