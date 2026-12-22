import { Value } from "@sinclair/typebox/value";
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  LTI_COMMENT_MAX,
  LTI_FORM_MAX_BYTES,
  LTI_LAUNCH_PAGE,
  ltiDeepLinkPost,
  ltiJwksGet,
  ltiLaunchClaimPost,
  ltiLaunchPost,
  ltiInitiationGet,
  ltiInitiationPost,
  ltiMembersGet,
  ltiResourceLinkPost,
  ltiScoresPost,
} from "../../contracts/index.ts";
import {
  createLti13Store,
  type Lti13ScoreOutcome,
  type Lti13Store,
  type WithActor,
} from "../../database/index.ts";
import {
  buildDeepLinkingResponse,
  createPlatformKeySource,
  finishLaunch,
  listMembers,
  Lti13Error,
  MESSAGE_DEEP_LINKING,
  postScore,
  SCOPE_SCORE,
  startLaunch,
  toolJwks,
  type InitiationParams,
  type LaunchAttemptStore,
  type PlatformKeySource,
  type PlatformRegistration,
  type ServiceDeps,
} from "../../external/lti13/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  failureHtml,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendHtmlProblem,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

import type { Lti13Config, Lti13Registration } from "./config.ts";

export { lti13ConfigFrom, lti13Problems, parseLti13Platforms, LTI13_ENV } from "./config.ts";
export type { Lti13Config, Lti13Registration } from "./config.ts";

// LTI13-SRV: the HTTP edge of the LTI 1.3 tool (server/contracts/routes/lti13.ts).
// The platform's two posts (lti.initiation.post, lti.launch.post) come cross-site by
// design and read no session cookie: the origin step lets them through by name
// (LTI_PLATFORM_ROUTES in mutation-request.ts); the launch is bound to its
// browser by the binding cookie and to its login by the single-use state. A
// launch never opens a session (D-09). Every other route is the signed-in
// account's, and the database decides the relation (C-23). A platform's token,
// hint, sub or URL never reaches a log line: only closed codes do.

/** The cookie that binds a launch to the browser that started its login. */
export const LTI_STATE_COOKIE = "__Secure-ductura-lti-state";
/** The cookie that carries a verified launch to the page that claims it. */
export const LTI_LAUNCH_COOKIE = "__Host-ductura-lti-launch";
const STATE_PATH = ltiLaunchPost.path;
const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export type Lti13RouteOptions = {
  readonly config: Lti13Config | null;
  readonly fetchImpl?: typeof fetch;
  readonly nowSeconds?: () => number;
  /** Tests only: a store instead of the one over the database. */
  readonly store?: Lti13Store;
};

const sha256 = (value: string): Buffer => createHash("sha256").update(value, "utf8").digest();
const randomToken = (): string => randomBytes(32).toString("base64url");

/** The value of exactly one cookie named `name`, or null (none, two, or malformed). */
export function cookieValue(header: string | undefined, name: string): string | null {
  if (header === undefined) return null;
  const found = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1));
  return found.length === 1 && TOKEN.test(found[0]!) ? found[0]! : null;
}

function stateCookie(value: string, maxAge: number): string {
  return `${LTI_STATE_COOKIE}=${value}; Path=${STATE_PATH}; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=None`;
}

function launchCookie(value: string): string {
  return `${LTI_LAUNCH_COOKIE}=${value}; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax`;
}

function redirect(response: ServerResponse, location: string, cookies: readonly string[]): void {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Set-Cookie", [...cookies]);
  response.setHeader("Location", location);
  response.writeHead(303);
  response.end();
}

type PageContract = typeof ltiInitiationGet | typeof ltiInitiationPost | typeof ltiLaunchPost;

function page(response: ServerResponse, contract: PageContract, status: 400 | 413 | 503): void {
  const spec = contract.errors.find((error) => error.status === status)!;
  if (status !== 503 && !response.headersSent) response.setHeader("Connection", "close");
  sendHtmlProblem(response, spec, failureHtml(status === 503 ? 503 : 400));
}

function jsonType(request: IncomingMessage, type: string): boolean {
  const types = request.headersDistinct["content-type"];
  return types?.length === 1 && types[0]?.split(";")[0]?.trim().toLowerCase() === type;
}

type Form = { ok: true; fields: Map<string, string> } | { ok: false; status: 400 | 413 };

/** A form post: the media type, the size, and each field at most once. */
async function readForm(request: IncomingMessage): Promise<Form> {
  if (!jsonType(request, "application/x-www-form-urlencoded")) return { ok: false, status: 400 };
  const raw = await readBodyWithLimit(request, LTI_FORM_MAX_BYTES, BODY_TIMEOUT_MS);
  if (!raw.ok) return { ok: false, status: raw.status === 413 ? 413 : 400 };
  const fields = new Map<string, string>();
  for (const [key, value] of new URLSearchParams(Buffer.from(raw.bytes).toString("utf8"))) {
    if (fields.has(key)) return { ok: false, status: 400 };
    fields.set(key, value);
  }
  return { ok: true, fields };
}

function queryOf(request: IncomingMessage): Map<string, string> | null {
  const url = new URL(request.url ?? "/", "http://query.invalid");
  const fields = new Map<string, string>();
  for (const [key, value] of url.searchParams) {
    if (fields.has(key)) return null;
    fields.set(key, value);
  }
  return fields;
}

function initiationOf(fields: Map<string, string>): InitiationParams {
  const field = (name: string): string | null => {
    const value = fields.get(name);
    return value === undefined || value === "" || value.length > 2048 ? null : value;
  };
  return {
    iss: field("iss"),
    loginHint: field("login_hint"),
    targetLinkUri: field("target_link_uri"),
    ltiMessageHint: field("lti_message_hint"),
    clientId: field("client_id"),
    ltiDeploymentId: field("lti_deployment_id"),
  };
}

type Read = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

/** The media type, the size and the JSON of a teacher's write; a refusal is sent here. */
async function readJson(
  request: IncomingMessage,
  response: ServerResponse,
  maxBodyBytes: number,
): Promise<Read> {
  if (!jsonType(request, "application/json")) {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, maxBodyBytes, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  return { ok: true, value: json.value };
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** NFC, no control or format character but a line break, not blank. */
function isCleanComment(value: string): boolean {
  return (
    value === value.normalize("NFC") &&
    !/[\p{Cc}\p{Cf}]/u.test(value.replace(/\n/gu, "")) &&
    /\S/u.test(value) &&
    [...value].length <= LTI_COMMENT_MAX
  );
}

class StoreDown extends Error {}

/**
 * What a failed score means for its record: unknown when the platform may have
 * taken it (no answer, a time-out, a 5xx), refused when it was not taken (the
 * platform answered no, or the score could not be sent at all).
 */
export function scoreOutcomeOf(error: unknown): Lti13ScoreOutcome {
  if (!(error instanceof Lti13Error)) return "unknown";
  return error.code === "platform_unavailable" ? "unknown" : "refused";
}

export function createLti13RoutesFor(
  { withActor }: { withActor: WithActor },
  options: Lti13RouteOptions,
): Route[] {
  const { config } = options;
  const store = options.store ?? createLti13Store(withActor);
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const keySources = new Map<string, PlatformKeySource>();

  const keysFor = (registration: PlatformRegistration): PlatformKeySource => {
    let source = keySources.get(registration.jwksUri);
    if (source === undefined) {
      source = createPlatformKeySource({ jwksUri: registration.jwksUri, fetchImpl });
      keySources.set(registration.jwksUri, source);
    }
    return source;
  };
  const registrationOf = (issuer: string, clientId: string): Lti13Registration | undefined =>
    config?.registrations.find((r) => r.issuer === issuer && r.clientId === clientId);
  const serviceDeps = (registration: PlatformRegistration): ServiceDeps => ({
    registration,
    signer: config!.signer,
    fetchImpl,
    nowSeconds: now,
  });

  async function login(
    request: IncomingMessage,
    response: ServerResponse,
    contract: typeof ltiInitiationGet | typeof ltiInitiationPost,
  ): Promise<void> {
    if (config === null) return page(response, contract, 503);
    let fields: Map<string, string> | null;
    if (contract.method === "POST") {
      const form = await readForm(request);
      if (!form.ok) return page(response, contract, form.status);
      fields = form.fields;
    } else {
      fields = queryOf(request);
    }
    if (fields === null) return page(response, contract, 400);
    const attempts: LaunchAttemptStore = {
      async put(attempt) {
        const kept = await store.putAttempt({
          stateSha256: sha256(attempt.state),
          nonce: attempt.nonce,
          issuer: attempt.issuer,
          clientId: attempt.clientId,
          targetLinkUri: attempt.targetLinkUri,
        });
        if (kept.status !== "ok") throw new StoreDown(kept.status);
      },
      take: () => Promise.resolve(undefined),
    };
    try {
      const started = await startLaunch({
        params: initiationOf(fields),
        registrations: config.registrations,
        store: attempts,
        toolOrigin: config.toolOrigin,
        redirectUri: `${config.toolOrigin}${ltiLaunchPost.path}`,
        nowSeconds: now(),
      });
      redirect(response, started.redirectTo.toString(), [stateCookie(started.binding, 300)]);
    } catch (error) {
      if (error instanceof Lti13Error) return page(response, contract, 400);
      reportServerError("route", error, requestIdOf(response), contract.id);
      page(response, contract, 503);
    }
  }

  async function launch(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (config === null) return page(response, ltiLaunchPost, 503);
    const form = await readForm(request);
    if (!form.ok) return page(response, ltiLaunchPost, form.status);
    const idToken = form.fields.get("id_token");
    const state = form.fields.get("state");
    if (!idToken || !state || state.length > 128) return page(response, ltiLaunchPost, 400);
    const stateHash = sha256(state);
    const attempts: LaunchAttemptStore = {
      put: () => Promise.reject(new StoreDown("put")),
      async take(given) {
        const taken = await store.takeAttempt(sha256(given));
        if (taken.status === "not_found") return undefined;
        if (taken.status !== "ok") throw new StoreDown(taken.status);
        return { state: given, ...taken.attempt };
      },
    };
    try {
      const verified = await finishLaunch({
        idToken,
        state,
        binding: cookieValue(request.headers.cookie, LTI_STATE_COOKIE),
        registrations: config.registrations,
        keysFor,
        store: attempts,
        nowSeconds: now(),
      });
      if (
        verified.messageType === MESSAGE_DEEP_LINKING &&
        !verified.deepLinking?.acceptTypes.includes("ltiResourceLink")
      )
        return page(response, ltiLaunchPost, 400);
      const ags = verified.services.ags;
      const handle = randomToken();
      const recorded = await store.recordLaunch(stateHash, sha256(handle), {
        messageType:
          verified.messageType === MESSAGE_DEEP_LINKING ? "deep_linking" : "resource_link",
        deploymentId: verified.deploymentId,
        platformUserId: verified.platformUserId,
        platformAaiId: verified.platformAaiId,
        ltiRole: verified.ltiRole,
        contextId: verified.context?.id ?? null,
        contextTitle: verified.context?.title ?? verified.context?.label ?? null,
        resourceLinkId: verified.resourceLinkId,
        deepLinkReturnUrl: verified.deepLinking?.returnUrl ?? null,
        deepLinkData: verified.deepLinking?.data ?? null,
        lineitemUrl: ags?.scope.includes(SCOPE_SCORE) ? (ags.lineitem ?? null) : null,
        membershipsUrl: verified.services.nrps?.membershipsUrl ?? null,
      });
      if (recorded.status === "invalid" || recorded.status === "not_found")
        return page(response, ltiLaunchPost, 400);
      if (recorded.status !== "ok") throw new StoreDown(recorded.status);
      redirect(response, LTI_LAUNCH_PAGE, [launchCookie(handle), stateCookie("", 0)]);
    } catch (error) {
      if (error instanceof Lti13Error) return page(response, ltiLaunchPost, 400);
      reportServerError("route", error, requestIdOf(response), ltiLaunchPost.id);
      page(response, ltiLaunchPost, 503);
    }
  }

  return [
    {
      contract: ltiInitiationGet,
      handle: (request, response) => login(request, response, ltiInitiationGet),
    },
    {
      contract: ltiInitiationPost,
      handle: (request, response) => login(request, response, ltiInitiationPost),
    },
    { contract: ltiLaunchPost, handle: launch },
    {
      contract: ltiJwksGet,
      handle(_request, response) {
        if (config === null) sendProblem(response, 503, "unavailable");
        else {
          response.setHeader("Cache-Control", "public, max-age=300");
          sendJson(response, 200, toolJwks([config.signer]));
        }
        return Promise.resolve();
      },
    },
    {
      contract: ltiLaunchClaimPost,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        if (config === null) return sendProblem(response, 503, "unavailable");
        const handle = cookieValue(request.headers.cookie, LTI_LAUNCH_COOKIE);
        // Without a handle the database still checks the session first (401 for an
        // ended one), then finds nothing for the all-zero hash, which no handle has.
        const handleHash = handle === null ? Buffer.alloc(32) : sha256(handle);
        const result = await store.claim(token, handleHash, (claim) => {
          const registration = registrationOf(claim.issuer, claim.clientId);
          return registration !== undefined && registration.institution === claim.institutionSlug;
        });
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found" || result.status === "invalid") {
          return sendProblem(response, 404, "not_found");
        }
        if (result.status === "conflict") return sendProblem(response, 409, "conflict");
        if (result.status !== "ok") {
          return unavailable(response, ltiLaunchClaimPost.id, new Error(result.status));
        }
        const { claim } = result;
        sendJson(response, 200, {
          launchId: claim.launchId,
          messageType: claim.messageType,
          ltiRole: claim.ltiRole,
          contextTitle: claim.contextTitle,
          assignmentId: claim.assignmentId,
          suggestedAssignmentId: claim.suggestedAssignmentId,
        });
      },
    },
    {
      contract: ltiResourceLinkPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const read = await readJson(request, response, ltiResourceLinkPost.request.maxBodyBytes!);
        if (!read.ok) return;
        if (!Value.Check(ltiResourceLinkPost.request.body!, read.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const launchId = params?.launchId ?? "";
        if (!UUID.test(launchId)) return sendProblem(response, 404, "not_found");
        if (config === null) return sendProblem(response, 503, "unavailable");
        const { assignmentId } = read.value as { assignmentId: string };
        const result = await store.linkResource(token, launchId, assignmentId);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
        if (result.status === "conflict") return sendProblem(response, 409, "conflict");
        if (result.status !== "ok") {
          return unavailable(response, ltiResourceLinkPost.id, new Error(result.status));
        }
        sendJson(response, 200, result.link);
      },
    },
    {
      contract: ltiDeepLinkPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const read = await readJson(request, response, ltiDeepLinkPost.request.maxBodyBytes!);
        if (!read.ok) return;
        if (!Value.Check(ltiDeepLinkPost.request.body!, read.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const launchId = params?.launchId ?? "";
        if (!UUID.test(launchId)) return sendProblem(response, 404, "not_found");
        if (config === null) return sendProblem(response, 503, "unavailable");
        const { assignmentId } = read.value as { assignmentId: string };
        const result = await store.deepLinkTarget(token, launchId, assignmentId, async (target) => {
          if (registrationOf(target.issuer, target.clientId) === undefined) {
            throw new StoreDown("registration");
          }
          const answer = await buildDeepLinkingResponse({
            launch: {
              messageType: MESSAGE_DEEP_LINKING,
              issuer: target.issuer,
              clientId: target.clientId,
              deploymentId: target.deploymentId,
              deepLinking: {
                returnUrl: target.returnUrl,
                data: target.data,
                acceptTypes: ["ltiResourceLink"],
              },
            },
            items: [
              {
                title: target.title,
                url: `${config.toolOrigin}${LTI_LAUNCH_PAGE}?assignment=${assignmentId}`,
                lineItem: { scoreMaximum: 100, label: target.title },
              },
            ],
            signer: config.signer,
            toolOrigin: config.toolOrigin,
            nowSeconds: now(),
          });
          return answer.jwt;
        });
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
        if (result.status === "conflict") return sendProblem(response, 409, "conflict");
        if (result.status !== "ok") {
          return unavailable(response, ltiDeepLinkPost.id, new Error(result.status));
        }
        sendJson(response, 200, { returnUrl: result.target.returnUrl, jwt: result.jwt });
      },
    },
    {
      contract: ltiScoresPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const read = await readJson(request, response, ltiScoresPost.request.maxBodyBytes!);
        if (!read.ok) return;
        if (!Value.Check(ltiScoresPost.request.body!, read.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const input = read.value as {
          studentId: string;
          scoreGiven: number;
          scoreMaximum: number;
          comment?: string;
          requestKey?: string;
        };
        if (
          input.scoreGiven > input.scoreMaximum ||
          (input.comment !== undefined && !isCleanComment(input.comment))
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        const assignmentId = params?.assignmentId ?? "";
        if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
        if (config === null) return sendProblem(response, 503, "unavailable");
        // 1. The pending events commit first: a score a platform takes is never
        // without its record. 2. Each platform is called with no transaction
        // open. 3. Each outcome is recorded in its own transaction. A repeated key
        // ends after the first step: nothing is sent again (ARH-S9b).
        const begun =
          input.requestKey === undefined
            ? await store.beginScore(token, assignmentId, input.studentId)
            : await store.beginScore(token, assignmentId, input.studentId, {
                requestKey: input.requestKey,
                scoreGiven: input.scoreGiven,
                scoreMaximum: input.scoreMaximum,
                comment: input.comment ?? null,
              });
        if (begun.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (begun.status === "not_found" || begun.status === "not_linked") {
          return sendProblem(response, 404, "not_found");
        }
        if (begun.status === "invalid") return sendProblem(response, 422, "invalid_input");
        if (begun.status === "conflict") return sendProblem(response, 409, "conflict");
        if (begun.status === "repeated") {
          return begun.confirmed
            ? sendJson(response, 200, { sent: begun.sent })
            : unavailable(response, ltiScoresPost.id, new Error("lti13 repeated"));
        }
        if (begun.status !== "ok") {
          return unavailable(response, ltiScoresPost.id, new Error(begun.status));
        }
        const timestamp = new Date(now() * 1000).toISOString();
        const failures: string[] = [];
        let sent = 0;
        for (const target of begun.targets) {
          const registration = registrationOf(target.issuer, target.clientId);
          let outcome: Lti13ScoreOutcome = "sent";
          try {
            if (registration === undefined) throw new Lti13Error("registration");
            await postScore(
              serviceDeps(registration),
              { ags: { scope: [SCOPE_SCORE], lineitem: target.lineitemUrl }, nrps: null },
              {
                platformUserId: target.platformUserId,
                scoreGiven: input.scoreGiven,
                scoreMaximum: input.scoreMaximum,
                ...(input.comment === undefined ? {} : { comment: input.comment }),
                activityProgress: "Completed",
                gradingProgress: "FullyGraded",
                timestamp,
              },
            );
            sent += 1;
          } catch (error) {
            outcome = scoreOutcomeOf(error);
            failures.push(error instanceof Lti13Error ? error.code : "unknown");
          }
          const recorded = await store.recordScoreOutcome(token, target.eventId, outcome);
          // The event stays pending when this fails: it says no more than is known.
          if (recorded.status !== "ok") failures.push(`record ${recorded.status}`);
        }
        if (failures.length > 0) {
          return unavailable(response, ltiScoresPost.id, new Error(`lti13 ${failures.join(",")}`));
        }
        sendJson(response, 200, { sent });
      },
    },
    {
      contract: ltiMembersGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const assignmentId = params?.assignmentId ?? "";
        if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
        if (config === null) return sendProblem(response, 503, "unavailable");
        const result = await store.membersTarget(token, assignmentId);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found" || result.status === "invalid") {
          return sendProblem(response, 404, "not_found");
        }
        if (result.status !== "ok") {
          return unavailable(response, ltiMembersGet.id, new Error(result.status));
        }
        const target = result.target;
        if (target === null) return sendProblem(response, 404, "not_found");
        const registration = registrationOf(target.issuer, target.clientId);
        if (registration === undefined) {
          return unavailable(response, ltiMembersGet.id, new Error("lti13 registration"));
        }
        try {
          const members = await listMembers(serviceDeps(registration), {
            ags: null,
            nrps: { membershipsUrl: target.membershipsUrl },
          });
          const students = new Map(target.linked.map((l) => [l.platformUserId, l.studentId]));
          sendJson(response, 200, {
            members: members.map((member) => ({
              name: member.name,
              ltiRole: member.ltiRole,
              status: member.status,
              studentId: students.get(member.platformUserId) ?? null,
            })),
          });
        } catch (error) {
          const code = error instanceof Lti13Error ? error.code : "unknown";
          unavailable(response, ltiMembersGet.id, new Error(`lti13 ${code}`));
        }
      },
    },
  ];
}
