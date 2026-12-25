// GET /api/v1/institution/action-log/export (PRAVO-ZAPISNIK-IZVADAK,
// institution.action-log-export.get): the administrator's extract of the
// action record of the own institution as one CSV file. The same reader as
// institution.action-log.get (index.ts): the main database decides the scope
// once (app.action_log_scope), the logs database gives the pages one after
// another (public.scoped_action_records), the main database names the staff
// of each page. Nothing is sent until the whole window is read: a page the
// reader cannot vouch for is 503, never a shorter file, and a window with more
// than ACTION_LOG_EXPORT_MAX entries is 422 too_large. One extract is recorded
// once, as log_read on the institution, after the file is sent.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  ACTION_LOG_EXPORT_COLUMNS,
  ACTION_LOG_EXPORT_MAX,
  ACTION_LOG_PAGE,
  institutionActionLogExportGet,
} from "../../contracts/index.ts";
import {
  ACTION_LOG_WINDOW_MS,
  type ActionLogReader,
  type ActionLogRow,
  type ActionLogWindow,
} from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendProblem, type Route } from "../index.ts";

const KEYS = new Set(["from", "to", "format"]);

/** The window of the export's query, or null (the same bounds as the read, format csv). */
export function exportWindowOf(url: string | undefined): ActionLogWindow | null {
  const params = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
  const keys = [...params.keys()];
  if (keys.some((key) => !KEYS.has(key)) || new Set(keys).size !== keys.length) return null;
  const query = Object.fromEntries(params);
  if (!Value.Check(institutionActionLogExportGet.request.query!, query)) return null;
  const from = new Date(query.from!);
  const to = new Date(query.to!);
  if (!(from.getTime() < to.getTime()) || to.getTime() - from.getTime() > ACTION_LOG_WINDOW_MS) {
    return null;
  }
  return { from, to, after: 0 };
}

const CSV_CONTENT_TYPE = "text/csv; charset=utf-8";

/**
 * One CSV cell, as in the teacher's export (teacher-submissions/status-export-
 * file.ts, whose folder this one may not reach into): text a spreadsheet would
 * read as a formula (= + - @, a tab or a carriage return first) gets a leading
 * apostrophe, then RFC 4180 quoting with ";" as the separator.
 */
export function csvCell(text: string): string {
  const safe = /^[=+\-@\t\r]/u.test(text) ? `'${text}` : text;
  return /[";\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

type Name = { readonly givenName: string; readonly familyName: string };

/** One line of the file: the cells of ACTION_LOG_EXPORT_COLUMNS, null as an empty cell. */
export function exportLine(row: ActionLogRow, name: Name | null): string {
  const cells = [
    String(row.seq),
    row.at.toISOString(),
    row.actorKind,
    row.actorId,
    row.actorRole,
    name?.givenName ?? null,
    name?.familyName ?? null,
    row.systemJob,
    row.action,
    row.subjectKind,
    row.subjectId,
    row.requestId,
    row.sessionId,
    row.deviceLabel,
  ];
  return cells.map((cell) => csvCell(cell ?? "")).join(";");
}

/** The bytes of the file: a byte order mark, the header and the lines, each ended by CRLF. */
export function exportCsv(lines: readonly string[]): Uint8Array {
  const header = ACTION_LOG_EXPORT_COLUMNS.join(";");
  return new TextEncoder().encode(`﻿${[header, ...lines].join("\r\n")}\r\n`);
}

function sendFile(response: ServerResponse, window: ActionLogWindow, bytes: Uint8Array): void {
  const day = (date: Date) => date.toISOString().slice(0, 10);
  response.writeHead(200, {
    "content-type": CSV_CONTENT_TYPE,
    "content-length": String(bytes.byteLength),
    "content-disposition": `attachment; filename="zapisnik-radnji-${day(window.from)}-${day(window.to)}.csv"`,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(Buffer.from(bytes));
}

const TOO_LARGE = Symbol("too large");

/** Every line of the window, page after page, or TOO_LARGE past the bound. */
async function readAll(
  reader: ActionLogReader,
  token: string,
  scope: Parameters<ActionLogReader["rows"]>[1],
  window: ActionLogWindow,
): Promise<string[] | typeof TOO_LARGE> {
  const lines: string[] = [];
  let after = 0;
  for (;;) {
    const page = await reader.rows("institution", scope, { ...window, after });
    const rows = await reader.shown(token, "institution", page);
    if (lines.length + rows.length > ACTION_LOG_EXPORT_MAX) return TOO_LARGE;
    const staff = rows.flatMap((row) =>
      row.actorKind === "account" && row.actorId !== null && row.actorRole !== "student"
        ? [row.actorId]
        : [],
    );
    const names = new Map(
      (await reader.names(token, staff)).map((name) => [name.userId, name] as const),
    );
    for (const row of rows) {
      const named = row.actorId !== null && row.actorRole !== "student";
      lines.push(exportLine(row, named ? (names.get(row.actorId!) ?? null) : null));
    }
    if (page.length < ACTION_LOG_PAGE) return lines;
    after = page.at(-1)!.seq;
  }
}

export type ActionLogExportOptions = {
  /** KONZ-ZAPIS-SRV: the action record; without it the extract is not recorded. */
  readonly record?: ActionRecorder;
};

/** The administrator's extract over the reader of the action-log reads. */
export function createActionLogExportRoute(
  reader: ActionLogReader,
  options: ActionLogExportOptions = {},
): Route {
  const contract = institutionActionLogExportGet;
  return {
    contract,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const window = exportWindowOf(request.url);
      if (window === null) return sendProblem(response, 422, "invalid_input");
      try {
        const scoped = await reader.scope(token, "institution", null);
        if (scoped.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (scoped.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (scoped.status !== "ok") throw new Error(`action log export: scope ${scoped.status}`);
        const { scope } = scoped;
        const lines = await readAll(reader, token, scope, window);
        if (lines === TOO_LARGE) return sendProblem(response, 422, "too_large");
        sendFile(response, window, exportCsv(lines));
        options.record?.({
          actorKind: "account",
          actorId: scope.viewerId,
          actorRole: scope.viewerRole,
          action: "log_read",
          subjectKind: "institution",
          subjectId: scope.institutionId,
          requestId: requestIdOf(response),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}
