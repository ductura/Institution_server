// RITAM-ROK-SRV, part B (D-338): the administrator reads and sets, per faculty (unit), whether the
// rhythm of typing may be recorded.
//   GET /api/v1/institution/admin/input-rhythm (institution.admin-rhythm-units.get)
//   PUT /api/v1/institution/admin/input-rhythm (institution.admin-rhythm-unit.put)
// The HTTP edge only; who may and which units there are are the database's
// (server/database/rhythm-units). A body the contract does not accept is 422; an
// answer outside the contract, or a throw, is 503 and the throw is reported.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { adminRhythmUnitPut, adminRhythmUnitsGet } from "../../contracts/index.ts";
import {
  createRhythmUnits,
  type RhythmUnitChange,
  type RhythmUnits,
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

type Refused = Exclude<RhythmUnitChange["status"], "written">;
const REFUSED: ReadonlyMap<Refused, number> = new Map([
  ["unauthorized", 401],
  ["forbidden", 403],
  ["invalid_input", 422],
]);

function refused(response: ServerResponse, status: Refused): void {
  sendProblem(response, REFUSED.get(status)!, status);
}

/** Sends the answer the contract accepts; anything else is a reported 503. */
function sendChecked(response: ServerResponse, contract: Route["contract"], answer: unknown): void {
  if (Value.Check(contract.responses[0]!.body!, answer)) return sendJson(response, 200, answer);
  return unavailable(response, contract, new Error("answer outside the contract"));
}

function unavailable(response: ServerResponse, contract: Route["contract"], error: unknown): void {
  reportServerError("route", error, requestIdOf(response), contract.id);
  sendProblem(response, 503, "unavailable");
}

function createAdminRhythmUnitsRoute(port: RhythmUnits): Route {
  const contract = adminRhythmUnitsGet;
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
          return sendChecked(response, contract, { units: result.units });
        }
        if (result.status === "invalid_input") {
          return unavailable(response, contract, new Error("a read refused as invalid"));
        }
        return refused(response, result.status);
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

function createAdminRhythmUnitRoute(port: RhythmUnits): Route {
  const contract = adminRhythmUnitPut;
  return {
    contract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(contract.request.body!, json.value)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const { unitId, enabled } = json.value as { unitId: string | null; enabled: boolean };
      try {
        const result = await port.set(token, unitId, enabled);
        if (result.status !== "written") return refused(response, result.status);
        return sendChecked(response, contract, { unitId, enabled });
      } catch (error) {
        return unavailable(response, contract, error);
      }
    },
  };
}

/** Both routes over one port. */
export function createRhythmUnitRoutes(port: RhythmUnits): Route[] {
  return [createAdminRhythmUnitsRoute(port), createAdminRhythmUnitRoute(port)];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createRhythmUnitRoutesFor(main: { withActor: WithActor }): Route[] {
  return createRhythmUnitRoutes(createRhythmUnits(main.withActor));
}
