import { Value } from "@sinclair/typebox/value";

import { opsEventsGet } from "../../contracts/index.ts";
import {
  OPERATOR_LOG_PAGE,
  type ActorReader,
  type OperatorLogReader,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const KEYS = new Set(["from", "to", "after"]);
/** The longest window: 24 hours, exactly 24 allowed. */
const WINDOW_MS = 24 * 60 * 60 * 1000;

type Window = { readonly from: Date; readonly to: Date; readonly after: number };

/**
 * The window of the query, or null: an unknown or repeated key, a value the
 * contract refuses (its pattern holds only days of the calendar), from not
 * before to or more than 24 hours apart.
 */
function windowOf(url: string | undefined): Window | null {
  const params = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
  const keys = [...params.keys()];
  if (keys.some((key) => !KEYS.has(key)) || new Set(keys).size !== keys.length) return null;
  const query = Object.fromEntries(params);
  if (!Value.Check(opsEventsGet.request.query, query)) return null;
  const from = new Date(query.from!);
  const to = new Date(query.to!);
  if (!(from.getTime() < to.getTime()) || to.getTime() - from.getTime() > WINDOW_MS) return null;
  return { from, to, after: Number(query.after ?? "0") };
}

/**
 * GET /api/v1/ops/events (DAN-843-2): the operator's read of the log over
 * public.operator_log. An operator path: step 8 of the pipeline lets only a
 * listed operator with a confirmed second factor reach this handler. The
 * handler adds the same-origin read, the window of the query and the page as
 * the contract has it; any row it cannot vouch for makes the answer 503.
 *
 * The logs database knows no session, so before the read the handler asks the
 * main database whether the session is still live (app.current_actor(), as
 * every other route over withActor): a closed or expired session is 401 even
 * where step 8 is given ports that do not ask (tests/db/logout-old-cookie).
 */
export function createOpsEventsRouteFor(
  { operatorLog }: { operatorLog: OperatorLogReader },
  { actorReader }: { actorReader: Pick<ActorReader, "currentActor"> },
): Route {
  return {
    contract: opsEventsGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthenticated");
      const window = windowOf(request.url);
      if (window === null) return sendProblem(response, 422, "invalid_input");
      try {
        const { userId } = await actorReader.currentActor(token);
        if (userId === null) return sendProblem(response, 401, "unauthenticated");
        const rows = await operatorLog(window);
        const events = rows.map((row) => ({
          seq: row.seq,
          at: row.at.toISOString(),
          kind: row.kind,
          requestId: row.requestId,
          accountKind: row.accountKind,
          fields: row.fields,
        }));
        const next = events.length === OPERATOR_LOG_PAGE ? events.at(-1)!.seq : null;
        const body = { events, next };
        const success = opsEventsGet.responses[0];
        if (!Value.Check(success.body, body)) throw new Error("invalid operator log page");
        sendJson(response, success.status, body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), opsEventsGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}
