// SRV-OBAV-ARHIVA (Ductus#2063, Daniel 3. 12.): the archive, the snooze and the muted kinds of
// notifications, kept per account on the server so they follow the account on every device
// (replaces the bell's localStorage, WEB#1453).
//
//   POST /api/v1/notifications/{id}/archive   the recipient archives their own notification
//   POST /api/v1/notifications/{id}/restore   back into the inbox: not archived, not snoozed
//   POST /api/v1/notifications/{id}/snooze    {until}: put away until a time
//   GET and PUT /api/v1/notifications/muted-kinds   the account's own muted kinds (published kinds)
//   GET and PUT /api/v1/notifications/muted-kinds/all   the same over every kind (NF-N-OBAV-SRV)
//
// The session decides who asks; the database decides the relation (C-23): somebody else's, an
// unknown and a malformed notification read the same 404. The audit trail is written by the
// database in the same transaction as the change. Every answer is checked against its contract.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { NotificationId, ROUTES } from "../contracts/index.ts";
import {
  createNotifications,
  type MutedKindsAnswer,
  type NotificationStateChange,
  type WithActor,
} from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { parseJson } from "./request-json.ts";
import { type Route, sendJson } from "./router.ts";
import { refuse } from "./security-headers.ts";

const BODY_TIMEOUT_MS = 5_000;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  if (contract === undefined) throw new Error(`no contract ${id}`);
  return contract;
}
const ARCHIVE = contractOf("notifications.archive.post");
const RESTORE = contractOf("notifications.restore.post");
const SNOOZE = contractOf("notifications.snooze.post");
const MUTED_GET = contractOf("notifications.muted-kinds.get");
const MUTED_PUT = contractOf("notifications.muted-kinds.put");
const MUTED_ALL_GET = contractOf("notifications.muted-kinds-all.get");
const MUTED_ALL_PUT = contractOf("notifications.muted-kinds-all.put");
const bodyOf = (contract: typeof MUTED_GET) => {
  const body = contract.responses.find((r) => r.status === 200)?.body;
  if (body === undefined) throw new Error(`no answer of ${contract.id}`);
  return body;
};

type Port = Pick<
  ReturnType<typeof createNotifications>,
  | "archive"
  | "restore"
  | "snooze"
  | "mutedKinds"
  | "setMutedKinds"
  | "mutedKindsAll"
  | "setMutedKindsAll"
>;

/** A notification id as the database keeps it; null for anything malformed. */
const idOf = (segment: string | undefined): string | null =>
  Value.Check(NotificationId, segment) ? (segment as string).toLowerCase() : null;

async function guarded(
  response: ServerResponse,
  id: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  }
}

function sendChange(response: ServerResponse, change: NotificationStateChange): void {
  if (change === "unauthorized") return sendProblem(response, 401, "unauthorized");
  if (change === "not_found") return sendProblem(response, 404, "not_found");
  if (change === "invalid_input") return sendProblem(response, 422, "invalid_input");
  response.writeHead(204, { "cache-control": "no-store" });
  response.end();
}

function sendKinds(
  response: ServerResponse,
  contract: typeof MUTED_GET,
  answer: MutedKindsAnswer,
): void {
  const id = contract.id;
  if (answer.status !== "read")
    return answer.status === "unauthorized"
      ? sendProblem(response, 401, "unauthorized")
      : sendProblem(response, 422, "invalid_input");
  const body = { kinds: [...answer.kinds] };
  if (Value.Check(bodyOf(contract), body)) return sendJson(response, 200, body);
  reportServerError("route", new Error("answer outside the contract"), requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

/** One JSON content type, nothing else. */
function isJson(request: IncomingMessage): boolean {
  const types = request.headersDistinct["content-type"];
  return (
    types?.length === 1 && types[0]?.split(";")[0]?.trim().toLowerCase() === "application/json"
  );
}

/** The body of a JSON mutation checked against its contract, or the refusal already sent. */
async function jsonBody(
  request: IncomingMessage,
  response: ServerResponse,
  contract: typeof SNOOZE,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  if (!isJson(request)) {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  if (!Value.Check(contract.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return { ok: false };
  }
  return { ok: true, value: json.value };
}

/** archive and restore: a session, an empty body, a well-formed id, then the database. */
function bodilessChange(
  contract: typeof ARCHIVE,
  run: (token: string, id: string) => Promise<NotificationStateChange>,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const id = idOf(params?.id);
      if (id === null) return refuse(response, 404, "not_found");
      const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      await guarded(response, contract.id, async () => sendChange(response, await run(token, id)));
    },
  };
}

/** The date of an instant exists (no 31 February), which Date alone would roll over. */
function onCalendar(instant: string): boolean {
  const [year, month, day] = instant.slice(0, 10).split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** A GET is same-origin or carries no Sec-Fetch-Site. */
function sameOrigin(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site === undefined || (site.length === 1 && site[0] === "same-origin");
}

/** GET and PUT of the account's muted kinds, over the kinds of their contract. */
function mutedKindsRoutes(
  get: typeof MUTED_GET,
  put: typeof MUTED_PUT,
  read: (token: string) => Promise<MutedKindsAnswer>,
  write: (token: string, kinds: readonly string[]) => Promise<MutedKindsAnswer>,
): Route[] {
  return [
    {
      contract: get,
      async handle(request, response) {
        if (!sameOrigin(request)) return sendProblem(response, 403, "forbidden");
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        await guarded(response, get.id, async () => sendKinds(response, get, await read(token)));
      },
    },
    {
      contract: put,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await jsonBody(request, response, put);
        if (!body.ok) return;
        const { kinds } = body.value as { kinds: string[] };
        if (new Set(kinds).size !== kinds.length)
          return sendProblem(response, 422, "invalid_input");
        await guarded(response, put.id, async () =>
          sendKinds(response, put, await write(token, kinds)),
        );
      },
    },
  ];
}

export function createNotificationsArchiveRoutes(port: Port): Route[] {
  return [
    bodilessChange(ARCHIVE, (token, id) => port.archive(token, id)),
    bodilessChange(RESTORE, (token, id) => port.restore(token, id)),
    {
      contract: SNOOZE,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await jsonBody(request, response, SNOOZE);
        if (!body.ok) return;
        const id = idOf(params?.id);
        if (id === null) return sendProblem(response, 404, "not_found");
        const until = new Date((body.value as { until: string }).until);
        // The window (later than now, at most 30 days ahead) is checked by the database against its
        // own clock; here only an instant that does not exist (31 February) is refused.
        if (
          !onCalendar((body.value as { until: string }).until) ||
          !Number.isFinite(until.getTime())
        )
          return sendProblem(response, 422, "invalid_input");
        await guarded(response, SNOOZE.id, async () =>
          sendChange(response, await port.snooze(token, id, until)),
        );
      },
    },
    ...mutedKindsRoutes(
      MUTED_GET,
      MUTED_PUT,
      (token) => port.mutedKinds(token),
      (token, kinds) => port.setMutedKinds(token, kinds),
    ),
    // NF-N-OBAV-SRV: the same over every kind, the kinds of the work-events list included.
    ...mutedKindsRoutes(
      MUTED_ALL_GET,
      MUTED_ALL_PUT,
      (token) => port.mutedKindsAll(token),
      (token, kinds) => port.setMutedKindsAll(token, kinds),
    ),
  ];
}

/** The seven routes over main's application withActor. */
export function createNotificationsArchiveRoutesFor(main: { withActor: WithActor }): Route[] {
  return createNotificationsArchiveRoutes(createNotifications(main.withActor));
}
