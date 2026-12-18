// GET /api/v1/institution/access-list and /access-list/export (PRISTUP-POPIS-SRV;
// contracts institution.access-list.get and institution.access-list-export.get):
// the monthly review of who holds which access role in the administrator's own
// institution, as a list and as a CSV file of the same rows. One reader
// (server/database/access-list) over app.institution_access_list, which decides
// who may read (ZD401, ZD403) and returns only the session's institution. The
// edge as institution.work-access.get: Sec-Fetch-Site, when sent, exactly one
// same-origin (403), then a live session cookie (401), then the query (422).
// A success, list or file, is recorded once as log_read on the institution in
// the action record, after it is sent; a refusal is not. An answer outside the
// contract, or a throw, is 503 and the throw is reported: never a shorter list.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  ACCESS_LIST_EXPORT_COLUMNS,
  institutionAccessListExportGet,
  institutionAccessListGet,
} from "../../contracts/index.ts";
import {
  createAccessListReader,
  type AccessListReader,
  type AccessListRow,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

export type AccessListOptions = {
  /** KONZ-ZAPIS-SRV: the action record; without it no read is recorded. */
  readonly record?: ActionRecorder;
  /** The day of the file name; tests set it. */
  readonly now?: () => number;
};

const LIST_BODY = institutionAccessListGet.responses[0]!.body!;
const EXPORT_QUERY = institutionAccessListExportGet.request.query!;
const CSV_CONTENT_TYPE = "text/csv; charset=utf-8";

/** The entry of the contract for a row of the reader. */
export function accessListEntryOf(row: AccessListRow) {
  return {
    personId: row.personId,
    name: row.name,
    role: row.role,
    grantedAt: row.grantedAt,
    grantedBy: row.grantedBy,
  };
}

/**
 * One CSV cell, as in the action-log extract (action-log/export.ts, whose
 * folder this one does not reach into): text a spreadsheet would read as a
 * formula (= + - @, a tab or a carriage return first) gets a leading
 * apostrophe, then RFC 4180 quoting with ";" as the separator.
 */
export function csvCell(text: string): string {
  const safe = /^[=+\-@\t\r]/u.test(text) ? `'${text}` : text;
  return /[";\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** One line of the file: the cells of ACCESS_LIST_EXPORT_COLUMNS, null as an empty cell. */
export function accessListLine(row: AccessListRow): string {
  const cells = [
    row.personId,
    row.name?.givenName ?? null,
    row.name?.familyName ?? null,
    row.role,
    row.grantedAt,
    row.grantedBy?.personId ?? null,
    row.grantedBy?.name?.givenName ?? null,
    row.grantedBy?.name?.familyName ?? null,
  ];
  return cells.map((cell) => csvCell(cell ?? "")).join(";");
}

/** The bytes of the file: a byte order mark, the header and the lines, each ended by CRLF. */
export function accessListCsv(rows: readonly AccessListRow[]): Uint8Array {
  const header = ACCESS_LIST_EXPORT_COLUMNS.join(";");
  return new TextEncoder().encode(
    `\uFEFF${[header, ...rows.map(accessListLine)].join("\r\n")}\r\n`,
  );
}

/** True for a read the edge may let through; sends the 403 or 401 itself otherwise. */
function edgeToken(request: IncomingMessage, response: ServerResponse): string | undefined {
  const site = request.headersDistinct["sec-fetch-site"];
  if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
    sendProblem(response, 403, "forbidden");
    return undefined;
  }
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) sendProblem(response, 401, "unauthorized");
  return token;
}

function queryOf(request: IncomingMessage): string {
  const target = request.url ?? "";
  const at = target.indexOf("?");
  return at >= 0 ? target.slice(at + 1) : "";
}

/** Whether the export's query is exactly one format=csv. */
export function exportQueryOk(search: string): boolean {
  const seen: Record<string, string> = {};
  for (const [name, value] of new URLSearchParams(search)) {
    if (Object.hasOwn(seen, name)) return false;
    seen[name] = value;
  }
  return Value.Check(EXPORT_QUERY, seen);
}

export function createAccessListRoute(
  reader: AccessListReader,
  options: AccessListOptions = {},
): Route {
  const contract = institutionAccessListGet;
  return {
    contract,
    async handle(request, response) {
      const token = edgeToken(request, response);
      if (token === undefined) return;
      if (queryOf(request) !== "") return sendProblem(response, 422, "invalid_input");
      try {
        const result = await reader.read(token);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (result.status !== "ok") return sendProblem(response, 503, "unavailable");
        const answer = { entries: result.entries.map(accessListEntryOf) };
        if (!Value.Check(LIST_BODY, answer)) {
          throw new Error("access list: answer outside the contract");
        }
        sendJson(response, 200, answer);
        options.record?.({
          actorKind: "account",
          actorId: result.viewer.userId,
          actorRole: "institution_admin",
          action: "log_read",
          subjectKind: "institution",
          subjectId: result.viewer.institutionId,
          requestId: requestIdOf(response),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        if (!response.headersSent) sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createAccessListExportRoute(
  reader: AccessListReader,
  options: AccessListOptions = {},
): Route {
  const contract = institutionAccessListExportGet;
  const now = options.now ?? Date.now;
  return {
    contract,
    async handle(request, response) {
      const token = edgeToken(request, response);
      if (token === undefined) return;
      if (!exportQueryOk(queryOf(request))) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await reader.read(token);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (result.status !== "ok") return sendProblem(response, 503, "unavailable");
        const bytes = accessListCsv(result.entries);
        const day = new Date(now()).toISOString().slice(0, 10);
        response.writeHead(200, {
          "content-type": CSV_CONTENT_TYPE,
          "content-length": String(bytes.byteLength),
          "content-disposition": `attachment; filename="popis-pristupa-${day}.csv"`,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        });
        response.end(Buffer.from(bytes));
        options.record?.({
          actorKind: "account",
          actorId: result.viewer.userId,
          actorRole: "institution_admin",
          action: "log_read",
          subjectKind: "institution",
          subjectId: result.viewer.institutionId,
          requestId: requestIdOf(response),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        if (!response.headersSent) sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The list and its extract over main's application withActor; server/server.ts mounts them. */
export function createAccessListRoutesFor(
  main: { withActor: WithActor },
  options: AccessListOptions = {},
): Route[] {
  const reader = createAccessListReader(main.withActor);
  return [createAccessListRoute(reader, options), createAccessListExportRoute(reader, options)];
}
