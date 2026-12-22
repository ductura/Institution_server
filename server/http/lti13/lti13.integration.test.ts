import { generateKeyPairSync, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type {
  Lti13Claim,
  Lti13LaunchClaims,
  Lti13ScoreTarget,
  Lti13Store,
} from "../../database/index.ts";
import { createLocalSigner, signRs256 } from "../../external/lti13/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { cookieValue, createLti13RoutesFor, LTI_LAUNCH_COOKIE, LTI_STATE_COOKIE } from "./index.ts";
import type { Lti13Config } from "./config.ts";

// LTI13-SRV: the HTTP edge over a store in memory and an invented platform
// (RSA keys made here, its JWKS, token, score and membership endpoints behind
// a fake fetch). Who may claim, link, answer, send and read is the database's
// (db/main/tests/422-lti13-tool.sql, server/database/lti13). Fictional data.
const ORIGIN = "https://ductura.example.invalid";
const ISS = "https://lms.example.invalid";
const ISS2 = "https://merlin.example.invalid";
const TOKEN = "L".repeat(43);
const NOW = 1_900_000_000;
const LAUNCH_ID = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1b01";
const ASSIGNMENT = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1ba1";
const STUDENT = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1b51";
const LTI = "https://purl.imsglobal.org/spec/lti/claim/";
const LEARNER = "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner";

const platformKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const platform = createLocalSigner("platform-1", platformKey.privateKey);
const toolKey = generateKeyPairSync("rsa", { modulusLength: 2048 });

const REGISTRATION = {
  institution: "fak-a",
  issuer: ISS,
  clientId: "klijent-1",
  authorizationEndpoint: `${ISS}/auth`,
  jwksUri: `${ISS}/jwks`,
  tokenEndpoint: `${ISS}/token`,
  deploymentIds: ["postava-1"],
  aaiIdentityClaim: "ext_user_username" as const,
};
const CONFIG: Lti13Config = {
  registrations: [
    REGISTRATION,
    {
      ...REGISTRATION,
      issuer: ISS2,
      authorizationEndpoint: `${ISS2}/auth`,
      jwksUri: `${ISS2}/jwks`,
      tokenEndpoint: `${ISS2}/token`,
    },
  ],
  signer: createLocalSigner("alat-1", toolKey.privateKey),
  toolOrigin: ORIGIN,
};

type Kept = { nonce: string; issuer: string; clientId: string; target: string; taken: boolean };

function memoryStore() {
  const attempts = new Map<string, Kept>();
  const records = new Map<string, Lti13LaunchClaims>();
  let targets: Lti13ScoreTarget[] = [];
  let claimSlug = "fak-a";
  let claimed: Lti13Claim | null = null;
  let begun: Awaited<ReturnType<Lti13Store["beginScore"]>> | null = null;
  const beginArguments: unknown[][] = [];
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
  const store: Lti13Store = {
    async putAttempt(input) {
      attempts.set(hex(input.stateSha256), {
        nonce: input.nonce,
        issuer: input.issuer,
        clientId: input.clientId,
        target: input.targetLinkUri,
        taken: false,
      });
      return { status: "ok" };
    },
    async takeAttempt(stateSha256) {
      const kept = attempts.get(hex(stateSha256));
      if (kept === undefined || kept.taken) return { status: "not_found" };
      kept.taken = true;
      return {
        status: "ok",
        attempt: {
          nonce: kept.nonce,
          issuer: kept.issuer,
          clientId: kept.clientId,
          targetLinkUri: kept.target,
          expiresAt: NOW + 300,
        },
      };
    },
    async recordLaunch(_state, handle, claims) {
      records.set(hex(handle), claims);
      return { status: "ok" };
    },
    async claim(token, handle, accept) {
      if (token !== TOKEN) return { status: "unauthenticated" };
      const record = records.get(hex(handle));
      if (record === undefined) return { status: "not_found" };
      const claim: Lti13Claim = {
        launchId: LAUNCH_ID,
        issuer: ISS,
        clientId: "klijent-1",
        institutionSlug: claimSlug,
        messageType: record.messageType,
        ltiRole: record.ltiRole,
        contextTitle: record.contextTitle,
        assignmentId: null,
        suggestedAssignmentId: null,
      };
      if (!accept(claim)) return { status: "not_found" };
      claimed = claim;
      return { status: "ok", claim };
    },
    async linkResource(_token, launchId, assignmentId) {
      if (launchId !== LAUNCH_ID) return { status: "not_found" };
      return { status: "ok", link: { assignmentId, scores: true, members: true } };
    },
    async deepLinkTarget(_token, launchId, _assignmentId, answer) {
      if (launchId !== LAUNCH_ID) return { status: "not_found" };
      const target = {
        issuer: ISS,
        clientId: "klijent-1",
        deploymentId: "postava-1",
        returnUrl: `${ISS}/deep/return`,
        data: "podatak-1",
        title: "Seminar Alfa",
      };
      return { status: "ok", target, jwt: await answer(target) };
    },
    async beginScore(...given) {
      const [, assignmentId, studentId] = given;
      beginArguments.push(given.slice(1));
      if (begun !== null) return begun;
      if (assignmentId !== ASSIGNMENT || studentId !== STUDENT) return { status: "not_found" };
      calls.push(`begin ${targets.map((t) => t.eventId).join(",")} (committed)`);
      return { status: "ok", targets };
    },
    async recordScoreOutcome(_token, eventId, outcome) {
      calls.push(`outcome ${eventId} ${outcome}`);
      return { status: "ok" };
    },
    async membersTarget(_token, assignmentId) {
      if (assignmentId !== ASSIGNMENT) return { status: "not_found" };
      return {
        status: "ok",
        target: {
          issuer: ISS,
          clientId: "klijent-1",
          membershipsUrl: `${ISS}/memberships/1`,
          linked: [{ platformUserId: "korisnik-1", studentId: STUDENT }],
        },
      };
    },
  };
  return {
    store,
    records,
    setTargets: (next: Lti13ScoreTarget[]) => (targets = next),
    /** What the store answers instead of beginning a sending. */
    setBegun: (next: NonNullable<typeof begun>) => (begun = next),
    beginArguments,
    setSlug: (slug: string) => (claimSlug = slug),
    claimed: () => claimed,
  };
}

// Every store call and every platform call, in the order they happened.
const calls: string[] = [];
let scoreStatus = 200;
let secondScore: "ok" | "refused" | "silent" = "ok";
const platformCalls: string[] = [];
const platformFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  platformCalls.push(`${init?.method ?? "GET"} ${url}`);
  calls.push(`platform ${url}`);
  if (url === `${ISS2}/token`)
    return new Response(
      JSON.stringify({ access_token: "pristup-2", token_type: "Bearer", expires_in: 300 }),
    );
  if (url === `${ISS2}/lineitems/9/scores`) {
    if (secondScore === "silent") throw new DOMException("time-out", "TimeoutError");
    return new Response("", { status: secondScore === "ok" ? 200 : 403 });
  }
  if (url === `${ISS}/jwks`)
    return new Response(
      JSON.stringify({ keys: [{ ...platform.publicJwk, kid: "platform-1", alg: "RS256" }] }),
    );
  if (url === `${ISS}/token`)
    return new Response(
      JSON.stringify({ access_token: "pristup-1", token_type: "Bearer", expires_in: 300 }),
    );
  if (url === `${ISS}/lineitems/1/scores`) return new Response("", { status: scoreStatus });
  if (url === `${ISS}/memberships/1`)
    return new Response(
      JSON.stringify({
        members: [
          {
            user_id: "korisnik-1",
            roles: [LEARNER],
            name: "Studentica Beta",
            email: "beta@example.invalid",
          },
          { user_id: "korisnik-2", roles: [LEARNER] },
        ],
      }),
    );
  return new Response("", { status: 404 });
}) as typeof fetch;

const EVENT_1 = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1be1";
const EVENT_2 = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1be2";
const TARGET_1: Lti13ScoreTarget = {
  eventId: EVENT_1,
  issuer: ISS,
  clientId: "klijent-1",
  lineitemUrl: `${ISS}/lineitems/1`,
  platformUserId: "korisnik-1",
};
const TARGET_2: Lti13ScoreTarget = {
  eventId: EVENT_2,
  issuer: ISS2,
  clientId: "klijent-1",
  lineitemUrl: `${ISS2}/lineitems/9`,
  platformUserId: "korisnik-9",
};

let memory: ReturnType<typeof memoryStore>;
let server: Running;
let base: string;

async function start(config: Lti13Config | null) {
  memory = memoryStore();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createLti13RoutesFor(
      { withActor: () => Promise.reject(new Error("no database here")) },
      { config, store: memory.store, fetchImpl: platformFetch, nowSeconds: () => NOW },
    ),
  });
  base = `http://127.0.0.1:${server.port}/api/v1/lti`;
}

beforeEach(async () => {
  scoreStatus = 200;
  secondScore = "ok";
  calls.length = 0;
  platformCalls.length = 0;
  await start(CONFIG);
});
afterEach(async () => await server.close());

const FORM = { "content-type": "application/x-www-form-urlencoded" };
const INITIATION = {
  iss: ISS,
  login_hint: "savjet-1",
  target_link_uri: `${ORIGIN}/aplikacija/lti`,
  client_id: "klijent-1",
  lti_deployment_id: "postava-1",
};

async function login(): Promise<{ state: string; nonce: string; binding: string }> {
  const answer = await fetch(`${base}/initiation?${new URLSearchParams(INITIATION)}`, {
    redirect: "manual",
  });
  expect(answer.status).toBe(303);
  const location = new URL(answer.headers.get("location")!);
  const cookie = answer.headers.getSetCookie()[0]!;
  return {
    state: location.searchParams.get("state")!,
    nonce: location.searchParams.get("nonce")!,
    binding: cookieValue(cookie.split(";")[0], LTI_STATE_COOKIE)!,
  };
}

function idToken(nonce: string, extra: Record<string, unknown> = {}): Promise<string> {
  return signRs256(
    {
      iss: ISS,
      aud: "klijent-1",
      sub: "korisnik-1",
      iat: NOW - 5,
      exp: NOW + 300,
      nonce,
      [`${LTI}version`]: "1.3.0",
      [`${LTI}deployment_id`]: "postava-1",
      [`${LTI}message_type`]: "LtiResourceLinkRequest",
      [`${LTI}target_link_uri`]: `${ORIGIN}/aplikacija/lti`,
      [`${LTI}resource_link`]: { id: "veza-1" },
      [`${LTI}roles`]: [LEARNER],
      [`${LTI}context`]: { id: "kontekst-1", title: "Kolegij Alfa" },
      [`${LTI}ext`]: { user_username: "ana@fak-a.example" },
      "https://purl.imsglobal.org/spec/lti-ags/claim/endpoint": {
        scope: ["https://purl.imsglobal.org/spec/lti-ags/scope/score"],
        lineitem: `${ISS}/lineitems/1`,
      },
      ...extra,
    },
    platform,
  );
}

function launch(state: string, token: string, binding: string | null): Promise<Response> {
  return fetch(`${base}/launch`, {
    method: "POST",
    redirect: "manual",
    headers: {
      ...FORM,
      // A platform's form_post: cross-site, with its own Origin.
      origin: ISS,
      "sec-fetch-site": "cross-site",
      ...(binding === null ? {} : { cookie: `${LTI_STATE_COOKIE}=${binding}` }),
    },
    body: new URLSearchParams({ id_token: token, state }).toString(),
  });
}

describe("login and launch", () => {
  it("starts a login: 303 to the platform with state and nonce, and the binding cookie", async () => {
    const answer = await fetch(`${base}/initiation?${new URLSearchParams(INITIATION)}`, {
      redirect: "manual",
    });
    expect(answer.status).toBe(303);
    const location = new URL(answer.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(`${ISS}/auth`);
    expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/v1/lti/launch`);
    expect(location.searchParams.get("response_mode")).toBe("form_post");
    const [cookie] = answer.headers.getSetCookie();
    expect(cookie).toMatch(
      /^__Secure-ductura-lti-state=[A-Za-z0-9_-]{43}; Path=\/api\/v1\/lti\/launch; Max-Age=300; Secure; HttpOnly; SameSite=None$/u,
    );
    expect(cookie).not.toContain("ductus_session");
  });

  it("takes a cross-site form post for the login as well", async () => {
    const answer = await fetch(`${base}/initiation`, {
      method: "POST",
      redirect: "manual",
      headers: { ...FORM, origin: ISS, "sec-fetch-site": "cross-site" },
      body: new URLSearchParams(INITIATION).toString(),
    });
    expect(answer.status).toBe(303);
  });

  it.each([
    ["an unknown platform", { ...INITIATION, iss: "https://drugi.example.invalid" }],
    ["an unknown deployment", { ...INITIATION, lti_deployment_id: "druga" }],
    [
      "a target on another origin",
      { ...INITIATION, target_link_uri: "https://zlo.example.invalid/" },
    ],
    ["no login hint", { iss: ISS, target_link_uri: `${ORIGIN}/aplikacija/lti` }],
  ])("refuses %s with a page and no cookie", async (_what, query) => {
    const answer = await fetch(`${base}/initiation?${new URLSearchParams(query)}`, {
      redirect: "manual",
    });
    expect(answer.status).toBe(400);
    expect(answer.headers.get("content-type")).toContain("text/html");
    expect(answer.headers.getSetCookie()).toEqual([]);
  });

  it("refuses a parameter sent twice", async () => {
    const answer = await fetch(`${base}/initiation?${new URLSearchParams(INITIATION)}&iss=${ISS}`, {
      redirect: "manual",
    });
    expect(answer.status).toBe(400);
  });

  it("verifies the launch, records it and sends the browser to the page with a handle", async () => {
    const { state, nonce, binding } = await login();
    const answer = await launch(state, await idToken(nonce), binding);
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe("/aplikacija/lti");
    const cookies = answer.headers.getSetCookie();
    expect(cookies[0]).toMatch(
      /^__Host-ductura-lti-launch=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax$/u,
    );
    expect(cookies[1]).toContain(`${LTI_STATE_COOKIE}=; Path=/api/v1/lti/launch; Max-Age=0`);
    expect(cookies.join()).not.toContain("ductus_session");
    expect([...memory.records.values()]).toEqual([
      {
        messageType: "resource_link",
        deploymentId: "postava-1",
        platformUserId: "korisnik-1",
        platformAaiId: "ana@fak-a.example",
        ltiRole: "student",
        contextId: "kontekst-1",
        contextTitle: "Kolegij Alfa",
        resourceLinkId: "veza-1",
        deepLinkReturnUrl: null,
        deepLinkData: null,
        lineitemUrl: `${ISS}/lineitems/1`,
        membershipsUrl: null,
      },
    ]);
  });

  it("refuses a launch without the binding cookie, or with another browser's", async () => {
    const first = await login();
    expect((await launch(first.state, await idToken(first.nonce), null)).status).toBe(400);
    const second = await login();
    const other = await login();
    expect((await launch(second.state, await idToken(second.nonce), other.binding)).status).toBe(
      400,
    );
    expect(memory.records.size).toBe(0);
  });

  it("refuses a replayed launch: the state is taken once", async () => {
    const { state, nonce, binding } = await login();
    const token = await idToken(nonce);
    expect((await launch(state, token, binding)).status).toBe(303);
    expect((await launch(state, token, binding)).status).toBe(400);
  });

  it.each([
    ["a wrong nonce", { nonce: "drugi" }],
    ["another audience", { aud: "drugi-klijent" }],
    ["an old token", { iat: NOW - 4000, exp: NOW - 3000 }],
    ["another deployment", { [`${LTI}deployment_id`]: "druga" }],
    [
      "a Deep Linking request that refuses links",
      {
        [`${LTI}message_type`]: "LtiDeepLinkingRequest",
        "https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings": {
          deep_link_return_url: `${ISS}/deep/return`,
          accept_types: ["file"],
        },
      },
    ],
  ])("refuses %s", async (_what, extra) => {
    const { state, nonce, binding } = await login();
    expect((await launch(state, await idToken(nonce, extra), binding)).status).toBe(400);
    expect(memory.records.size).toBe(0);
  });

  it("refuses a token signed by another key", async () => {
    const { state, nonce, binding } = await login();
    const stranger = createLocalSigner(
      "platform-1",
      generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey,
    );
    const forged = await signRs256(
      JSON.parse(Buffer.from((await idToken(nonce)).split(".")[1]!, "base64url").toString()),
      stranger,
    );
    expect((await launch(state, forged, binding)).status).toBe(400);
  });
});

describe("the signed-in account", () => {
  const session = {
    cookie: `__Host-ductus_session=${TOKEN}`,
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
  };
  const json = { ...session, "content-type": "application/json" };

  async function launched(): Promise<string> {
    const { state, nonce, binding } = await login();
    const answer = await launch(state, await idToken(nonce), binding);
    return cookieValue(answer.headers.getSetCookie()[0]!.split(";")[0], LTI_LAUNCH_COOKIE)!;
  }

  it("claims the launch after the AAI@EduHr login, never before", async () => {
    const handle = await launched();
    const claim = (cookie: string) =>
      fetch(`${base}/launch/claim`, { method: "POST", headers: { ...session, cookie } });
    expect((await claim(`${LTI_LAUNCH_COOKIE}=${handle}`)).status).toBe(401);
    expect((await claim(`__Host-ductus_session=${TOKEN}`)).status).toBe(404);
    // An ended session without a handle is 401, as with one: the database decides first.
    expect((await claim(`__Host-ductus_session=${"Z".repeat(43)}`)).status).toBe(401);
    const answer = await claim(`__Host-ductus_session=${TOKEN}; ${LTI_LAUNCH_COOKIE}=${handle}`);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      launchId: LAUNCH_ID,
      messageType: "resource_link",
      ltiRole: "student",
      contextTitle: "Kolegij Alfa",
      assignmentId: null,
      suggestedAssignmentId: null,
    });
  });

  it("refuses a claim when the registration is not the claimer's institution", async () => {
    const handle = await launched();
    memory.setSlug("fak-b");
    const answer = await fetch(`${base}/launch/claim`, {
      method: "POST",
      headers: {
        ...session,
        cookie: `__Host-ductus_session=${TOKEN}; ${LTI_LAUNCH_COOKIE}=${handle}`,
      },
    });
    expect(answer.status).toBe(404);
    expect(memory.claimed()).toBeNull();
  });

  it("refuses a claim from another site", async () => {
    const answer = await fetch(`${base}/launch/claim`, {
      method: "POST",
      headers: { ...session, origin: ISS, "sec-fetch-site": "cross-site" },
    });
    expect(answer.status).toBe(403);
  });

  it("links a resource link, and refuses a malformed launch id as not found", async () => {
    const ok = await fetch(`${base}/launches/${LAUNCH_ID}/resource-link`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ assignmentId: ASSIGNMENT }),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ assignmentId: ASSIGNMENT, scores: true, members: true });
    const bad = await fetch(`${base}/launches/nije-id/resource-link`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ assignmentId: ASSIGNMENT }),
    });
    expect(bad.status).toBe(404);
    const extra = await fetch(`${base}/launches/${LAUNCH_ID}/resource-link`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ assignmentId: ASSIGNMENT, role: "teacher" }),
    });
    expect(extra.status).toBe(422);
  });

  it("answers Deep Linking with a response signed by the tool's key", async () => {
    const answer = await fetch(`${base}/launches/${LAUNCH_ID}/deep-link`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ assignmentId: ASSIGNMENT }),
    });
    expect(answer.status).toBe(200);
    const { returnUrl, jwt } = (await answer.json()) as { returnUrl: string; jwt: string };
    expect(returnUrl).toBe(`${ISS}/deep/return`);
    const [h, p, s] = jwt.split(".") as [string, string, string];
    expect(
      verify("sha256", Buffer.from(`${h}.${p}`), toolKey.publicKey, Buffer.from(s, "base64url")),
    ).toBe(true);
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(payload.aud).toBe(ISS);
    expect(payload["https://purl.imsglobal.org/spec/lti-dl/claim/data"]).toBe("podatak-1");
    expect(payload["https://purl.imsglobal.org/spec/lti-dl/claim/content_items"]).toEqual([
      {
        type: "ltiResourceLink",
        title: "Seminar Alfa",
        url: `${ORIGIN}/aplikacija/lti?assignment=${ASSIGNMENT}`,
        lineItem: { scoreMaximum: 100, label: "Seminar Alfa" },
      },
    ]);
  });

  const score = (body: Record<string, unknown> = {}) =>
    fetch(`${base}/assignments/${ASSIGNMENT}/scores`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        studentId: STUDENT,
        scoreGiven: 85,
        scoreMaximum: 100,
        confirmed: true,
        ...body,
      }),
    });

  it("records the attempt first, sends as final with no transaction open, then the outcome", async () => {
    memory.setTargets([TARGET_1]);
    const answer = await score();
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ sent: 1 });
    expect(calls).toEqual([
      `begin ${EVENT_1} (committed)`,
      `platform ${ISS}/token`,
      `platform ${ISS}/lineitems/1/scores`,
      `outcome ${EVENT_1} sent`,
    ]);
  });

  it("keeps the record of a score one platform took when another refuses it", async () => {
    memory.setTargets([TARGET_1, TARGET_2]);
    secondScore = "refused";
    expect((await score()).status).toBe(503);
    expect(calls.filter((c) => !c.startsWith("platform"))).toEqual([
      `begin ${EVENT_1},${EVENT_2} (committed)`,
      `outcome ${EVENT_1} sent`,
      `outcome ${EVENT_2} refused`,
    ]);
  });

  it("records unknown when a platform does not answer in time: it may hold the score", async () => {
    memory.setTargets([TARGET_1, TARGET_2]);
    secondScore = "silent";
    expect((await score()).status).toBe(503);
    expect(calls.filter((c) => c.startsWith("outcome"))).toEqual([
      `outcome ${EVENT_1} sent`,
      `outcome ${EVENT_2} unknown`,
    ]);
  });

  it("answers 503 and records refused when the only platform refuses the score", async () => {
    memory.setTargets([TARGET_1]);
    scoreStatus = 400;
    expect((await score({ scoreGiven: 5, scoreMaximum: 10 })).status).toBe(503);
    expect(calls.filter((c) => c.startsWith("outcome"))).toEqual([`outcome ${EVENT_1} refused`]);
  });

  const KEY = "0b0f4a52-6a51-4c43-9f43-2f6f1f0c9d11";

  it("gives the store the key and everything it is compared with, and sends once", async () => {
    memory.setTargets([TARGET_1]);
    expect((await score({ requestKey: KEY })).status).toBe(200);
    expect((await score({ requestKey: KEY, comment: "Izmišljena napomena" })).status).toBe(200);
    expect((await score()).status).toBe(200);
    const content = { requestKey: KEY, scoreGiven: 85, scoreMaximum: 100 };
    expect(memory.beginArguments).toEqual([
      [ASSIGNMENT, STUDENT, { ...content, comment: null }],
      [ASSIGNMENT, STUDENT, { ...content, comment: "Izmišljena napomena" }],
      [ASSIGNMENT, STUDENT],
    ]);
  });

  it.each([
    [
      "200 when every platform took the score",
      { status: "repeated", sent: 2, confirmed: true },
      200,
    ],
    ["503 when that is not known", { status: "repeated", sent: 2, confirmed: false }, 503],
    ["409 with other content", { status: "conflict" }, 409],
  ] as const)("answers a repeated key and sends nothing: %s", async (_what, begun, status) => {
    memory.setTargets([TARGET_1, TARGET_2]);
    memory.setBegun(begun);
    const answer = await score({ requestKey: KEY });
    expect(answer.status).toBe(status);
    if (status === 200) expect(await answer.json()).toEqual({ sent: 2 });
    expect(calls).toEqual([]);
  });

  it.each([
    [
      "a malformed request key",
      {
        studentId: STUDENT,
        scoreGiven: 8,
        scoreMaximum: 10,
        confirmed: true,
        requestKey: "kljuc",
      },
    ],
    ["no confirmation", { studentId: STUDENT, scoreGiven: 8, scoreMaximum: 10 }],
    [
      "a score above the maximum",
      { studentId: STUDENT, scoreGiven: 11, scoreMaximum: 10, confirmed: true },
    ],
    [
      "a fractional score",
      { studentId: STUDENT, scoreGiven: 8.5, scoreMaximum: 10, confirmed: true },
    ],
    [
      "a comment with a control character",
      { studentId: STUDENT, scoreGiven: 8, scoreMaximum: 10, comment: "a\u0007", confirmed: true },
    ],
  ])("refuses %s", async (_what, body) => {
    const answer = await fetch(`${base}/assignments/${ASSIGNMENT}/scores`, {
      method: "POST",
      headers: json,
      body: JSON.stringify(body),
    });
    expect(answer.status).toBe(422);
    expect(platformCalls).toEqual([]);
  });

  it("reads the members with names but no e-mail, matched to the course's students", async () => {
    const answer = await fetch(`${base}/assignments/${ASSIGNMENT}/members`, { headers: session });
    expect(answer.status).toBe(200);
    const body = await answer.json();
    expect(body).toEqual({
      members: [
        { name: "Studentica Beta", ltiRole: "student", status: "Active", studentId: STUDENT },
        { name: null, ltiRole: "student", status: "Active", studentId: null },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("example.invalid");
  });

  it("refuses another assignment as not found", async () => {
    const other = "4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1bff";
    expect((await fetch(`${base}/assignments/${other}/members`, { headers: session })).status).toBe(
      404,
    );
  });
});

describe("without configuration", () => {
  beforeEach(async () => {
    await server.close();
    await start(null);
  });

  it("answers 503 on every route and publishes no key", async () => {
    expect((await fetch(`${base}/jwks`)).status).toBe(503);
    const login = await fetch(`${base}/initiation?${new URLSearchParams(INITIATION)}`, {
      redirect: "manual",
    });
    expect(login.status).toBe(503);
    expect(login.headers.get("content-type")).toContain("text/html");
  });
});

it("publishes only the public part of the tool's key", async () => {
  const answer = await fetch(`${base}/jwks`);
  expect(answer.status).toBe(200);
  const body = (await answer.json()) as { keys: Record<string, unknown>[] };
  expect(body.keys).toHaveLength(1);
  expect(Object.keys(body.keys[0]!).sort()).toEqual(["alg", "e", "kid", "kty", "n", "use"]);
});
