// NF-N-SKUPNO-SRV (Ductus#2064): the HTTP edge of the teacher's actions on hand-picked students
// or works of one assignment (teacher.deadline-extension-some.post,
// teacher.returns-for-revision.post, teacher.comments-publish.post). The rules are the
// database's; each port runs the whole request in one transaction (server/database).
//
// The edge is the same for all three: no session 401; a content type other than JSON 415; a body
// that is not JSON 400; a body the contract does not accept, or a repeated id, 422; a malformed
// assignment id, and every refusal of the port, 404 (C-23); an answer outside the contract, or a
// throw, 503 and the throw is reported, never a part of the items.
//
// requestKey: the first answer of a key is kept for 24 hours under the session and the route, with
// the digest of the body it answered. The same key with the same body answers it again without
// asking the port; with another body it is 409, nothing written. A request still running is awaited, so two
// at once write once. Only a 200 is kept: a refusal or a failure forgets the key. The memory is
// the process's, bounded to REPLAY_LIMIT keys and REPLAY_BOUNDS: the keys and the size of the
// answers of one account, over all its sessions, and the size of all of them. The oldest leave
// first, and an answer above the bound of one account is not kept. A repeat the memory no longer
// holds asks the port again, and the port writes nothing twice: an extended student is then
// not_later, a returned work not_submitted, a published work no_drafts, each reported as its item.
import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** How long a key is kept, and how many keys at most. */
export const REPLAY_TTL_MS = 24 * 60 * 60 * 1000;
export const REPLAY_LIMIT = 10_000;

export type ReplayBounds = {
  readonly keysPerAccount: number;
  readonly sizePerAccount: number;
  readonly size: number;
};

/** The bounds of the kept answers of one route; sizes as sizeOf counts them. */
export const REPLAY_BOUNDS: ReplayBounds = {
  keysPerAccount: 100,
  sizePerAccount: 4 * 1024 * 1024,
  size: 64 * 1024 * 1024,
};

/** Two bytes for each character of the answer as JSON, and the entry itself. */
const ENTRY_SIZE = 1024;
const sizeOf = (body: unknown): number => ENTRY_SIZE + 2 * (JSON.stringify(body)?.length ?? 0);
const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** What the port answered: the items, or the problem of the whole request. */
export type BulkAnswer =
  | { readonly status: 200; readonly body: unknown }
  | { readonly status: 401 | 404 | 409 | 422; readonly code: string };

type Entry = {
  /** The digest of the body. */
  readonly body: string;
  readonly answer: Promise<BulkAnswer>;
  readonly until: number;
  /** Set once the answer is kept: whose it is and what it counts for. */
  kept?: { readonly account: string; readonly size: number };
};
type Held = { readonly keys: Set<string>; size: number };

export type ReplayCache = {
  /**
   * The kept answer of the key, or compute's; conflict when the key answered another body.
   * accountOf is asked only for an answer to keep, and must not throw.
   */
  run(
    key: string,
    body: string,
    compute: () => Promise<BulkAnswer>,
    accountOf?: () => Promise<string>,
  ): Promise<BulkAnswer | "conflict">;
};

export function createReplayCache(
  now: () => number = Date.now,
  limit = REPLAY_LIMIT,
  ttlMs = REPLAY_TTL_MS,
  bounds: ReplayBounds = REPLAY_BOUNDS,
): ReplayCache {
  // In the order of asking, which is also the order of expiry.
  const entries = new Map<string, Entry>();
  const accounts = new Map<string, Held>();
  let total = 0;

  function drop(key: string): void {
    const kept = entries.get(key)?.kept;
    entries.delete(key);
    const held = kept && accounts.get(kept.account);
    if (!kept || !held) return;
    total -= kept.size;
    held.size -= kept.size;
    held.keys.delete(key);
    if (held.keys.size === 0) accounts.delete(kept.account);
  }

  function keep(key: string, entry: Entry, account: string, size: number): void {
    // Already gone: it left for a newer key while it was running.
    if (entries.get(key) !== entry) return;
    if (size > bounds.sizePerAccount || size > bounds.size) return drop(key);
    const held = accounts.get(account) ?? { keys: new Set<string>(), size: 0 };
    accounts.set(account, held);
    entry.kept = { account, size };
    held.keys.add(key);
    held.size += size;
    total += size;
    for (const own of held.keys) {
      if (held.keys.size <= bounds.keysPerAccount && held.size <= bounds.sizePerAccount) break;
      drop(own);
    }
    for (const [other, { kept }] of entries) {
      if (total <= bounds.size) break;
      // A request still running counts for nothing yet and must stay, so that it writes once.
      if (kept !== undefined) drop(other);
    }
  }

  return {
    async run(key, body, compute, accountOf = async () => "") {
      const at = now();
      const digest = digestOf(body);
      const known = entries.get(key);
      if (known !== undefined && known.until > at) {
        if (known.body !== digest) return "conflict";
        return known.answer;
      }
      drop(key);
      for (const [oldest, { until }] of entries) {
        if (until > at && entries.size < limit) break;
        drop(oldest);
      }
      const answer = compute();
      const entry: Entry = { body: digest, answer, until: at + ttlMs };
      entries.set(key, entry);
      const forget = () => {
        if (entries.get(key) === entry) drop(key);
      };
      try {
        const settled = await answer;
        if (settled.status !== 200) forget();
        else keep(key, entry, await accountOf(), sizeOf(settled.body));
        return settled;
      } catch (error) {
        forget();
        throw error;
      }
    },
  };
}

export type AccountOf = (token: string) => Promise<string>;

export type BulkRouteSpec<Sent> = {
  readonly contractId: string;
  /** The ids of the body that must be distinct, as compared. */
  readonly idsOf: (sent: Sent) => readonly string[];
  /** The body as kept for the key: the ids as compared, nothing of the session. */
  readonly canonical: (sent: Sent) => unknown;
  readonly run: (token: string, assignmentId: string, sent: Sent) => Promise<BulkAnswer>;
  /** The account of the session, which its kept answers count for; without it, the session. */
  readonly accountOf?: AccountOf | undefined;
  /**
   * KONZ-NASTAVA-SRV: after an answer of 200 is sent, once per computed answer (never for a
   * replay of a kept one): the action record of what was done.
   */
  readonly after?: (
    token: string,
    response: ServerResponse,
    assignmentId: string,
    body: unknown,
  ) => void;
};

/** One of the three routes over its port, with its own memory of keys. */
export function bulkRoute<Sent extends { requestKey: string }>(
  spec: BulkRouteSpec<Sent>,
  replay: ReplayCache = createReplayCache(),
): Route {
  const contract = ROUTES.find((route) => route.id === spec.contractId);
  const input = contract?.request.body;
  const answerSchema: TSchema | undefined = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || input === undefined || answerSchema === undefined) {
    throw new Error(`no contract ${spec.contractId}`);
  }
  return {
    contract,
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
      const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(input, json.value)) return sendProblem(response, 422, "invalid_input");
      const sent = json.value as Sent;
      const ids = spec.idsOf(sent);
      if (new Set(ids).size !== ids.length) return sendProblem(response, 422, "invalid_input");
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      const assignment = assignmentId.toLowerCase();
      const session = digestOf(token);
      const key = [session, contract.id, sent.requestKey.toLowerCase()].join(" ");
      const body = JSON.stringify([assignment, spec.canonical(sent)]);
      try {
        let computed = false;
        const answer = await replay.run(
          key,
          body,
          () => {
            computed = true;
            return spec.run(token, assignment, sent);
          },
          async () => {
            // The action is done: a failed read of the account must not turn it into a 503.
            try {
              return (await spec.accountOf?.(token)) ?? session;
            } catch (error) {
              reportServerError("route", error, requestIdOf(response), contract.id);
              return session;
            }
          },
        );
        if (answer === "conflict") return sendProblem(response, 409, "conflict");
        if (answer.status !== 200) return sendProblem(response, answer.status, answer.code);
        if (Value.Check(answerSchema, answer.body)) {
          sendJson(response, 200, answer.body);
          if (computed) spec.after?.(token, response, assignment, answer.body);
          return;
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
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
