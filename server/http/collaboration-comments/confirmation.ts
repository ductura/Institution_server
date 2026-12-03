// SRV-ED-KOM-POTVRDA (Ductus#2063, ED-CIJELI D47): the HTTP edge of
// POST /api/v1/comment-confirmation/{action} (collaboration.comment-confirmation.post).
// The teacher of the work confirms the resolution of a must thread (confirm)
// or sends it back to the student with an optional note (send-back). The edge
// only, in the order of the comments edge: the action (404), the session cookie
// (401), the media type, the bounded body, the shape of the contract and
// exactly the keys of the action, the text rule of the note, then the RPC of
// migration 20261221500000. The database decides the relation (the student
// owner 403, anybody else and a missing thread 404) and the state (409). A log
// line carries the route and one closed code, never the note or the id.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendProblem,
  type Route,
} from "../index.ts";

const CONTRACT = ROUTES.find((route) => route.id === "collaboration.comment-confirmation.post")!;
const BODY = CONTRACT.request.body!;
const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;
const DB_REFUSALS = new Map<string, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
  ["ZD404", [404, "not_found"]],
  ["ZD409", [409, "conflict"]],
  ["ZD422", [422, "invalid_input"]],
]);

/** Each action: its exact keys, sorted, and its one statement. */
export const CONFIRMATION_ACTS = {
  confirm: { keys: ["threadId"], sql: "SELECT collaboration.confirm_comment_thread($1)" },
  "send-back": {
    keys: ["note", "threadId"],
    sql: "SELECT collaboration.send_back_comment_thread($2, $1)",
  },
} as const;
type ConfirmationAction = keyof typeof CONFIRMATION_ACTS;

function isAction(value: string | undefined): value is ConfirmationAction {
  return value !== undefined && Object.hasOwn(CONFIRMATION_ACTS, value);
}

/** A note is null or a comment text on the server's side of the rule: NFC, no control but newline and tab, no bidi. */
function noteWellFormed(value: unknown): boolean {
  return (
    value === null ||
    (typeof value === "string" &&
      value === value.normalize("NFC") &&
      !/\p{Cc}/u.test(value.replace(/[\n\t]/gu, "")) &&
      !BIDI.test(value))
  );
}

async function step(
  tx: ActorTransaction,
  action: ConfirmationAction,
  input: Record<string, unknown>,
) {
  const { keys, sql } = CONFIRMATION_ACTS[action];
  await tx.query(
    sql,
    keys.map((key) => input[key]),
  );
}

export function createCommentConfirmationRouteFor(main: { withActor: WithActor }): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const action = params?.action;
      if (!isAction(action)) return refuse(response, 404, "not_found");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(request, CONTRACT.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(BODY, json.value)) return sendProblem(response, 422, "invalid_input");
      const input = json.value as Record<string, unknown>;
      // The body of the action, not the other one: confirm takes no note, send-back needs one (or null).
      const keys = Object.keys(input).sort();
      const expected: readonly string[] = CONFIRMATION_ACTS[action].keys;
      if (keys.length !== expected.length || keys.some((key, i) => key !== expected[i])) {
        return sendProblem(response, 422, "invalid_input");
      }
      if (action === "send-back" && !noteWellFormed(input.note)) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        await main.withActor(token, (tx) => step(tx, action, input));
        response.writeHead(204, { "cache-control": "no-store" });
        return void response.end();
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const refusal = typeof code === "string" ? DB_REFUSALS.get(code) : undefined;
        if (refusal !== undefined) return sendProblem(response, ...refusal);
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}
