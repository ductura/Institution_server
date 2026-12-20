import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  assertRegistration,
  buildDeepLinkingResponse,
  createLocalSigner,
  createPlatformKeySource,
  finishLaunch,
  listMembers,
  Lti13Error,
  postScore,
  roleOf,
  signRs256,
  startLaunch,
  toolJwks,
  verifyRs256,
  type LaunchAttempt,
  type LaunchAttemptStore,
  type PlatformRegistration,
  type ServiceEndpoints,
} from "./index.ts";

const NOW = 1_800_000_000;
const TOOL = "https://tool.example.invalid";
const REG: PlatformRegistration = {
  issuer: "https://moodle.example.invalid",
  clientId: "client-1",
  authorizationEndpoint: "https://moodle.example.invalid/mod/lti/auth.php",
  jwksUri: "https://moodle.example.invalid/mod/lti/certs.php",
  tokenEndpoint: "https://moodle.example.invalid/mod/lti/token.php",
  deploymentIds: ["dep-1"],
  aaiIdentityClaim: "ext_user_username",
};
const LTI = "https://purl.imsglobal.org/spec/lti/claim/";
const ROLE_LEARNER = "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner";
const ROLE_TEACHER = "http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor";

function keypair(kid: string): { signer: ReturnType<typeof createLocalSigner>; pub: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { signer: createLocalSigner(kid, privateKey), pub: publicKey };
}
const platform = keypair("p1");
const other = keypair("p1");
const tool = keypair("t1");

function memoryStore(): LaunchAttemptStore & { attempts: Map<string, LaunchAttempt> } {
  const attempts = new Map<string, LaunchAttempt>();
  return {
    attempts,
    put: (a) => (attempts.set(a.state, a), Promise.resolve()),
    take: (s) => {
      const a = attempts.get(s);
      attempts.delete(s);
      return Promise.resolve(a);
    },
  };
}

const keysFor = () => ({ key: () => Promise.resolve(platform.pub) });

async function begin(store: LaunchAttemptStore) {
  const result = await startLaunch({
    params: {
      iss: REG.issuer,
      loginHint: "hint-1",
      targetLinkUri: `${TOOL}/lti/launch`,
      ltiMessageHint: "m1",
      clientId: REG.clientId,
      ltiDeploymentId: "dep-1",
    },
    registrations: [REG],
    store,
    toolOrigin: TOOL,
    redirectUri: `${TOOL}/lti/launch`,
    nowSeconds: NOW,
  });
  const state = result.redirectTo.searchParams.get("state") as string;
  const nonce = result.redirectTo.searchParams.get("nonce") as string;
  return { result, state, nonce };
}

function claims(nonce: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: REG.issuer,
    aud: REG.clientId,
    sub: "user-1",
    iat: NOW,
    exp: NOW + 300,
    nonce,
    [`${LTI}version`]: "1.3.0",
    [`${LTI}deployment_id`]: "dep-1",
    [`${LTI}message_type`]: "LtiResourceLinkRequest",
    [`${LTI}target_link_uri`]: `${TOOL}/lti/launch`,
    [`${LTI}resource_link`]: { id: "rl-1" },
    [`${LTI}roles`]: [ROLE_LEARNER],
    [`${LTI}context`]: { id: "ctx-1", label: "K1", title: "Izmišljeni kolegij" },
    ...extra,
  };
}

async function finish(
  store: LaunchAttemptStore,
  state: string,
  token: string,
  binding: string | null = state,
  nowSeconds = NOW,
) {
  return finishLaunch({
    idToken: token,
    state,
    binding,
    registrations: [REG],
    keysFor,
    store,
    nowSeconds,
  });
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof Lti13Error ? e.code : `other:${String(e)}`;
  }
  return "none";
}

describe("initiation", () => {
  it("redirects to the registered endpoint with state, nonce and form_post", async () => {
    const { result } = await begin(memoryStore());
    const q = result.redirectTo.searchParams;
    expect(result.redirectTo.origin + result.redirectTo.pathname).toBe(REG.authorizationEndpoint);
    expect(q.get("response_mode")).toBe("form_post");
    expect(q.get("scope")).toBe("openid");
    expect(q.get("client_id")).toBe("client-1");
    expect(q.get("login_hint")).toBe("hint-1");
    expect(result.binding).toBe(q.get("state"));
  });

  it("refuses an unknown issuer, deployment, missing hint and foreign target", async () => {
    const base: {
      iss: string | null;
      loginHint: string | null;
      targetLinkUri: string | null;
      ltiMessageHint: string | null;
      clientId: string | null;
      ltiDeploymentId: string | null;
    } = {
      iss: REG.issuer,
      loginHint: "h",
      targetLinkUri: `${TOOL}/x`,
      ltiMessageHint: null,
      clientId: null,
      ltiDeploymentId: null,
    };
    const run = (params: Partial<typeof base>) =>
      code(
        startLaunch({
          params: { ...base, ...params },
          registrations: [REG],
          store: memoryStore(),
          toolOrigin: TOOL,
          redirectUri: `${TOOL}/lti/launch`,
          nowSeconds: NOW,
        }),
      );
    expect(await run({ iss: "https://evil.example.invalid" })).toBe("registration");
    expect(await run({ clientId: "other" })).toBe("registration");
    expect(await run({ ltiDeploymentId: "dep-9" })).toBe("deployment");
    expect(await run({ loginHint: null })).toBe("initiation");
    expect(await run({ targetLinkUri: "https://evil.example.invalid/x" })).toBe("initiation");
    expect(await run({ targetLinkUri: `${TOOL}@evil.example.invalid/x` })).toBe("initiation");
  });
});

describe("launch verification", () => {
  it("accepts a good student launch and never yields a session", async () => {
    const store = memoryStore();
    const { state, nonce } = await begin(store);
    const launch = await finish(store, state, await signRs256(claims(nonce), platform.signer));
    expect(launch).toMatchObject({
      messageType: "LtiResourceLinkRequest",
      platformUserId: "user-1",
      ltiRole: "student",
      resourceLinkId: "rl-1",
      deploymentId: "dep-1",
      context: { id: "ctx-1" },
    });
    expect(Object.keys(launch)).not.toContain("session");
  });

  it("reads the AAI@EduHr identity only from the claim the registration names", async () => {
    const identity = {
      [`${LTI}ext`]: { user_username: "ana@fak-a.example" },
      [`${LTI}lis`]: { person_sourcedid: "iva@fak-a.example" },
    };
    const run = async (registration: PlatformRegistration, extra: Record<string, unknown>) => {
      const store = memoryStore();
      const { state, nonce } = await begin(store);
      const token = await signRs256(claims(nonce, extra), platform.signer);
      return (
        await finishLaunch({
          idToken: token,
          state,
          binding: state,
          registrations: [registration],
          keysFor,
          store,
          nowSeconds: NOW,
        })
      ).platformAaiId;
    };
    expect(await run(REG, identity)).toBe("ana@fak-a.example");
    expect(await run({ ...REG, aaiIdentityClaim: "lis_person_sourcedid" }, identity)).toBe(
      "iva@fak-a.example",
    );
    // None, the wrong shape, or a control character: no identity, so no claim later.
    expect(await run(REG, {})).toBeNull();
    expect(await run(REG, { [`${LTI}ext`]: { user_username: 7 } })).toBeNull();
    expect(await run(REG, { [`${LTI}ext`]: "ana@fak-a.example" })).toBeNull();
    expect(
      await run(REG, { [`${LTI}ext`]: { user_username: "ana\u0000@fak-a.example" } }),
    ).toBeNull();
  });

  it("refuses a registration without a known identity claim", () => {
    expect(() =>
      assertRegistration({
        ...REG,
        aaiIdentityClaim: "email" as PlatformRegistration["aaiIdentityClaim"],
      }),
    ).toThrow(Lti13Error);
    expect(assertRegistration(REG)).toBe(REG);
  });

  it("uses the state once (replay)", async () => {
    const store = memoryStore();
    const { state, nonce } = await begin(store);
    const token = await signRs256(claims(nonce), platform.signer);
    await finish(store, state, token);
    expect(await code(finish(store, state, token))).toBe("state");
  });

  it("refuses a missing or different browser binding and an expired attempt", async () => {
    for (const binding of [null, "other"]) {
      const store = memoryStore();
      const { state, nonce } = await begin(store);
      expect(
        await code(finish(store, state, await signRs256(claims(nonce), platform.signer), binding)),
      ).toBe("state");
    }
    const store = memoryStore();
    const { state, nonce } = await begin(store);
    const token = await signRs256(claims(nonce), platform.signer);
    expect(await code(finish(store, state, token, state, NOW + 301))).toBe("state");
  });

  it.each([
    ["wrong nonce", (n: string) => claims(`${n}x`), "token_nonce"],
    [
      "wrong issuer",
      (n: string) => claims(n, { iss: "https://evil.example.invalid" }),
      "token_issuer",
    ],
    ["wrong audience", (n: string) => claims(n, { aud: "client-2" }), "token_audience"],
    [
      "two audiences without azp",
      (n: string) => claims(n, { aud: ["client-1", "x"] }),
      "token_audience",
    ],
    ["expired", (n: string) => claims(n, { exp: NOW - 120 }), "token_time"],
    ["issued in the future", (n: string) => claims(n, { iat: NOW + 120 }), "token_time"],
    [
      "issued too long ago",
      (n: string) => claims(n, { iat: NOW - 700, exp: NOW + 100 }),
      "token_time",
    ],
    ["wrong version", (n: string) => claims(n, { [`${LTI}version`]: "1.1" }), "version"],
    [
      "unknown deployment",
      (n: string) => claims(n, { [`${LTI}deployment_id`]: "dep-9" }),
      "deployment",
    ],
    [
      "unknown message type",
      (n: string) => claims(n, { [`${LTI}message_type`]: "Other" }),
      "message_type",
    ],
    ["no subject", (n: string) => claims(n, { sub: "" }), "claims"],
    [
      "target not the one asked for",
      (n: string) => claims(n, { [`${LTI}target_link_uri`]: `${TOOL}/other` }),
      "claims",
    ],
    ["no resource link", (n: string) => claims(n, { [`${LTI}resource_link`]: {} }), "claims"],
  ])("refuses %s", async (_name, make, expected) => {
    const store = memoryStore();
    const { state, nonce } = await begin(store);
    expect(await code(finish(store, state, await signRs256(make(nonce), platform.signer)))).toBe(
      expected,
    );
  });

  it("refuses a token signed by another key, alg none, HS256 and a tampered payload", async () => {
    const store = memoryStore();
    const { state, nonce } = await begin(store);
    expect(await code(finish(store, state, await signRs256(claims(nonce), other.signer)))).toBe(
      "token_signature",
    );

    const good = await signRs256(claims(nonce), platform.signer);
    const [h, p, s] = good.split(".") as [string, string, string];
    const swapAlg = (alg: string) =>
      `${Buffer.from(JSON.stringify({ alg, typ: "JWT", kid: "p1" })).toString("base64url")}.${p}.${s}`;
    const attempt = async (token: string) => {
      const st = memoryStore();
      const b = await begin(st);
      return code(finish(st, b.state, token));
    };
    expect(await attempt(swapAlg("none"))).toBe("token_algorithm");
    expect(await attempt(swapAlg("HS256"))).toBe("token_algorithm");
    expect(
      await attempt(
        `${h}.${Buffer.from(JSON.stringify({ ...claims(nonce), sub: "x" })).toString("base64url")}.${s}`,
      ),
    ).not.toBe("none");
    expect(await attempt("a.b")).toBe("token_malformed");
    expect(await attempt(`${h}.${p}.`)).toBe("token_malformed");
  });

  it("refuses jku, jwk and crit headers", async () => {
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", jku: "https://evil.example.invalid/k" }),
    ).toString("base64url");
    const token = `${header}.${Buffer.from("{}").toString("base64url")}.${Buffer.from("x").toString("base64url")}`;
    expect(await code(verifyRs256(token, keysFor()))).toBe("token_algorithm");
  });

  it("maps roles conservatively", () => {
    expect(roleOf([ROLE_TEACHER])).toBe("teacher");
    expect(roleOf([ROLE_LEARNER])).toBe("student");
    expect(roleOf([ROLE_LEARNER, ROLE_TEACHER])).toBe("other");
    expect(
      roleOf(["http://purl.imsglobal.org/vocab/lis/v2/institution/person#Administrator"]),
    ).toBe("other");
    expect(roleOf("Learner")).toBe("other");
  });

  it("reads Deep Linking, AGS and NRPS claims, https only", async () => {
    const store = memoryStore();
    const { state, nonce } = await begin(store);
    const token = await signRs256(
      claims(nonce, {
        [`${LTI}message_type`]: "LtiDeepLinkingRequest",
        [`${LTI}resource_link`]: undefined,
        [`${LTI}roles`]: [ROLE_TEACHER],
        "https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings": {
          deep_link_return_url: "https://moodle.example.invalid/dl",
          accept_types: ["ltiResourceLink"],
          data: "d1",
        },
        "https://purl.imsglobal.org/spec/lti-ags/claim/endpoint": {
          scope: ["https://purl.imsglobal.org/spec/lti-ags/scope/score"],
          lineitem: "http://moodle.example.invalid/li/1",
        },
        "https://purl.imsglobal.org/spec/lti-nrps/claim/namesroleservice": {
          context_memberships_url: "https://moodle.example.invalid/members",
        },
      }),
      platform.signer,
    );
    const launch = await finish(store, state, token);
    expect(launch.ltiRole).toBe("teacher");
    expect(launch.deepLinking).toEqual({
      returnUrl: "https://moodle.example.invalid/dl",
      data: "d1",
      acceptTypes: ["ltiResourceLink"],
    });
    expect(launch.services.ags?.lineitem).toBeUndefined();
    expect(launch.services.nrps?.membershipsUrl).toBe("https://moodle.example.invalid/members");
  });
});

describe("deep linking response", () => {
  async function dlLaunch() {
    const store = memoryStore();
    const { state, nonce } = await begin(store);
    return finish(
      store,
      state,
      await signRs256(
        claims(nonce, {
          [`${LTI}message_type`]: "LtiDeepLinkingRequest",
          "https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings": {
            deep_link_return_url: "https://moodle.example.invalid/dl",
            accept_types: ["ltiResourceLink"],
            data: "d1",
          },
        }),
        platform.signer,
      ),
    );
  }

  it("signs a response the platform can verify with the tool key set", async () => {
    const launch = await dlLaunch();
    const out = await buildDeepLinkingResponse({
      launch,
      items: [{ title: "Zadatak 1", url: `${TOOL}/lti/launch?a=1` }],
      signer: tool.signer,
      toolOrigin: TOOL,
      nowSeconds: NOW,
    });
    expect(out.returnUrl).toBe("https://moodle.example.invalid/dl");
    const keys = toolJwks([tool.signer]);
    expect(JSON.stringify(keys)).not.toContain('"d"');
    const { payload } = await verifyRs256(
      out.jwt,
      createPlatformKeySource({
        jwksUri: REG.jwksUri,
        fetchImpl: () => Promise.resolve(Response.json(keys)),
      }),
    );
    expect(payload.iss).toBe("client-1");
    expect(payload.aud).toBe(REG.issuer);
    expect(payload["https://purl.imsglobal.org/spec/lti-dl/claim/data"]).toBe("d1");
  });

  it("refuses items off the tool origin and non-deep-linking launches", async () => {
    const launch = await dlLaunch();
    expect(
      await code(
        buildDeepLinkingResponse({
          launch,
          items: [{ title: "x", url: "https://evil.example.invalid/" }],
          signer: tool.signer,
          toolOrigin: TOOL,
          nowSeconds: NOW,
        }),
      ),
    ).toBe("endpoint");
    const store = memoryStore();
    const { state, nonce } = await begin(store);
    const plain = await finish(store, state, await signRs256(claims(nonce), platform.signer));
    expect(
      await code(
        buildDeepLinkingResponse({
          launch: plain,
          items: [],
          signer: tool.signer,
          toolOrigin: TOOL,
          nowSeconds: NOW,
        }),
      ),
    ).toBe("message_type");
  });
});

describe("platform key source", () => {
  const jwks = { keys: [{ ...platform.signer.publicJwk, kid: "p1", alg: "RS256", use: "sig" }] };

  it("caches, refetches an unknown kid at most once a minute, and refuses http errors", async () => {
    let calls = 0;
    let t = 0;
    const source = createPlatformKeySource({
      jwksUri: REG.jwksUri,
      nowMs: () => t,
      fetchImpl: () => ((calls += 1), Promise.resolve(Response.json(jwks))),
    });
    expect(await source.key("p1")).toBeDefined();
    expect(await source.key("p1")).toBeDefined();
    expect(calls).toBe(1);
    expect(await source.key("unknown")).toBeUndefined();
    expect(calls).toBe(1); // within the minimum refresh interval
    t = 61_000;
    expect(await source.key("unknown")).toBeUndefined();
    expect(calls).toBe(2);

    const down = createPlatformKeySource({
      jwksUri: REG.jwksUri,
      fetchImpl: () => Promise.resolve(new Response("no", { status: 500 })),
    });
    expect(await code(down.key("p1"))).toBe("platform_unavailable");
  });

  it("refuses an oversized key set", async () => {
    const big = createPlatformKeySource({
      jwksUri: REG.jwksUri,
      fetchImpl: () =>
        Promise.resolve(new Response(JSON.stringify({ keys: [], pad: "x".repeat(300_000) }))),
    });
    expect(await code(big.key(undefined))).toBe("platform_unavailable");
  });
});

describe("services", () => {
  const endpoints: ServiceEndpoints = {
    ags: {
      scope: ["https://purl.imsglobal.org/spec/lti-ags/scope/score"],
      lineitem: "https://moodle.example.invalid/li/1?type=1",
    },
    nrps: { membershipsUrl: "https://moodle.example.invalid/members" },
  };
  type Seen = { url: string; init: RequestInit };

  function fakePlatform(seen: Seen[], handler: (url: string) => Response): typeof fetch {
    return ((url: string, init: RequestInit) => {
      seen.push({ url, init });
      if (url === REG.tokenEndpoint)
        return Promise.resolve(Response.json({ access_token: "tok", token_type: "Bearer" }));
      return Promise.resolve(handler(url));
    }) as typeof fetch;
  }
  const score = {
    platformUserId: "user-1",
    scoreGiven: 8,
    scoreMaximum: 10,
    activityProgress: "Completed",
    gradingProgress: "FullyGraded",
    timestamp: "2026-12-19T10:00:00Z",
  } as const;

  it("posts a score to <lineitem>/scores with a bearer token and a signed assertion", async () => {
    const seen: Seen[] = [];
    const deps = {
      registration: REG,
      signer: tool.signer,
      nowSeconds: () => NOW,
      fetchImpl: fakePlatform(seen, () => new Response(null, { status: 204 })),
    };
    await postScore(deps, endpoints, score);
    const tokenCall = seen[0] as Seen;
    const assertion = new URLSearchParams(tokenCall.init.body as string).get(
      "client_assertion",
    ) as string;
    const verified = await verifyRs256(assertion, { key: () => Promise.resolve(tool.pub) });
    expect(verified.payload).toMatchObject({
      iss: "client-1",
      sub: "client-1",
      aud: REG.tokenEndpoint,
    });
    const post = seen[1] as Seen;
    expect(post.url).toBe("https://moodle.example.invalid/li/1/scores?type=1");
    expect((post.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(JSON.parse(post.init.body as string)).toMatchObject({ userId: "user-1", scoreGiven: 8 });
  });

  it("refuses scores out of range, missing scope and a line item on another host", async () => {
    const deps = {
      registration: REG,
      signer: tool.signer,
      nowSeconds: () => NOW,
      fetchImpl: fakePlatform([], () => new Response(null, { status: 204 })),
    };
    expect(await code(postScore(deps, endpoints, { ...score, scoreGiven: 11 }))).toBe("claims");
    expect(await code(postScore(deps, endpoints, { ...score, scoreGiven: Number.NaN }))).toBe(
      "claims",
    );
    expect(
      await code(
        postScore(
          deps,
          { ...endpoints, ags: { scope: [], lineitem: "https://moodle.example.invalid/li/1" } },
          score,
        ),
      ),
    ).toBe("scope");
    expect(
      await code(
        postScore(
          deps,
          {
            ...endpoints,
            ags: {
              scope: endpoints.ags?.scope ?? [],
              lineitem: "https://evil.example.invalid/li/1",
            },
          },
          score,
        ),
      ),
    ).toBe("endpoint");
  });

  it("maps platform failures to unavailable and refused", async () => {
    const run = (status: number) =>
      code(
        postScore(
          {
            registration: REG,
            signer: tool.signer,
            nowSeconds: () => NOW,
            fetchImpl: fakePlatform([], () => new Response("x", { status })),
          },
          endpoints,
          score,
        ),
      );
    expect(await run(503)).toBe("platform_unavailable");
    expect(await run(403)).toBe("platform_refused");
  });

  it("lists members across pages on the same host and refuses a next link elsewhere", async () => {
    const seen: Seen[] = [];
    const page = (id: string) => ({
      members: [{ user_id: id, roles: [ROLE_LEARNER], status: "Active" }],
    });
    const ok = fakePlatform(seen, (url) =>
      url.endsWith("/members")
        ? new Response(JSON.stringify(page("a")), {
            headers: { link: '<https://moodle.example.invalid/members?p=2>; rel="next"' },
          })
        : new Response(JSON.stringify(page("b"))),
    );
    const members = await listMembers(
      { registration: REG, signer: tool.signer, nowSeconds: () => NOW, fetchImpl: ok },
      endpoints,
    );
    expect(members.map((m) => m.platformUserId)).toEqual(["a", "b"]);
    const evil = fakePlatform(
      [],
      () =>
        new Response(JSON.stringify(page("a")), {
          headers: { link: '<https://evil.example.invalid/x>; rel="next"' },
        }),
    );
    expect(
      await code(
        listMembers(
          { registration: REG, signer: tool.signer, nowSeconds: () => NOW, fetchImpl: evil },
          endpoints,
        ),
      ),
    ).toBe("endpoint");
    expect(
      await code(
        listMembers(
          { registration: REG, signer: tool.signer, nowSeconds: () => NOW },
          { ags: null, nrps: null },
        ),
      ),
    ).toBe("scope");
  });
});
