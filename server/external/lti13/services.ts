/**
 * LTI Advantage services: the access token (OAuth 2.0 client credentials with
 * a signed `client_assertion`, RFC 7523), Assignment and Grade Services (score
 * return) and Names and Role Provisioning (membership list).
 *
 * `fetch` is injected. Every address used here either comes from the
 * registration or is checked to lie on the same host as the endpoint the
 * platform announced in a verified launch, so a platform cannot make the tool
 * call another host.
 */
import { randomUUID } from "node:crypto";

import { Lti13Error } from "./errors.ts";
import { signRs256, type ToolSigner } from "./jws.ts";
import { roleOf, type ServiceEndpoints } from "./launch.ts";
import { PLATFORM_TIMEOUT_MS, readLimited, type FetchLike } from "./platform-keys.ts";
import type { PlatformRegistration } from "./registration.ts";

export const SCOPE_SCORE = "https://purl.imsglobal.org/spec/lti-ags/scope/score";
export const SCOPE_LINEITEM = "https://purl.imsglobal.org/spec/lti-ags/scope/lineitem";
export const SCOPE_NRPS =
  "https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly";
export const MAX_SERVICE_BYTES = 1024 * 1024;
export const MAX_MEMBERS = 5000;

const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

export type ServiceDeps = {
  registration: PlatformRegistration;
  signer: ToolSigner;
  fetchImpl?: FetchLike;
  nowSeconds: () => number;
};

async function call(
  deps: ServiceDeps,
  url: string,
  init: RequestInit,
): Promise<{ status: number; body: string; headers: Headers }> {
  let response: Response;
  try {
    response = await (deps.fetchImpl ?? fetch)(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(PLATFORM_TIMEOUT_MS),
    });
  } catch {
    throw new Lti13Error("platform_unavailable");
  }
  return {
    status: response.status,
    body: await readLimited(response, MAX_SERVICE_BYTES),
    headers: response.headers,
  };
}

export async function requestAccessToken(
  deps: ServiceDeps,
  scopes: readonly string[],
): Promise<string> {
  const now = deps.nowSeconds();
  const assertion = await signRs256(
    {
      iss: deps.registration.clientId,
      sub: deps.registration.clientId,
      aud: deps.registration.tokenEndpoint,
      iat: now,
      exp: now + 60,
      jti: randomUUID(),
    },
    deps.signer,
  );
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_assertion_type: ASSERTION_TYPE,
    client_assertion: assertion,
    scope: scopes.join(" "),
  });
  const answer = await call(deps, deps.registration.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString(),
  });
  if (answer.status >= 500) throw new Lti13Error("platform_unavailable");
  if (answer.status !== 200) throw new Lti13Error("platform_refused");
  let parsed: { access_token?: unknown; token_type?: unknown };
  try {
    parsed = JSON.parse(answer.body) as typeof parsed;
  } catch {
    throw new Lti13Error("platform_refused");
  }
  if (
    typeof parsed.access_token !== "string" ||
    parsed.access_token === "" ||
    (typeof parsed.token_type === "string" && parsed.token_type.toLowerCase() !== "bearer")
  )
    throw new Lti13Error("platform_refused");
  return parsed.access_token;
}

function sameHost(url: string, registration: PlatformRegistration): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Lti13Error("endpoint");
  }
  if (parsed.protocol !== "https:" || parsed.host !== new URL(registration.issuer).host)
    throw new Lti13Error("endpoint");
  return parsed;
}

export type ScoreInput = {
  /** The platform's user id from the launch. */
  platformUserId: string;
  scoreGiven: number;
  scoreMaximum: number;
  comment?: string;
  /** Both statuses are explicit: a score is never sent as "final" by accident. */
  activityProgress: "Initialized" | "Started" | "InProgress" | "Submitted" | "Completed";
  gradingProgress: "FullyGraded" | "Pending" | "PendingManual" | "Failed" | "NotReady";
  timestamp: string;
};

/** Posts one score to a line item (AGS 2.0 §3.4). Needs the `score` scope in the launch. */
export async function postScore(
  deps: ServiceDeps,
  endpoints: ServiceEndpoints,
  input: ScoreInput,
): Promise<void> {
  const lineitem = endpoints.ags?.lineitem;
  if (!endpoints.ags?.scope.includes(SCOPE_SCORE) || !lineitem) throw new Lti13Error("scope");
  if (
    !Number.isFinite(input.scoreGiven) ||
    !Number.isFinite(input.scoreMaximum) ||
    input.scoreGiven < 0 ||
    input.scoreMaximum <= 0 ||
    input.scoreGiven > input.scoreMaximum
  )
    throw new Lti13Error("claims");
  const base = sameHost(lineitem, deps.registration);
  const target = new URL(`${base.pathname.replace(/\/$/u, "")}/scores`, base);
  target.search = base.search;
  const token = await requestAccessToken(deps, [SCOPE_SCORE]);
  const answer = await call(deps, target.toString(), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/vnd.ims.lis.v1.score+json",
    },
    body: JSON.stringify({
      userId: input.platformUserId,
      scoreGiven: input.scoreGiven,
      scoreMaximum: input.scoreMaximum,
      ...(input.comment === undefined ? {} : { comment: input.comment }),
      activityProgress: input.activityProgress,
      gradingProgress: input.gradingProgress,
      timestamp: input.timestamp,
    }),
  });
  if (answer.status >= 500) throw new Lti13Error("platform_unavailable");
  if (answer.status < 200 || answer.status >= 300) throw new Lti13Error("platform_refused");
}

export type Member = {
  platformUserId: string;
  /** The name as the platform gives it (no e-mail is kept); null when none or unusable. */
  name: string | null;
  ltiRole: "teacher" | "student" | "other";
  status: "Active" | "Inactive";
};

/** Reads the membership list of the launch's context (NRPS 2.0), following `rel=next` on the same host. */
export async function listMembers(
  deps: ServiceDeps,
  endpoints: ServiceEndpoints,
): Promise<Member[]> {
  if (!endpoints.nrps) throw new Lti13Error("scope");
  const token = await requestAccessToken(deps, [SCOPE_NRPS]);
  const members: Member[] = [];
  let next: string | null = endpoints.nrps.membershipsUrl;
  for (let page = 0; next !== null; page += 1) {
    if (page >= 50) throw new Lti13Error("platform_unavailable");
    const url = sameHost(next, deps.registration);
    const answer = await call(deps, url.toString(), {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.ims.lti-nrps.v2.membershipcontainer+json",
      },
    });
    if (answer.status >= 500) throw new Lti13Error("platform_unavailable");
    if (answer.status !== 200) throw new Lti13Error("platform_refused");
    let parsed: { members?: unknown };
    try {
      parsed = JSON.parse(answer.body) as typeof parsed;
    } catch {
      throw new Lti13Error("platform_refused");
    }
    if (!Array.isArray(parsed.members)) throw new Lti13Error("platform_refused");
    for (const raw of parsed.members as unknown[]) {
      const m = raw as { user_id?: unknown; roles?: unknown; status?: unknown; name?: unknown };
      if (typeof m.user_id !== "string" || m.user_id === "") continue;
      members.push({
        platformUserId: m.user_id,
        name: memberName(m.name),
        ltiRole: memberRole(m.roles),
        status: m.status === "Inactive" ? "Inactive" : "Active",
      });
      if (members.length > MAX_MEMBERS) throw new Lti13Error("platform_unavailable");
    }
    next = nextLink(answer.headers.get("link"));
  }
  return members;
}

function memberName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const text = name.normalize("NFC").trim();
  return text !== "" && [...text].length <= 255 && !/[\p{Cc}\p{Cf}]/u.test(text) ? text : null;
}

function memberRole(roles: unknown): Member["ltiRole"] {
  return roleOf(roles);
}

function nextLink(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const m = /^\s*<([^>]+)>\s*;\s*rel="?next"?\s*$/u.exec(part);
    if (m) return m[1] ?? null;
  }
  return null;
}
