// FAK-10-SRV, part 2a (D-340, D-341): the administrator reads and publishes, per faculty (unit), what
// the faculty writes about AI in students' works, and notes that the source was compared again.
//   GET  /api/v1/institution/admin/ai-records       (institution.admin-ai-records.get)
//   PUT  /api/v1/institution/admin/ai-records       (institution.admin-ai-record.put)
//   POST /api/v1/institution/admin/ai-records/check (institution.admin-ai-record-check.post)
// The HTTP edge only; who may, which units there are and what is a record are the database's
// (server/database/ai-records). The words that may stand only in a quote are read here, before the
// database. An answer outside the contract, or a throw, is 503 and the throw is reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import {
  adminAiRecordCheckPost,
  adminAiRecordPut,
  adminAiRecordsGet,
  type AiRecordCheckInput,
  type AiRecordInput,
} from "../../contracts/index.ts";
import {
  type AiRecordChange,
  type AiRecords,
  createAiRecords,
  type WithActor,
} from "../../database/index.ts";
import { unquotedTerms } from "../../institution/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  sendProblemWith,
  type Route,
} from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;

type Refused = Exclude<AiRecordChange["status"], "written">;
const REFUSED: ReadonlyMap<Refused, number> = new Map([
  ["unauthorized", 401],
  ["forbidden", 403],
  ["conflict", 409],
  ["invalid_input", 422],
]);

function refused(response: ServerResponse, status: Refused): void {
  sendProblem(response, REFUSED.get(status)!, status);
}

function unavailable(response: ServerResponse, contract: Route["contract"], error: unknown): void {
  reportServerError("route", error, requestIdOf(response), contract.id);
  sendProblem(response, 503, "unavailable");
}

/** Sends the answer the contract accepts; anything else is a reported 503. */
function sendChecked(response: ServerResponse, contract: Route["contract"], answer: unknown): void {
  if (Value.Check(contract.responses[0]!.body!, answer)) return sendJson(response, 200, answer);
  return unavailable(response, contract, new Error("answer outside the contract"));
}

/** The session and the body the contract accepts; undefined when the refusal is already sent. */
async function readMutation(
  contract: Route["contract"],
  request: IncomingMessage,
  response: ServerResponse,
): Promise<{ token: string; body: unknown } | undefined> {
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) return void refuse(response, 401, "unauthorized");
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return void refuse(response, 415, "unsupported_media_type");
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) return void refuse(response, raw.status, raw.reason);
  const json = parseJson(raw.bytes);
  if (!json.ok) return void sendProblem(response, 400, "invalid_json");
  if (!Value.Check(contract.request.body!, json.value)) {
    return void sendProblem(response, 422, "invalid_input");
  }
  return { token, body: json.value };
}

function createListRoute(port: AiRecords): Route {
  const contract = adminAiRecordsGet;
  return {
    contract,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const result = await port.list(token);
        if (result.status === "ok") {
          const units = result.units.map(({ record, ...unit }) => {
            if (record === null) return { ...unit, record };
            const { content, ...rest } = record;
            return { ...unit, record: { ...rest, ...content } };
          });
          return sendChecked(response, contract, { units });
        }
        if (result.status === "unauthorized" || result.status === "forbidden") {
          return refused(response, result.status);
        }
        return unavailable(response, contract, new Error(`a read refused as ${result.status}`));
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

const INVALID_RECORD = adminAiRecordPut.errors.find((e) => e.code === "invalid_input")!;

function createPublishRoute(port: AiRecords): Route {
  const contract = adminAiRecordPut;
  return {
    contract,
    async handle(request, response) {
      const read = await readMutation(contract, request, response);
      if (read === undefined) return;
      const { unitId, expectedVersion, documents, items } = read.body as Static<
        typeof AiRecordInput
      >;
      const unquoted = unquotedTerms(items);
      if (unquoted.length > 0) {
        return sendProblemWith(response, INVALID_RECORD, { unquoted });
      }
      try {
        const result = await port.publish(read.token, unitId, expectedVersion, {
          documents,
          items,
        });
        if (result.status !== "written") return refused(response, result.status);
        return sendChecked(response, contract, { unitId, version: result.version });
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

function createCheckRoute(port: AiRecords): Route {
  const contract = adminAiRecordCheckPost;
  return {
    contract,
    async handle(request, response) {
      const read = await readMutation(contract, request, response);
      if (read === undefined) return;
      const { unitId, version } = read.body as Static<typeof AiRecordCheckInput>;
      try {
        const result = await port.check(read.token, unitId, version);
        if (result.status !== "written") return refused(response, result.status);
        return sendChecked(response, contract, { unitId, version, checkedAt: result.checkedAt });
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

/** The three routes over one port. */
export function createAiRecordRoutes(port: AiRecords): Route[] {
  return [createListRoute(port), createPublishRoute(port), createCheckRoute(port)];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createAiRecordRoutesFor(main: { withActor: WithActor }): Route[] {
  return createAiRecordRoutes(createAiRecords(main.withActor));
}
