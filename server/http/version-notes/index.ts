// The student's note on a named version of her work over HTTP
// (docs/contracts/version-note-v1.md, ED-POB-54-SRV):
//   GET /api/v1/works/{documentId}/version-notes
//   PUT /api/v1/works/{documentId}/checkpoints/{revision}/note  {note}
// The session decides who asks and the database who may; a teacher, anyone
// else, an unknown and a malformed work read one 404 (C-23). An answer is
// checked against its contract before it leaves.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import { createVersionNotes, type VersionNotes, type WithActor } from "../../database/index.ts";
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

function contractOf(id: "work.version-notes.get" | "work.version-note.put") {
  const contract = ROUTES.find((route) => route.id === id);
  const answer = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || answer === undefined) throw new Error(`no contract ${id}`);
  return { contract, answer };
}
const GET = contractOf("work.version-notes.get");
const PUT = contractOf("work.version-note.put");

function revisionOf(value: string): number | null {
  const revision = /^[1-9][0-9]{0,15}(?![\s\S])/u.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(revision) ? revision : null;
}

const workOf = (params: Record<string, string> | undefined): string | null => {
  const id = workIdFromPath(params?.documentId ?? "");
  return id !== null && isWorkId(id) ? id : null;
};

/** The page asked for: null is the first one, undefined a malformed query. */
function beforeOf(request: IncomingMessage): number | null | undefined {
  const query = [...new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"))];
  if (query.length === 0) return null;
  if (query.length !== 1 || query[0]![0] !== "beforeRevision") return undefined;
  return revisionOf(query[0]![1]) ?? undefined;
}

function answer(
  response: ServerResponse,
  { contract, answer: schema }: typeof GET,
  status: string,
  body: unknown,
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

export function createVersionNotesRoutes(port: VersionNotes): Route[] {
  return [
    {
      contract: GET.contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workOf(params);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const before = beforeOf(request);
        if (before === undefined) return sendProblem(response, 422, "invalid_input");
        const { status, ...page } = await port.list(token, documentId, before);
        answer(response, GET, status, page);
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
        const revision = revisionOf(params?.revision ?? "");
        if (revision === null || !Value.Check(PUT.contract.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { note } = json.value as { note: string | null };
        const { status } = await port.set(token, documentId, revision, note);
        answer(response, PUT, status, { revision, note });
      },
    },
  ];
}

export function createVersionNotesRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  return createVersionNotesRoutes(createVersionNotes(withActor));
}
