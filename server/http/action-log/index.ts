import { Value } from "@sinclair/typebox/value";

import {
  ACTION_LOG_PAGE,
  ActionLogPage,
  institutionActionLogGet,
  opsActionLogGet,
  studentActionLogGet,
  teacherCourseActionLogGet,
} from "../../contracts/index.ts";
import {
  ACTION_LOG_WINDOW_MS,
  createActionLogReader,
  type ActionLogQuery,
  type ActionLogReader,
  type ActionLogRow,
  type ActionLogView,
  type ActionLogWindow,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";
import { createActionLogExportRoute } from "./export.ts";

// KONZ-CITANJE-SRV: the four reads of the action record (README.md). Each
// route asks the main database for the caller's scope (its own relation),
// then the logs database for one page of its view, then the main database for
// the names of the staff in it. A read of another's entries (institution,
// operator, course) is recorded as log_read after the answer is sent; the own
// view is not, as it reads nothing of another.

const KEYS = new Set(["from", "to", "after"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const CONTRACT = {
  operator: opsActionLogGet,
  institution: institutionActionLogGet,
  course: teacherCourseActionLogGet,
  own: studentActionLogGet,
} as const satisfies Record<ActionLogView, { readonly id: string }>;

export type ActionLogOptions = {
  /** KONZ-ZAPIS-SRV: the action record; without it no read is recorded. */
  readonly record?: ActionRecorder;
};

/**
 * One page of the rows the caller may be shown. A row left out makes room for
 * the next one, so a page is short only at the end of the window.
 */
async function shownPage(
  reader: ActionLogReader,
  token: string,
  view: ActionLogView,
  scope: Parameters<ActionLogReader["rows"]>[1],
  window: ActionLogWindow,
): Promise<ActionLogRow[]> {
  const rows: ActionLogRow[] = [];
  let after = window.after;
  for (;;) {
    const page = await reader.rows(view, scope, { ...window, after });
    rows.push(...(await reader.shown(token, view, page)));
    if (rows.length >= ACTION_LOG_PAGE) return rows.slice(0, ACTION_LOG_PAGE);
    if (page.length < ACTION_LOG_PAGE) return rows;
    after = page.at(-1)!.seq;
  }
}

/**
 * The window of the query, or null: an unknown or repeated key, a value the
 * contract refuses (only days of the calendar), from not before to, or more
 * than 31 days apart.
 */
export function actionLogWindowOf(url: string | undefined): ActionLogWindow | null {
  const params = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
  const keys = [...params.keys()];
  if (keys.some((key) => !KEYS.has(key)) || new Set(keys).size !== keys.length) return null;
  const query = Object.fromEntries(params);
  if (!Value.Check(studentActionLogGet.request.query!, query)) return null;
  const from = new Date(query.from!);
  const to = new Date(query.to!);
  if (!(from.getTime() < to.getTime()) || to.getTime() - from.getTime() > ACTION_LOG_WINDOW_MS) {
    return null;
  }
  return { from, to, after: Number(query.after ?? "0") };
}

function createRoute(
  view: ActionLogView,
  reader: ActionLogReader,
  options: ActionLogOptions,
): Route {
  const contract = CONTRACT[view];
  // The operator's path passes step 8 of the pipeline, whose 401 is "unauthenticated".
  const unauthorized = view === "operator" ? "unauthenticated" : "unauthorized";
  return {
    contract,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, unauthorized);
      let courseId: string | null = null;
      if (view === "course") {
        courseId = params?.courseId ?? "";
        // Another's or a malformed course is the same as none.
        if (!UUID.test(courseId)) return sendProblem(response, 404, "not_found");
      }
      const window = actionLogWindowOf(request.url);
      if (window === null) return sendProblem(response, 422, "invalid_input");
      try {
        const scoped = await reader.scope(token, view, courseId);
        switch (scoped.status) {
          case "ok":
            break;
          case "unauthenticated":
            return sendProblem(response, 401, unauthorized);
          case "forbidden":
            // Only the administrator's and the operator's views refuse; the
            // course is 404 and the own view refuses nobody with a session.
            if (view === "institution" || view === "operator") {
              return sendProblem(response, 403, "forbidden");
            }
            throw new Error("action log: refusal outside the view");
          case "not_found":
            if (view === "course") return sendProblem(response, 404, "not_found");
            throw new Error("action log: not found outside the course");
          default:
            throw new Error(`action log: scope ${scoped.status}`);
        }
        const { scope } = scoped;
        const rows = await shownPage(reader, token, view, scope, window);
        const staff = rows.flatMap((row) =>
          row.actorKind === "account" && row.actorId !== null && row.actorRole !== "student"
            ? [row.actorId]
            : [],
        );
        const names = new Map(
          (await reader.names(token, staff)).map((name) => [
            name.userId,
            { givenName: name.givenName, familyName: name.familyName },
          ]),
        );
        const entries = rows.map((row) => ({
          seq: row.seq,
          at: row.at.toISOString(),
          actorKind: row.actorKind,
          actorId: row.actorId,
          actorRole: row.actorRole,
          actorName:
            row.actorId !== null && row.actorRole !== "student"
              ? (names.get(row.actorId) ?? null)
              : null,
          systemJob: row.systemJob,
          action: row.action,
          subjectKind: row.subjectKind,
          subjectId: row.subjectId,
          requestId: row.requestId,
          sessionId: row.sessionId,
          deviceLabel: row.deviceLabel,
        }));
        const next = rows.length === ACTION_LOG_PAGE ? rows.at(-1)!.seq : null;
        const body = { entries, next };
        if (!Value.Check(ActionLogPage, body))
          throw new Error("action log: page outside the contract");
        sendJson(response, 200, body);
        if (view !== "own") {
          options.record?.({
            actorKind: "account",
            actorId: scope.viewerId,
            actorRole: scope.viewerRole,
            action: "log_read",
            ...(view === "course"
              ? { subjectKind: "course", subjectId: courseId }
              : { subjectKind: "institution", subjectId: scope.institutionId }),
            requestId: requestIdOf(response),
          });
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/**
 * The four reads and the administrator's extract (export.ts) over one reader;
 * tests pass a fake reader and a fake recorder.
 */
export function createActionLogRoutes(
  reader: ActionLogReader,
  options: ActionLogOptions = {},
): Route[] {
  return [
    ...(["operator", "institution", "course", "own"] as const).map((view) =>
      createRoute(view, reader, options),
    ),
    createActionLogExportRoute(reader, options),
  ];
}

/** The five routes over main's withActor and the logs reader; server/server.ts mounts them. */
export function createActionLogRoutesFor(
  main: { withActor: WithActor },
  logsReader: { actionLog: ActionLogQuery },
  options: ActionLogOptions = {},
): Route[] {
  return createActionLogRoutes(
    createActionLogReader(main.withActor, logsReader.actionLog),
    options,
  );
}
