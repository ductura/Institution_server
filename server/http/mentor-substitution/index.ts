// NF-A-MENTOR-ZAMJENA-SRV (Ductus#2071): the HTTP edge of a mentor's temporary substitute
// (mentorship.substitution.post, mentorship.substitutions.get, mentorship.substitution-decision.post,
// mentorship.substitution-end.post) and of the student's notices
// (mentorship.substitute-notices.list.get), exactly as their contracts stand. The mentorship and the
// substitution come only from the path, the substitute, the period and the decision only from the
// body, the caller and the institution only from the session; who may is the SECURITY DEFINER RPC's
// (migration 20261223590000). The mutations: the session cookie (401), the path id a UUID (422 for
// the proposal and the decision, 404 for the end, as its contract), then the media type (415), the
// bounded body (413, 408, 400), strict JSON (400) and exactly the contract's body (422); origin is
// pipeline step 7. A log line carries the route and the error, never an id.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  MENTOR_SUBSTITUTE_NOTICES_PAGE_SIZE,
  MentorSubstituteNotificationsPage,
  MentorSubstitutionList,
  mentorSubstitutionRoutes,
} from "../../contracts/index.ts";
import {
  createMentorSubstitutionStore,
  type MentorSubstitutionStore,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  decodeOnce,
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const [PROPOSE, LIST, DECIDE, END, NOTICES] = mentorSubstitutionRoutes;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** An instant as the contract takes it: UTC with milliseconds. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

type Refusals = ReadonlyMap<unknown, readonly [number, string]>;
const REFUSALS: Refusals = new Map<unknown, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
  ["ZD404", [404, "not_found"]],
  ["ZD409", [409, "conflict"]],
  ["ZD422", [422, "invalid_input"]],
]);
/** The proposal and the end declare no 403: a refusal there reads as not there. */
const NO_FORBIDDEN: Refusals = new Map([...REFUSALS, ["ZD403", [404, "not_found"]]]);

function codeOf(error: unknown): unknown {
  try {
    return error && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function failure(response: ServerResponse, error: unknown, operation: string, refusals: Refusals) {
  const refusal = refusals.get(codeOf(error));
  if (refusal !== undefined) return sendProblem(response, refusal[0], refusal[1]);
  reportServerError("route", error, requestIdOf(response), operation);
  sendProblem(response, 503, "unavailable");
}

/** A real instant in the contract's form: the pattern alone takes 2026-02-31. */
function isInstant(value: unknown): value is string {
  if (typeof value !== "string" || !INSTANT.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

/** Exactly {substituteId, startsAt, endsAt}; anything else is not a proposal. */
export function proposalOf(
  value: unknown,
): { substituteId: string; startsAt: string; endsAt: string } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.join(",") !== "endsAt,startsAt,substituteId") return null;
  const { substituteId, startsAt, endsAt } = value as Record<string, unknown>;
  if (typeof substituteId !== "string" || !UUID.test(substituteId)) return null;
  if (!isInstant(startsAt) || !isInstant(endsAt)) return null;
  return { substituteId: substituteId.toLowerCase(), startsAt, endsAt };
}

/** Exactly {decision: "confirm" | "decline"}: true to confirm, false to decline, null otherwise. */
export function decisionOf(value: unknown): boolean | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  const decision = (value as { decision?: unknown }).decision;
  if (keys.length !== 1 || keys[0] !== "decision") return null;
  return decision === "confirm" ? true : decision === "decline" ? false : null;
}

export type MentorSubstitutionRouteOptions = {
  readonly store: MentorSubstitutionStore;
  /** Session activity for an accepted change (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createMentorSubstitutionRoutes(options: MentorSubstitutionRouteOptions): Route[] {
  const { store } = options;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const touch = (token: string) => void options.recordActivity(token).catch(() => undefined);
  const proposeBody = PROPOSE.responses[0].body;
  const decideBody = DECIDE.responses[0].body;
  const endBody = END.responses[0].body;
  return [
    {
      contract: PROPOSE,
      async handle(request, response, params) {
        const mentorshipId = decodeOnce(params?.mentorshipId);
        const input = await readInstitutionJson(
          request,
          response,
          [mentorshipId],
          PROPOSE.request.maxBodyBytes ?? 1024,
          timeoutMs,
        );
        if (input === null) return;
        const proposal = proposalOf(input.value);
        if (proposal === null) return sendProblem(response, 422, "invalid_input");
        try {
          const answer = await store.propose(input.token, mentorshipId.toLowerCase(), proposal);
          if (!Value.Check(proposeBody, answer)) {
            throw new Error("mentor substitution proposal outside its contract");
          }
          sendJson(response, 201, answer);
        } catch (error) {
          return failure(response, error, PROPOSE.id, NO_FORBIDDEN);
        }
        touch(input.token);
      },
    },
    {
      contract: LIST,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        try {
          const body = { substitutions: await store.list(token) };
          if (!Value.Check(MentorSubstitutionList, body)) {
            throw new Error("mentor substitution list outside its contract");
          }
          sendJson(response, 200, body);
        } catch (error) {
          failure(response, error, LIST.id, new Map([["ZD401", [401, "unauthorized"]]]));
        }
      },
    },
    {
      contract: DECIDE,
      async handle(request, response, params) {
        const substitutionId = decodeOnce(params?.substitutionId);
        const input = await readInstitutionJson(
          request,
          response,
          [substitutionId],
          DECIDE.request.maxBodyBytes ?? 1024,
          timeoutMs,
        );
        if (input === null) return;
        const confirm = decisionOf(input.value);
        if (confirm === null) return sendProblem(response, 422, "invalid_input");
        try {
          const answer = await store.decide(input.token, substitutionId.toLowerCase(), confirm);
          if (!Value.Check(decideBody, answer)) {
            throw new Error("mentor substitution decision outside its contract");
          }
          sendJson(response, 200, answer);
        } catch (error) {
          return failure(response, error, DECIDE.id, REFUSALS);
        }
        touch(input.token);
      },
    },
    {
      contract: END,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const substitutionId = decodeOnce(params?.substitutionId);
        // As its contract: an unknown or malformed id reads as not there.
        if (!UUID.test(substitutionId)) return sendProblem(response, 404, "not_found");
        try {
          const answer = await store.end(token, substitutionId.toLowerCase());
          if (!Value.Check(endBody, answer)) {
            throw new Error("mentor substitution end outside its contract");
          }
          sendJson(response, 200, answer);
        } catch (error) {
          return failure(response, error, END.id, NO_FORBIDDEN);
        }
        touch(token);
      },
    },
    {
      contract: NOTICES,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
        const before = query.get("before");
        if (query.size > Number(before !== null) || (before !== null && !UUID.test(before)))
          return sendProblem(response, 422, "invalid_input");
        try {
          const rows = await store.notices(token, before?.toLowerCase() ?? null);
          const page = rows.slice(0, MENTOR_SUBSTITUTE_NOTICES_PAGE_SIZE);
          const nextBefore = rows.length > page.length ? (page.at(-1)?.id ?? null) : null;
          const body = { notifications: page, nextBefore };
          if (!Value.Check(MentorSubstituteNotificationsPage, body))
            throw new Error("mentor substitute inbox response outside its contract");
          sendJson(response, 200, body);
        } catch (error) {
          // A cursor that is not the caller's own of this kind reads as not there.
          failure(
            response,
            error,
            NOTICES.id,
            new Map([
              ["ZD401", [401, "unauthorized"]],
              ["ZD403", [404, "not_found"]],
            ]),
          );
        }
      },
    },
  ];
}

/** The routes over the main database; server/server.ts mounts them. */
export function createMentorSubstitutionRoutesFor(main: {
  readonly withActor: WithActor;
}): Route[] {
  return createMentorSubstitutionRoutes({
    store: createMentorSubstitutionStore(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
