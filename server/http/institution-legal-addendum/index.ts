// GET and POST /api/v1/institution/legal-addendum, GET
// /api/v1/institution/legal-addendum/proposals and POST
// /api/v1/institution/legal-addendum/{id}/decision (ARH-D3, D-301; contracts
// institution.legal-addendum.get, institution.legal-addendum.post,
// institution.legal-addendum-proposals.get and
// institution.legal-addendum-decision.post) over the legal database's RPCs of
// migrations 20261118170000_institution_addendum.sql and
// 20261118180000_open_addendum_proposals.sql, and the institutions' names from
// the main database (20261226530000_addendum_institution_labels.sql).
//
// Those RPCs trust the server for the institution, the actor and the decider's
// kind, so this edge decides them, never the request: the reading and the
// proposal go to the institution of the caller's own session, and only when
// the main database says the caller administers it; the open
// proposals of every institution are read, and the decision is taken, only by
// an application administrator or a confirmed operator; the decision leaves one
// admin.action record through the operator trail. The proposal's record is the
// administrator's trail (ADMIN_TRAIL_ACTIONS). A body the contract does not
// accept is 422, and so is an effective instant that is not the one it spells
// or is too far; a path id that is no version id 404; an answer outside the
// contract, or a throw, is 503 and the throw is reported. A stored version
// outside its class is left out and reported, so it does not take the rest of
// the list down; an open proposal the contract cannot show is answered in
// `unreadable`, with its id, and reported, so the lawyer can still reject it.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { LEGAL_ADDENDUM_PROPOSALS_PAGE, ROUTES } from "../../contracts/index.ts";
import {
  createActorReader,
  createAddendumInstitutionLabels,
  createAppAdminReader,
  createInstitutionAdminCheck,
  createOperatorSessionReader,
  type ActorReader,
  type AddendumDeciderKind,
  type AddendumInstitutionLabels,
  type AddendumLanguage,
  type AppAdminReader,
  type InstitutionAddendumStore,
  type InstitutionAdminCheck,
  type OperatorSessionState,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Databases,
  type OperatorTrail,
  type Route,
} from "../index.ts";

const VERSION_ID = /^[1-9][0-9]{0,18}$/u;
/** No addendum is meant to start later; the instant is a typing error. */
const EFFECTIVE_BEFORE = "2100-01-01T00:00:00.000Z";

/**
 * The contract's pattern also passes 24:00, a 60th second and the 31st of
 * February: PostgreSQL moves those to another instant, even to the year 10000.
 */
function isEffectiveInstant(value: string): boolean {
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value && value < EFFECTIVE_BEFORE;
}

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200 || r.status === 201)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

const REFUSALS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  // The published decision route has no code of its own for this; the list says why.
  ["own_proposal", [403, "forbidden"]],
  ["invalid", [422, "invalid_input"]],
] as const);

const refusalOf = (status: string): readonly [number, string] =>
  REFUSALS.get(status) ?? [503, "unavailable"];

export type InstitutionLegalAddendumRouteOptions = {
  /** Whether the session's account administers its institution (main database). */
  readonly admins: InstitutionAdminCheck;
  /** The addendum in the legal database. */
  readonly store: InstitutionAddendumStore;
  /** What the institutions of the open proposals are called (main database). */
  readonly institutions: AddendumInstitutionLabels;
  /** Whether the session's account is the application administrator. */
  readonly appAdmin: AppAdminReader;
  /** Whether the session is a confirmed operator's. */
  readonly operatorSession: (token: string) => Promise<OperatorSessionState>;
  /** Who the session's account is, for the decider of the RPC. */
  readonly actors: ActorReader;
  /** The operator trail: the decision's admin.action record. */
  readonly trail: OperatorTrail;
  /** Session activity for an accepted mutation (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

/** The rows a list leaves out or cannot show, for whoever repairs them. */
type RowsLeftOutRecord = {
  readonly event: "legal_addendum_rows_left_out";
  readonly route: string;
  readonly requestId: string;
  readonly count: number;
  /** The version ids that could be read, never the content or the institution. */
  readonly ids: readonly string[];
};

/** The server error, and one JSON line with how many rows and which; never throws. */
function reportSkipped(
  count: number,
  ids: readonly string[],
  response: ServerResponse,
  contractId: string,
): void {
  const requestId = requestIdOf(response);
  reportServerError(
    "route",
    new Error(`${count} legal addendum rows left out or unreadable`),
    requestId,
    contractId,
  );
  const record: RowsLeftOutRecord = {
    event: "legal_addendum_rows_left_out",
    route: contractId,
    requestId,
    count,
    ids: ids.filter((id) => VERSION_ID.test(id)),
  };
  try {
    console.error(JSON.stringify(record));
  } catch {
    // A broken stderr must not turn the list into a 503.
  }
}

function readRoute(options: InstitutionLegalAddendumRouteOptions): Route {
  const { contract, body } = contractOf("institution.legal-addendum.get");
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
        const admin = await options.admins(token);
        if (admin.status !== "ok") {
          const [status, code] = refusalOf(admin.status);
          return sendProblem(response, status, code);
        }
        const result = await options.store.read(admin.institutionId);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        if (result.skipped > 0) reportSkipped(result.skipped, [], response, contract.id);
        const answer = { current: result.current, versions: result.versions };
        if (Value.Check(body, answer)) return sendJson(response, 200, answer);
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

function proposeRoute(options: InstitutionLegalAddendumRouteOptions): Route {
  const { contract, body } = contractOf("institution.legal-addendum.post");
  const input = contract.request.body!;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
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
      const sent = read.value as {
        language: AddendumLanguage;
        content: string;
        effectiveAt: string;
      };
      if (!isEffectiveInstant(sent.effectiveAt)) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const admin = await options.admins(read.token);
        if (admin.status !== "ok") {
          const [status, code] = refusalOf(admin.status);
          return sendProblem(response, status, code);
        }
        const result = await options.store.propose(admin.institutionId, admin.userId, {
          language: sent.language,
          content: sent.content,
          effectiveAt: sent.effectiveAt,
        });
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        const answer = {
          id: result.id,
          version: result.version,
          contentSha256: result.contentSha256,
        };
        if (Value.Check(body, answer)) {
          sendJson(response, 201, answer);
          void options.recordActivity(read.token).catch(() => undefined);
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

type Decider = { kind: AddendumDeciderKind } | { refused: 401 | 403 };

/** The application administrator first; else a confirmed operator; else no one. */
async function deciderOf(
  options: InstitutionLegalAddendumRouteOptions,
  token: string,
): Promise<Decider> {
  const appAdmin = await options.appAdmin(token);
  if (appAdmin.ok) return { kind: "app_admin" };
  if (appAdmin.reason === "unauthenticated") return { refused: 401 };
  const operator = await options.operatorSession(token);
  if (operator === "confirmed") return { kind: "operator" };
  if (operator === "unauthenticated") return { refused: 401 };
  if (operator === "unavailable") throw new Error("operator session unavailable");
  return { refused: 403 };
}

function proposalsRoute(options: InstitutionLegalAddendumRouteOptions): Route {
  const { contract, body } = contractOf("institution.legal-addendum-proposals.get");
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
        const decider = await deciderOf(options, token);
        if ("refused" in decider) {
          return decider.refused === 401
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 403, "forbidden");
        }
        // The caller marks their own proposals, which they may not decide.
        const caller = await options.actors.currentActor(token);
        if (caller.userId === null) return sendProblem(response, 401, "unauthorized");
        const result = await options.store.openProposals(
          caller.userId,
          LEGAL_ADDENDUM_PROPOSALS_PAGE,
        );
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        const institutions = await options.institutions(
          token,
          [...result.proposals, ...result.unreadable].flatMap((row) => row.institutionId ?? []),
        );
        if (institutions.status !== "ok") {
          const [status, code] = refusalOf(institutions.status);
          return sendProblem(response, status, code);
        }
        // Row by row: one the contract cannot show, or whose institution is
        // unknown so it could not be approved knowingly, is only named.
        const proposals: unknown[] = [];
        const unreadable = [...result.unreadable];
        for (const proposal of result.proposals) {
          const label = institutions.labels.get(proposal.institutionId);
          const shown = {
            ...proposal,
            institutionSlug: label?.slug,
            institutionName: label?.name,
          };
          const alone = { proposals: [shown], unreadable: [], truncated: false };
          if (Value.Check(body, alone)) proposals.push(shown);
          else unreadable.push(proposal);
        }
        const bad = result.skipped + unreadable.length;
        if (bad > 0) {
          const ids = unreadable.map((row) => row.id);
          reportSkipped(bad, ids, response, contract.id);
        }
        const answer = {
          proposals,
          unreadable: unreadable.map(({ id, institutionId, ownProposal }) => {
            const label =
              institutionId === null ? undefined : institutions.labels.get(institutionId);
            return {
              id,
              institutionId,
              institutionSlug: label?.slug ?? null,
              institutionName: label?.name ?? null,
              ownProposal,
            };
          }),
          truncated: result.truncated,
        };
        if (Value.Check(body, answer)) return sendJson(response, 200, answer);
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

function decideRoute(options: InstitutionLegalAddendumRouteOptions): Route {
  const { contract, body } = contractOf("institution.legal-addendum-decision.post");
  const input = contract.request.body!;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response, params) {
      const read = await readInstitutionJson(
        request,
        response,
        [],
        contract.request.maxBodyBytes!,
        timeoutMs,
      );
      if (read === null) return;
      if (!Value.Check(input, read.value)) return sendProblem(response, 422, "invalid_input");
      const { approve } = read.value as { approve: boolean };
      try {
        const decider = await deciderOf(options, read.token);
        if ("refused" in decider) {
          return decider.refused === 401
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 403, "forbidden");
        }
        // Only now: a caller who may not decide learns nothing of the ids.
        const id = params?.id ?? "";
        if (!VERSION_ID.test(id)) return sendProblem(response, 404, "not_found");
        const { kind } = decider;
        type Outcome = Awaited<ReturnType<InstitutionAddendumStore["decide"]>> | { status: "gone" };
        const ok = (outcome: Outcome) => outcome.status === "ok";
        const traced = await options.trail<Outcome>(
          read.token,
          response,
          {
            accountKind: kind,
            action:
              kind === "app_admin"
                ? "edit_institution_legal_addendum"
                : "decide_institution_addendum",
          },
          async () => {
            const actor = await options.actors.currentActor(read.token);
            if (actor.userId === null) return { status: "gone" };
            return options.store.decide(id, actor.userId, kind, approve);
          },
          ok,
        );
        if ("refused" in traced) {
          return traced.refused === 401
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 503, "unavailable");
        }
        const result = traced.ran;
        if (result.status === "gone") return sendProblem(response, 401, "unauthorized");
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        const answer = { id: result.id, status: result.decision, inForceAt: result.inForceAt };
        if (Value.Check(body, answer)) {
          sendJson(response, 200, answer);
          void options.recordActivity(read.token).catch(() => undefined);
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

/** The four routes: the reading, the proposal, the open proposals, the decision. */
export function createInstitutionLegalAddendumRoutes(
  options: InstitutionLegalAddendumRouteOptions,
): Route[] {
  return [readRoute(options), proposeRoute(options), proposalsRoute(options), decideRoute(options)];
}

/** The routes over main's withActor and the legal store; server/server.ts mounts them. */
export function createInstitutionLegalAddendumRoutesFor(
  databases: Pick<Databases, "legal"> & { main: { withActor: WithActor } },
  trail: OperatorTrail,
): Route[] {
  const { withActor } = databases.main;
  return createInstitutionLegalAddendumRoutes({
    admins: createInstitutionAdminCheck(withActor),
    store: databases.legal.addendum,
    institutions: createAddendumInstitutionLabels(withActor),
    appAdmin: createAppAdminReader(withActor),
    operatorSession: createOperatorSessionReader(withActor),
    actors: createActorReader(withActor),
    trail,
    recordActivity: (token) => recordActivity(token, withActor),
  });
}
