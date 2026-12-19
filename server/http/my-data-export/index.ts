// POST-SRV-MOJI-PODACI (Daniel 12. 12. 2026., settings and sounds): the
// download of the caller's own data for every role (contracts
// profile.my-data-exports.post and profile.my-data-export.get), after the
// pattern of the student data export (../student-data-export).
//
// The request goes through the shared origin layer and the JSON body reader.
// The server makes the one-time link token (32 random bytes, base64url) and
// the database keeps only its SHA-256; the token is in the 201 answer and
// nowhere else. A second open export is 409, a fourth request within 24 hours
// 429, each with its reason and catalogue key; anything the contract does not
// name is 503.
//
// The download needs no session: the link alone carries the right. The link
// is used, the data read and the package built in one transaction, so a
// package that cannot be built leaves the link unused (503). Nothing is
// stored: the package exists only in this answer. A used, expired, unknown or
// malformed link is the same 410.
import { createHash, randomBytes } from "node:crypto";

import { Value } from "@sinclair/typebox/value";

import {
  MY_DATA_EXPORT_ALREADY_OPEN,
  MY_DATA_EXPORT_ALREADY_OPEN_KEY,
  MY_DATA_EXPORT_DAILY_LIMIT,
  MY_DATA_EXPORT_DAILY_LIMIT_KEY,
  ROUTES,
} from "../../contracts/index.ts";
import { createMyDataExports, type MyDataExports, type WithActor } from "../../database/index.ts";
import { recordActivity } from "../../session/index.ts";

import {
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  sendProblemWith,
  type Route,
} from "../index.ts";

import { MY_DATA_FILENAME, myDataPackage } from "./package.ts";

const LINK_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  if (contract === undefined) throw new Error(`no contract ${id}`);
  const body = contract.responses.find((r) => r.status === 201)?.body;
  return { contract, body };
}

/** The SHA-256 of the link token, as the database keeps it. */
const linkTokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest();

export type MyDataExportRouteOptions = {
  readonly exports: MyDataExports;
  /** Session activity for an accepted request (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
  /** For tests: the 32 bytes of the link token (default randomBytes). */
  readonly randomToken?: () => Uint8Array;
  /** For tests: when the data are read (default the clock). */
  readonly now?: () => Date;
};

function requestRoute(options: MyDataExportRouteOptions): Route {
  const { contract, body } = contractOf("profile.my-data-exports.post");
  const input = contract.request.body!;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const specOf = (status: number) => {
    const spec = contract.errors.find((candidate) => candidate.status === status);
    if (spec === undefined) throw new Error(`no ${status} of ${contract.id}`);
    return spec;
  };
  const openConflict = specOf(409);
  const dailyLimit = specOf(429);
  return {
    contract,
    async handle(request, response) {
      const read = await readInstitutionJson(
        request,
        response,
        [],
        contract.request.maxBodyBytes!,
        timeoutMs,
      );
      if (read === null) return;
      if (!Value.Check(input, read.value)) return sendProblem(response, 422, "invalid_input");
      try {
        const token = Buffer.from(options.randomToken?.() ?? randomBytes(32)).toString("base64url");
        const result = await options.exports.request(read.token, linkTokenHash(token));
        if (result.status === "conflict") {
          return sendProblemWith(response, openConflict, {
            reason: MY_DATA_EXPORT_ALREADY_OPEN,
            reasonKey: MY_DATA_EXPORT_ALREADY_OPEN_KEY,
          });
        }
        if (result.status === "too_many") {
          return sendProblemWith(response, dailyLimit, {
            reason: MY_DATA_EXPORT_DAILY_LIMIT,
            reasonKey: MY_DATA_EXPORT_DAILY_LIMIT_KEY,
          });
        }
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
        if (result.status === "ok") {
          const answer = { exportId: result.exportId, token, expiresAt: result.expiresAt };
          if (Value.Check(body!, answer)) {
            // The token is in this answer only; sendJson states no-store.
            sendJson(response, 201, answer);
            void options.recordActivity(read.token).catch(() => undefined);
            return;
          }
        }
        reportServerError(
          "route",
          new Error(`answer outside the contract (${result.status})`),
          requestIdOf(response),
          contract.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

function downloadRoute(options: MyDataExportRouteOptions): Route {
  const { contract } = contractOf("profile.my-data-export.get");
  const now = options.now ?? (() => new Date());
  return {
    contract,
    async handle(_request, response, params) {
      const linkToken = params?.token ?? "";
      if (!LINK_TOKEN.test(linkToken)) return sendProblem(response, 410, "not_allowed");
      try {
        const result = await options.exports.consume(
          linkTokenHash(linkToken),
          (contents, exportId) => myDataPackage(contents, exportId, now().toISOString()),
        );
        if (result.status === "gone" || result.status === "invalid") {
          return sendProblem(response, 410, "not_allowed");
        }
        if (result.status !== "ok") return sendProblem(response, 503, "unavailable");
        const bytes = result.value;
        response.writeHead(200, {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${MY_DATA_FILENAME}"`,
          "cache-control": "private, no-store",
          "content-length": String(bytes.byteLength),
          "x-content-type-options": "nosniff",
          "x-content-sha256": createHash("sha256").update(bytes).digest("hex"),
        });
        response.end(Buffer.from(bytes));
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The request and the download over one port. */
export function createMyDataExportRoutes(options: MyDataExportRouteOptions): Route[] {
  return [requestRoute(options), downloadRoute(options)];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createMyDataExportRoutesFor(main: { withActor: WithActor }): Route[] {
  return createMyDataExportRoutes({
    exports: createMyDataExports(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}

export { escapeHtml, myDataHtml, myDataPackage, MY_DATA_FILENAME } from "./package.ts";
