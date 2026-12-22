/**
 * The LTI 1.3 launch (IMS Security Framework 1.0, LTI Core 1.3): third-party
 * initiated OIDC login, then verification of the platform's id token.
 *
 * What a launch does NOT do (hard rule D-09, C-23): it never creates a
 * session and never signs anybody in. A verified launch says "this platform
 * context asks for this resource"; the person still signs in through
 * AAI@EduHr, and access to content still comes from the relation (student in
 * the course, teacher of the assignment), never from the role the platform
 * claims. `ltiRole` is information for choosing what to show after that login.
 */
import { randomBytes } from "node:crypto";

import { Lti13Error } from "./errors.ts";
import { verifyRs256, type Json, type PlatformKeySource } from "./jws.ts";
import type { AaiIdentityClaim, PlatformRegistration } from "./registration.ts";

export const MESSAGE_RESOURCE_LINK = "LtiResourceLinkRequest";
export const MESSAGE_DEEP_LINKING = "LtiDeepLinkingRequest";
export const ATTEMPT_LIFETIME_SECONDS = 300;
export const CLOCK_TOLERANCE_SECONDS = 60;
/** An id token older than this (plus tolerance) is refused, whatever its `exp`. */
export const MAX_TOKEN_AGE_SECONDS = 600;

const CLAIM = "https://purl.imsglobal.org/spec/lti/claim/";
const AGS = "https://purl.imsglobal.org/spec/lti-ags/claim/endpoint";
const NRPS = "https://purl.imsglobal.org/spec/lti-nrps/claim/namesroleservice";
const DEEP = "https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings";

/** What the browser and the platform checks need to remember between the two requests. */
export type LaunchAttempt = {
  state: string;
  nonce: string;
  issuer: string;
  clientId: string;
  targetLinkUri: string;
  /** Seconds since the epoch. */
  expiresAt: number;
};

/** Single-use storage of attempts; `take` deletes what it returns. */
export type LaunchAttemptStore = {
  put(attempt: LaunchAttempt): Promise<void>;
  take(state: string): Promise<LaunchAttempt | undefined>;
};

export type InitiationParams = {
  iss: string | null;
  loginHint: string | null;
  targetLinkUri: string | null;
  ltiMessageHint: string | null;
  clientId: string | null;
  ltiDeploymentId: string | null;
};

export type InitiationResult = {
  /** Where to send the browser (302): the platform's authorization endpoint. */
  redirectTo: URL;
  /** The value for the short-lived binding cookie that the callback must send back. */
  binding: string;
};

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

/** `target_link_uri` must be on the tool's own origin: no open redirect. */
export function targetLinkAllowed(target: string, toolOrigin: string): boolean {
  try {
    const url = new URL(target);
    return (
      url.origin === toolOrigin && url.username === "" && url.password === "" && url.hash === ""
    );
  } catch {
    return false;
  }
}

export async function startLaunch(input: {
  params: InitiationParams;
  registrations: readonly PlatformRegistration[];
  store: LaunchAttemptStore;
  toolOrigin: string;
  redirectUri: string;
  nowSeconds: number;
}): Promise<InitiationResult> {
  const { params } = input;
  if (!params.iss || !params.loginHint || !params.targetLinkUri) throw new Lti13Error("initiation");
  const matches = input.registrations.filter(
    (r) => r.issuer === params.iss && (params.clientId === null || r.clientId === params.clientId),
  );
  if (matches.length !== 1) throw new Lti13Error("registration");
  const registration = matches[0] as PlatformRegistration;
  if (
    params.ltiDeploymentId !== null &&
    !registration.deploymentIds.includes(params.ltiDeploymentId)
  )
    throw new Lti13Error("deployment");
  if (!targetLinkAllowed(params.targetLinkUri, input.toolOrigin))
    throw new Lti13Error("initiation");

  const attempt: LaunchAttempt = {
    state: randomToken(),
    nonce: randomToken(),
    issuer: registration.issuer,
    clientId: registration.clientId,
    targetLinkUri: params.targetLinkUri,
    expiresAt: input.nowSeconds + ATTEMPT_LIFETIME_SECONDS,
  };
  await input.store.put(attempt);

  const url = new URL(registration.authorizationEndpoint);
  const q = url.searchParams;
  q.set("scope", "openid");
  q.set("response_type", "id_token");
  q.set("response_mode", "form_post");
  q.set("prompt", "none");
  q.set("client_id", registration.clientId);
  q.set("redirect_uri", input.redirectUri);
  q.set("login_hint", params.loginHint);
  if (params.ltiMessageHint) q.set("lti_message_hint", params.ltiMessageHint);
  q.set("state", attempt.state);
  q.set("nonce", attempt.nonce);
  return { redirectTo: url, binding: attempt.state };
}

export type LtiRole = "teacher" | "student" | "other";

export type ServiceEndpoints = {
  ags: { scope: readonly string[]; lineitems?: string; lineitem?: string } | null;
  nrps: { membershipsUrl: string } | null;
};

export type VerifiedLaunch = {
  messageType: typeof MESSAGE_RESOURCE_LINK | typeof MESSAGE_DEEP_LINKING;
  issuer: string;
  clientId: string;
  deploymentId: string;
  /** The platform's user id: opaque, scoped to `issuer`, never an account key. */
  platformUserId: string;
  /**
   * The AAI@EduHr identity (hrEduPersonUniqueID) the token names in the claim
   * the registration names, or null. It opens nothing: it only lets the claim
   * check that the account signing in is the same person.
   */
  platformAaiId: string | null;
  ltiRole: LtiRole;
  targetLinkUri: string;
  context: { id: string; label: string | null; title: string | null } | null;
  resourceLinkId: string | null;
  deepLinking: { returnUrl: string; data: string | null; acceptTypes: readonly string[] } | null;
  services: ServiceEndpoints;
};

function str(value: unknown, max = 2048): string | undefined {
  return typeof value === "string" &&
    value !== "" &&
    value.length <= max &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
    ? value
    : undefined;
}

function httpsOrUndefined(value: unknown): string | undefined {
  const text = str(value);
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && url.username === "" && url.password === ""
      ? text
      : undefined;
  } catch {
    return undefined;
  }
}

function obj(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

export function roleOf(roles: unknown): LtiRole {
  if (!Array.isArray(roles)) return "other";
  const names = roles.filter((r): r is string => typeof r === "string");
  const has = (needle: string): boolean =>
    names.some(
      (r) =>
        r === `http://purl.imsglobal.org/vocab/lis/v2/membership#${needle}` ||
        r.startsWith(`http://purl.imsglobal.org/vocab/lis/v2/membership/${needle}#`),
    );
  // The most trusting reading is never taken: a token that claims both is "other".
  const teacher = has("Instructor") || has("ContentDeveloper");
  const student = has("Learner");
  if (teacher && student) return "other";
  return teacher ? "teacher" : student ? "student" : "other";
}

function aaiIdOf(payload: Json, claim: AaiIdentityClaim): string | null {
  const holder =
    claim === "lis_person_sourcedid" ? obj(payload[`${CLAIM}lis`]) : obj(payload[`${CLAIM}ext`]);
  const field = claim === "lis_person_sourcedid" ? "person_sourcedid" : "user_username";
  return str(holder?.[field], 255) ?? null;
}

function audienceOk(payload: Json, clientId: string): boolean {
  const { aud, azp } = payload;
  if (typeof aud === "string") return aud === clientId && (azp === undefined || azp === clientId);
  return Array.isArray(aud) && aud.includes(clientId) && (aud.length === 1 || azp === clientId);
}

export async function finishLaunch(input: {
  idToken: string;
  state: string;
  /** The binding cookie value the browser sent back. */
  binding: string | null;
  registrations: readonly PlatformRegistration[];
  keysFor: (registration: PlatformRegistration) => PlatformKeySource;
  store: LaunchAttemptStore;
  nowSeconds: number;
}): Promise<VerifiedLaunch> {
  // The state is single-use: taking it first means a replayed form post fails
  // whatever else is wrong with it.
  const attempt = await input.store.take(input.state);
  if (!attempt || input.binding === null || input.binding !== attempt.state)
    throw new Lti13Error("state");
  if (attempt.expiresAt < input.nowSeconds) throw new Lti13Error("state");

  const registration = input.registrations.find(
    (r) => r.issuer === attempt.issuer && r.clientId === attempt.clientId,
  );
  if (!registration) throw new Lti13Error("registration");

  const { payload } = await verifyRs256(input.idToken, input.keysFor(registration));
  const now = input.nowSeconds;
  const tol = CLOCK_TOLERANCE_SECONDS;

  if (payload.iss !== registration.issuer) throw new Lti13Error("token_issuer");
  if (!audienceOk(payload, registration.clientId)) throw new Lti13Error("token_audience");
  const { exp, iat, nbf } = payload;
  if (typeof exp !== "number" || typeof iat !== "number" || !Number.isFinite(exp + iat))
    throw new Lti13Error("token_time");
  if (exp + tol < now || iat - tol > now || now - iat > MAX_TOKEN_AGE_SECONDS + tol)
    throw new Lti13Error("token_time");
  if (nbf !== undefined && (typeof nbf !== "number" || nbf - tol > now))
    throw new Lti13Error("token_time");
  if (payload.nonce !== attempt.nonce) throw new Lti13Error("token_nonce");

  if (payload[`${CLAIM}version`] !== "1.3.0") throw new Lti13Error("version");
  const deploymentId = str(payload[`${CLAIM}deployment_id`], 255);
  if (!deploymentId || !registration.deploymentIds.includes(deploymentId))
    throw new Lti13Error("deployment");
  const messageType = payload[`${CLAIM}message_type`];
  if (messageType !== MESSAGE_RESOURCE_LINK && messageType !== MESSAGE_DEEP_LINKING)
    throw new Lti13Error("message_type");

  const sub = str(payload.sub, 255);
  if (!sub) throw new Lti13Error("claims");
  const targetLinkUri = str(payload[`${CLAIM}target_link_uri`]);
  if (!targetLinkUri || targetLinkUri !== attempt.targetLinkUri) throw new Lti13Error("claims");

  const resourceLink = obj(payload[`${CLAIM}resource_link`]);
  const resourceLinkId = resourceLink ? (str(resourceLink.id, 255) ?? null) : null;
  if (messageType === MESSAGE_RESOURCE_LINK && resourceLinkId === null)
    throw new Lti13Error("claims");

  const ctx = obj(payload[`${CLAIM}context`]);
  const contextId = ctx ? str(ctx.id, 255) : undefined;
  const context = contextId
    ? { id: contextId, label: str(ctx?.label, 255) ?? null, title: str(ctx?.title, 255) ?? null }
    : null;

  let deepLinking: VerifiedLaunch["deepLinking"] = null;
  if (messageType === MESSAGE_DEEP_LINKING) {
    const settings = obj(payload[DEEP]);
    const returnUrl = httpsOrUndefined(settings?.deep_link_return_url);
    const accept = settings?.accept_types;
    if (!returnUrl || !Array.isArray(accept)) throw new Lti13Error("claims");
    deepLinking = {
      returnUrl,
      data: str(settings?.data, 1024) ?? null,
      acceptTypes: accept.filter((t): t is string => typeof t === "string"),
    };
  }

  const ags = obj(payload[AGS]);
  const nrps = obj(payload[NRPS]);
  const membershipsUrl = httpsOrUndefined(nrps?.context_memberships_url);
  const services: ServiceEndpoints = {
    ags: ags
      ? {
          scope: Array.isArray(ags.scope)
            ? ags.scope.filter((s): s is string => typeof s === "string")
            : [],
          ...(httpsOrUndefined(ags.lineitems)
            ? { lineitems: httpsOrUndefined(ags.lineitems) as string }
            : {}),
          ...(httpsOrUndefined(ags.lineitem)
            ? { lineitem: httpsOrUndefined(ags.lineitem) as string }
            : {}),
        }
      : null,
    nrps: membershipsUrl ? { membershipsUrl } : null,
  };

  return {
    messageType,
    issuer: registration.issuer,
    clientId: registration.clientId,
    deploymentId,
    platformUserId: sub,
    platformAaiId: aaiIdOf(payload, registration.aaiIdentityClaim),
    ltiRole: roleOf(payload[`${CLAIM}roles`]),
    targetLinkUri,
    context,
    resourceLinkId,
    deepLinking,
    services,
  };
}
