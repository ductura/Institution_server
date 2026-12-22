// NF-O-USTANOVE-SRV (orchestrator 6. 12. 2026., Ductus#2071): the operator
// brings a new institution in, five routes over one store
// (server/database/institution-provisioning.ts, createInstitutionOnboarding).
//   GET  /api/v1/ops/institutions                         the operator's list and log
//   POST /api/v1/ops/institutions                         the operator creates one
//   POST /api/v1/ops/institutions/{slug}/administrators   the first administrator
//   PUT  /api/v1/ops/institutions/{slug}/branding         the display mark
//       Operator paths: step 3 (network) and step 8 (operator list, second
//       factor) let only an operator reach these handlers, and the database
//       refuses any account without an operator row in force (403). Every
//       change runs through the operator trail (SIG-OPERATER-TRAG): one
//       admin.action record per attempt, and the database keeps its own log
//       (audit.institution_onboarding_event) with the request's reference.
//   GET  /api/v1/institution/onboarding                   an administrator's own log
// The handlers add the same-origin read, the body check and the mapping; an
// answer outside the contract, or a throw, is 503 and the throw is reported.
// The institution is named by its slug only; a slug of another shape is an
// unknown institution (404).
import { createHash } from "node:crypto";

import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import {
  INSTITUTION_ONBOARDING_PAGE,
  institutionOnboardingGet,
  opsInstitutionAdministratorsPost,
  opsInstitutionBrandingPut,
  opsInstitutionsGet,
  opsInstitutionsPost,
} from "../../contracts/index.ts";
import {
  createInstitutionOnboarding,
  type InstitutionOnboarding,
  type OnboardingRefusal,
  type WithActor,
} from "../../database/index.ts";
import { accountIssuer } from "../../external/srce-auth/index.ts";
import { parseBrandingBody } from "../../institution/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type OperatorTrail,
  type Route,
} from "../index.ts";
import { brandingAnswer } from "../institution-branding/index.ts";

type Request = Parameters<Route["handle"]>[0];
type Response = Parameters<Route["handle"]>[1];
type RouteContract =
  | typeof opsInstitutionsGet
  | typeof opsInstitutionsPost
  | typeof opsInstitutionAdministratorsPost
  | typeof opsInstitutionBrandingPut
  | typeof institutionOnboardingGet;

// The contract bounds a display name with maxLength 200, which TypeBox counts in
// UTF-16 units; OpenAPI and the database (institution.is_plain_label) count
// characters. The body is therefore checked with room for 200 characters of two
// units each, and createRoute counts the characters itself (same error, 422).
// The published contract is not changed.
const DISPLAY_NAME_CHARACTERS = 200;
const CREATE_BODY = Type.Object(
  {
    ...opsInstitutionsPost.request.body.properties,
    displayName: Type.String({
      ...opsInstitutionsPost.request.body.properties.displayName,
      maxLength: 2 * DISPLAY_NAME_CHARACTERS,
    }),
  },
  { additionalProperties: false },
);

const SLUG = /^[a-z0-9-]{2,32}$/u;
/** The CHECK of identity.institution_issuer.oidc_issuer. */
const ISSUER = /^https?:\/\/[!-~]+$/u;

export type InstitutionOnboardingOptions = {
  readonly store: InstitutionOnboarding;
  /** The operator trail every change runs through (SIG-OPERATER-TRAG). */
  readonly trail: OperatorTrail;
  /**
   * The server's own AAI@EduHr issuer as the login stores it (accountIssuer);
   * without it no institution is created (503).
   */
  readonly issuer: string | undefined;
  /** Session activity for an accepted change. */
  readonly recordActivity?: (token: string) => Promise<unknown>;
  /** For tests: how long a body may take. */
  readonly timeoutMs?: number;
};

/** The server's AAI@EduHr issuer from OIDC_ISSUER, in the spelling of the login, or undefined. */
export function onboardingIssuer(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.OIDC_ISSUER;
  if (raw === undefined || !URL.canParse(raw)) return undefined;
  const issuer = accountIssuer(new URL(raw));
  return issuer.length <= 255 && ISSUER.test(issuer) ? issuer : undefined;
}

/** The refusals of the store as the contract names them; anything else is 503. */
function refusalOf(status: OnboardingRefusal["status"], contract: RouteContract) {
  const declared = (code: string) => contract.errors.some((e) => e.code === code);
  switch (status) {
    case "unauthenticated":
      return contract === institutionOnboardingGet
        ? ([401, "unauthorized"] as const)
        : ([401, "unauthenticated"] as const);
    case "forbidden":
      return [403, "forbidden"] as const;
    case "not_found":
      return declared("not_found")
        ? ([404, "not_found"] as const)
        : ([503, "unavailable"] as const);
    case "conflict":
      return declared("conflict") ? ([409, "conflict"] as const) : ([503, "unavailable"] as const);
    case "invalid":
      return [422, "invalid_input"] as const;
    default:
      return [503, "unavailable"] as const;
  }
}

/** Only a same-origin read (or none, from a client that sends no header) passes. */
function crossSite(request: Request): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

function hasQuery(target: string): boolean {
  const queryAt = target.indexOf("?");
  return queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0;
}

function answer(response: Response, contract: RouteContract, body: unknown): boolean {
  if (Value.Check(contract.responses[0]!.body!, body)) {
    sendJson(response, 200, body);
    return true;
  }
  reportServerError(
    "route",
    new Error("answer outside the contract"),
    requestIdOf(response),
    contract.id,
  );
  sendProblem(response, 503, "unavailable");
  return false;
}

function unavailable(response: Response, contract: RouteContract, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), contract.id);
  sendProblem(response, 503, "unavailable");
}

function listRoute({ store }: InstitutionOnboardingOptions): Route {
  const contract = opsInstitutionsGet;
  return {
    contract,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthenticated");
      if (hasQuery(request.url ?? "")) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await store.list(token, INSTITUTION_ONBOARDING_PAGE);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status, contract);
          return sendProblem(response, status, code);
        }
        answer(response, contract, {
          institutions: result.institutions,
          events: result.events,
          truncated: result.truncated,
        });
      } catch (error) {
        unavailable(response, contract, error);
      }
    },
  };
}

type Change<T> = {
  readonly contract: RouteContract;
  readonly action: string;
  readonly run: (token: string) => Promise<T | OnboardingRefusal>;
  readonly body: (result: T) => unknown;
};

/** A change behind the operator trail, its refusals and its answer. */
async function change<T extends { status: "ok" }>(
  options: InstitutionOnboardingOptions,
  token: string,
  response: Response,
  { contract, action, run, body }: Change<T>,
): Promise<void> {
  try {
    const traced = await options.trail(
      token,
      response,
      { accountKind: "operator", action },
      () => run(token),
      (result) => result.status === "ok",
    );
    if ("refused" in traced) {
      return traced.refused === 401
        ? sendProblem(response, 401, "unauthenticated")
        : sendProblem(response, 503, "unavailable");
    }
    const result = traced.ran;
    if (result.status !== "ok") {
      const [status, code] = refusalOf(result.status, contract);
      return sendProblem(response, status, code);
    }
    if (answer(response, contract, body(result as T)) && options.recordActivity !== undefined) {
      void options.recordActivity(token).catch(() => undefined);
    }
  } catch (error) {
    unavailable(response, contract, error);
  }
}

/** The JSON body of an operator change: 401, 415, 400, 413 and 408 answered here. */
async function readBody(request: Request, response: Response, maxBytes: number, timeoutMs: number) {
  // Step 8 answers a missing session before the route; the route keeps the
  // operator path's code for the same case.
  if (liveSessionTokenFromCookie(request.headers.cookie) === undefined) {
    sendProblem(response, 401, "unauthenticated");
    return null;
  }
  return readInstitutionJson(request, response, [], maxBytes, timeoutMs);
}

function createRoute(options: InstitutionOnboardingOptions): Route {
  const contract = opsInstitutionsPost;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response) {
      const read = await readBody(request, response, contract.request.maxBodyBytes, timeoutMs);
      if (read === null) return;
      if (
        !Value.Check(CREATE_BODY, read.value) ||
        [...read.value.displayName].length > DISPLAY_NAME_CHARACTERS
      ) {
        return sendProblem(response, 422, "invalid_input");
      }
      const input = read.value;
      const issuer = options.issuer;
      if (issuer === undefined) return sendProblem(response, 503, "unavailable");
      await change(options, read.token, response, {
        contract,
        action: "create_institution",
        run: (token) =>
          options.store.create(token, {
            slug: input.slug,
            displayName: input.displayName,
            aaiHomeOrg: input.aaiHomeOrg,
            oidcIssuer: issuer,
            seats: {
              student: input.studentSeats,
              teacher: input.teacherSeats,
              network_engineer: input.networkEngineerSeats,
              institution_admin: input.institutionAdminSeats,
            },
            requestRef: input.requestRef,
          }),
        body: (result) => ({
          slug: result.slug,
          created: result.created,
          createdAt: result.createdAt,
        }),
      });
    },
  };
}

function administratorsRoute(options: InstitutionOnboardingOptions): Route {
  const contract = opsInstitutionAdministratorsPost;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response, params) {
      const read = await readBody(request, response, contract.request.maxBodyBytes, timeoutMs);
      if (read === null) return;
      if (!Value.Check(contract.request.body, read.value)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const slug = params?.slug;
      if (slug === undefined || !SLUG.test(slug)) return sendProblem(response, 404, "not_found");
      const { hrEduPersonUniqueId, requestRef } = read.value;
      await change(options, read.token, response, {
        contract,
        action: "appoint_institution_admin",
        run: (token) =>
          options.store.appointFirstAdmin(token, slug, hrEduPersonUniqueId, requestRef),
        body: (result) => ({
          slug,
          userId: result.userId,
          appointed: result.appointed,
          appointedAt: result.appointedAt,
        }),
      });
    },
  };
}

function brandingRoute(options: InstitutionOnboardingOptions): Route {
  const contract = opsInstitutionBrandingPut;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response, params) {
      const read = await readBody(request, response, contract.request.maxBodyBytes, timeoutMs);
      if (read === null) return;
      if (!Value.Check(contract.request.body, read.value)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const { requestRef, ...mark } = read.value;
      // The administrator's rules: the whole PNG or WebP of its type, one-line texts.
      const write = parseBrandingBody(mark);
      if (write === undefined) return sendProblem(response, 422, "invalid_input");
      const slug = params?.slug;
      if (slug === undefined || !SLUG.test(slug)) return sendProblem(response, 404, "not_found");
      await change(options, read.token, response, {
        contract,
        action: "set_institution_branding",
        run: (token) => options.store.putBranding(token, slug, requestRef, write),
        // The stored row is this write (the table refuses anything else) at its time.
        body: (result) =>
          brandingAnswer({
            shortLabel: write.shortLabel,
            universityNameHr: write.universityNameHr,
            universityNameEn: write.universityNameEn,
            logo:
              write.logo === null
                ? null
                : {
                    mediaType: write.logo.mediaType,
                    width: write.logo.width,
                    height: write.logo.height,
                    sha256: createHash("sha256").update(write.logo.bytes).digest("hex"),
                    bytes: write.logo.bytes.length,
                  },
            sourceUrl: write.sourceUrl,
            permissionNote: write.permissionNote,
            updatedAt: result.updatedAt,
          }),
      });
    },
  };
}

function mineRoute({ store }: InstitutionOnboardingOptions): Route {
  const contract = institutionOnboardingGet;
  return {
    contract,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      if (hasQuery(request.url ?? "")) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await store.mine(token, INSTITUTION_ONBOARDING_PAGE);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status, contract);
          return sendProblem(response, status, code);
        }
        answer(response, contract, { events: result.events, truncated: result.truncated });
      } catch (error) {
        unavailable(response, contract, error);
      }
    },
  };
}

/** The five routes over one store; tests pass a fake store and a fake trail. */
export function createInstitutionOnboardingRoutes(options: InstitutionOnboardingOptions): Route[] {
  return [
    listRoute(options),
    createRoute(options),
    administratorsRoute(options),
    brandingRoute(options),
    mineRoute(options),
  ];
}

/** The five routes over main's application withActor; server/server.ts mounts them. */
export function createInstitutionOnboardingRoutesFor(
  main: { withActor: WithActor },
  options: Omit<InstitutionOnboardingOptions, "store">,
): Route[] {
  return createInstitutionOnboardingRoutes({
    // An accepted change is session activity, as for every other write (tests may replace it).
    recordActivity: (token) => recordActivity(token, main.withActor),
    ...options,
    store: createInstitutionOnboarding(main.withActor),
  });
}
