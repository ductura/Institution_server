// Ported from Ductus tests/unit/auth/aai-flow.test.ts at 078c780 (S-1E-a, DAN-808).
import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAuthConfig, type AuthConfig } from "../external/srce-auth/index.ts";
import { finishLogin, LOGIN_COOKIE_NAME, startLogin, type AuthDeps } from "./auth-flow.ts";
import { createOidcClient, SCOPES } from "../external/srce-auth/index.ts";
import { hashSessionToken, SESSION_COOKIE_NAME } from "../session/index.ts";

import {
  CLIENT_ID,
  CLIENT_SECRET,
  createTestIdp,
  ISSUER,
} from "../../test-support/test-idp/index.ts";

// DAN-196, plan #1104: the login against a provider in the shape of
// AAI@EduHr, through the real openid-client and the routes. The provider
// releases each hrEdu attribute as an array and only for its own scope, so a
// request for `openid profile` gets no identity. Never Srce; every account
// and value is invented.
const APP = "https://ductus.test";
const CALLBACK = `${APP}/api/v1/auth/callback`;
const env = (provider: AuthConfig["provider"]) =>
  loadAuthConfig({
    NODE_ENV: "test",
    DUCTUS_AUTH_PROVIDER: provider,
    OIDC_ISSUER: ISSUER,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: CLIENT_SECRET,
    OIDC_REDIRECT_URI: CALLBACK,
  });
const AAI_CONFIG = env("aai-eduhr");
const ACCOUNT = {
  sub: "sub-aai-7",
  uniqueId: "maja.primjer@aai.ductus.test",
  homeOrg: "aai.ductus.test",
  givenName: "Maja",
  familyName: "Primjerić",
};
const AAI_SCOPES = [
  "openid",
  "profile",
  "hrEduPersonUniqueID",
  "hrEduPersonAffiliation",
  "hrEduPersonHomeOrg",
  "hrEduPersonStudentCategory",
  "hrEduPersonStudyYear",
  "hrEduPersonStudyDuration",
];
const without = (scope: string) => AAI_SCOPES.filter((s) => s !== scope).join(" ");
const EXPIRES = new Date("2030-01-01T12:00:00Z");

let idp: ReturnType<typeof createTestIdp>;
let deps: AuthDeps & {
  openSession: ReturnType<typeof vi.fn>;
  closeSession: ReturnType<typeof vi.fn>;
};
let errors: ReturnType<typeof vi.spyOn>;

function use(config: AuthConfig) {
  deps = {
    config,
    oidc: createOidcClient(config, idp.fetch),
    openSession: vi.fn(async () => ({ ok: true as const, expires: EXPIRES })),
    closeSession: vi.fn(async () => true),
    closeAllSessions: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  idp = createTestIdp(ACCOUNT, ISSUER, "aai");
  use(AAI_CONFIG);
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const cookieOf = (response: Response, name: string) =>
  response.headers.getSetCookie().find((header) => header.startsWith(`${name}=`));

async function begin() {
  const response = await startLogin(new Request(`${APP}/api/v1/auth/login`), deps);
  expect(response.status).toBe(303);
  const attempt = cookieOf(response, LOGIN_COOKIE_NAME)!;
  return {
    authorize: new URL(response.headers.get("location")!),
    cookie: attempt.slice(0, attempt.indexOf(";")),
  };
}

async function complete(attempt: Awaited<ReturnType<typeof begin>>) {
  return finishLogin(
    new Request(idp.approve(attempt.authorize, CALLBACK), { headers: { cookie: attempt.cookie } }),
    deps,
  );
}

async function expectRefused(response: Response, status: 400 | 403 | 503 = 403) {
  // STU-R01: a 303 to the sign-in page with the contract's code; a refusal
  // (403) is `login_failed` as well (F4S-19).
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toContain(
    `/aplikacija/prijava?greska=${status === 503 ? "provider_unavailable" : "login_failed"}`,
  );
  expect(deps.openSession).not.toHaveBeenCalled();
  expect(cookieOf(response, SESSION_COOKIE_NAME)).toBeUndefined();
  expect(cookieOf(response, LOGIN_COOKIE_NAME)).toMatch(/Max-Age=0/);
}

describe("login against an AAI@EduHr-shaped provider", () => {
  it("A1 A3 asks for profile and the hrEdu scopes of PRODUCT §4, with S256 PKCE, state and nonce", async () => {
    const attempt = await begin();
    const p = attempt.authorize.searchParams;
    expect(p.get("scope")?.split(" ")).toStrictEqual(AAI_SCOPES);
    expect(p.get("scope")).not.toMatch(/email|oib/i);
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get("nonce")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await complete(attempt)).status).toBe(303);
    // The provider answered the token request, so client_secret_basic was right.
    const verifier = idp.tokenRequests.at(-1)?.get("code_verifier") ?? "";
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(p.get("code_challenge"));
  });

  it("A2 keeps openid profile for the local fake provider", () => {
    expect(SCOPES["fake-oidc"]).toBe("openid profile");
    expect(SCOPES["aai-eduhr"].split(" ")).toStrictEqual(AAI_SCOPES);
  });

  // DAN-304 (#1181, item 21): of the affiliation only the fact of the right
  // reaches openSession, never a value.
  it("A6 A11 opens the session for the array attributes, and only the teacher right leaves the affiliation", async () => {
    idp.state.account = { ...ACCOUNT, affiliation: ["djelatnik", "student"] };
    const response = await complete(await begin());
    expect(response.status).toBe(303);
    expect(deps.openSession).toHaveBeenCalledTimes(1);
    const token = cookieOf(response, SESSION_COOKIE_NAME)!.split(";")[0]!.split("=")[1]!;
    expect(deps.openSession.mock.calls[0]![0]).toStrictEqual({
      issuer: ISSUER,
      subject: ACCOUNT.sub,
      uniqueId: ACCOUNT.uniqueId,
      homeOrg: ACCOUNT.homeOrg,
      givenName: ACCOUNT.givenName,
      familyName: ACCOUNT.familyName,
      teacherEligible: true,
      // SRV-1403: the attribute the fact rests on, never its value.
      staffAffiliation: { source: "hrEduPersonAffiliation" },
      // F4S-V4-STUDENT: the student fact, never the value.
      studentEligible: true,
      tokenHash: hashSessionToken(token),
      // KONZ-UREDJAJ-TRAJNI-SRV: no device cookie was presented, so only a fresh one.
      presentedDeviceHash: null,
      newDeviceHash: expect.any(Buffer),
      // IDE-F1-SRV-AAI-SCOPE: no eduPersonScopedAffiliation was released.
      homeScope: null,
    });
    expect(JSON.stringify(deps.openSession.mock.calls)).not.toMatch(/"(?:djelatnik|student)"/);
    expect(deps.closeSession).not.toHaveBeenCalled();
  });

  // IDE-F1-SRV-AAI-SCOPE: the scope of eduPersonScopedAffiliation reaches
  // openSession as the home scope, from the verified claims alone.
  it("hands the scope of the scoped affiliation to openSession as the home scope", async () => {
    idp.state.next = {
      userinfo: (body) => ({
        ...body,
        eduPersonScopedAffiliation: ["student@aai.ductus.test", "member@aai.ductus.test"],
      }),
    };
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).toMatchObject({ homeScope: "aai.ductus.test" });
    // Only the scope leaves; the affiliation values never do.
    expect(JSON.stringify(deps.openSession.mock.calls)).not.toMatch(/student@|member@/);
  });

  it("logs in with a null home scope for an ambiguous or unknown scope", async () => {
    for (const scoped of [
      ["student@aai.ductus.test", "employee@druga.ductus.test"],
      ["student@not_a_scope"],
      [],
    ]) {
      deps.openSession.mockClear();
      idp.state.next = { userinfo: (body) => ({ ...body, eduPersonScopedAffiliation: scoped }) };
      expect((await complete(await begin())).status).toBe(303);
      expect(deps.openSession.mock.calls[0]![0]).toMatchObject({ homeScope: null });
    }
  });

  it("never takes the home scope from the request", async () => {
    const attempt = await begin();
    const callback = new URL(idp.approve(attempt.authorize, CALLBACK));
    callback.searchParams.set("homeScope", "napadac.invalid");
    callback.searchParams.set("eduPersonScopedAffiliation", "student@napadac.invalid");
    const response = await finishLogin(
      new Request(callback, {
        headers: {
          cookie: `${attempt.cookie}; homeScope=napadac.invalid`,
          "x-home-scope": "napadac.invalid",
        },
      }),
      deps,
    );
    expect(response.status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).toMatchObject({ homeScope: null });
    expect(JSON.stringify(deps.openSession.mock.calls)).not.toMatch(/napadac/);
  });

  // DAN-474 (#1620 E1, E5): the session id of the ID token reaches
  // openSession as sent; one in userinfo, or a bad one, never does.
  it("DAN-474 hands the sid of the ID token to openSession and logs in without a bad one", async () => {
    idp.state.next = { claims: (claims) => ({ ...claims, sid: "sid-aai-7" }) };
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).toMatchObject({ sid: "sid-aai-7" });

    for (const sid of ["", "s".repeat(256), "sid\u0001", ["sid-aai-7"]]) {
      deps.openSession.mockClear();
      idp.state.next = { claims: (claims) => ({ ...claims, sid }) };
      expect((await complete(await begin())).status).toBe(303);
      expect(deps.openSession.mock.calls[0]![0]).not.toHaveProperty("sid");
    }
  });

  it("A17 takes the names from profile, and a request without profile loses them", async () => {
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).toMatchObject({
      givenName: "Maja",
      familyName: "Primjerić",
    });

    deps.openSession.mockClear();
    const attempt = await begin();
    attempt.authorize.searchParams.set("scope", without("profile"));
    expect((await complete(attempt)).status).toBe(303);
    const input = deps.openSession.mock.calls[0]![0];
    expect(input).toMatchObject({ uniqueId: ACCOUNT.uniqueId, homeOrg: ACCOUNT.homeOrg });
    expect(input).not.toHaveProperty("givenName");
    expect(input).not.toHaveProperty("familyName");
  });

  it("A4 gets no identity for the old openid profile request: the provider does not hide it", async () => {
    use(env("fake-oidc"));
    const attempt = await begin();
    expect(attempt.authorize.searchParams.get("scope")).toBe("openid profile");
    await expectRefused(await complete(attempt));
  });

  it.each(["hrEduPersonUniqueID", "hrEduPersonHomeOrg"])(
    "A5 refuses when the scope %s is not granted",
    async (scope) => {
      const attempt = await begin();
      attempt.authorize.searchParams.set("scope", without(scope));
      await expectRefused(await complete(attempt));
    },
  );

  // SRV-MENTOR-PRAVO (#1569 r4899866877): AAI@EduHr releases a study
  // attribute only for its own scope, so the real request must ask for each.
  it("SRV-MENTOR-PRAVO asks for the study scopes and hands the released study status to openSession", async () => {
    idp.state.account = {
      ...ACCOUNT,
      affiliation: ["student"],
      study: {
        hrEduPersonStudentCategory: "redoviti student:diplomski sveučilišni studij",
        hrEduPersonStudyYear: "2",
        hrEduPersonStudyDuration: "2",
      },
    };
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).toMatchObject({
      studentEligible: true,
      studyStatus: { level: "graduate", yearOfStudy: 2, programYears: 2 },
    });
    expect(JSON.stringify(deps.openSession.mock.calls)).not.toMatch(/diplomski/);

    for (const scope of [
      "hrEduPersonStudentCategory",
      "hrEduPersonStudyYear",
      "hrEduPersonStudyDuration",
    ]) {
      deps.openSession.mockClear();
      const attempt = await begin();
      attempt.authorize.searchParams.set("scope", without(scope));
      // Without any one study scope there is no study status, never a refusal.
      expect((await complete(attempt)).status).toBe(303);
      expect(deps.openSession.mock.calls[0]![0]).not.toHaveProperty("studyStatus");
    }
  });

  it("A12 signs in the same way when the affiliation scope is not granted, without the teacher right", async () => {
    idp.state.account = { ...ACCOUNT, affiliation: ["djelatnik"] };
    const attempt = await begin();
    attempt.authorize.searchParams.set("scope", without("hrEduPersonAffiliation"));
    expect((await complete(attempt)).status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).toMatchObject({
      uniqueId: ACCOUNT.uniqueId,
      homeOrg: ACCOUNT.homeOrg,
      teacherEligible: false,
    });
  });

  it("DAN-304 gives the teacher right for djelatnik and none for student (#1181, items 1 and 4)", async () => {
    idp.state.account = { ...ACCOUNT, affiliation: ["djelatnik"] };
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).toMatchObject({ teacherEligible: true });
    idp.state.account = { ...ACCOUNT, affiliation: ["student"] };
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[1]![0]).toMatchObject({ teacherEligible: false });
  });

  it("F4S-V4-STUDENT gives the student fact for student and none for djelatnik only", async () => {
    idp.state.account = { ...ACCOUNT, affiliation: ["student"] };
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).toMatchObject({ studentEligible: true });
    idp.state.account = { ...ACCOUNT, affiliation: ["djelatnik"] };
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[1]![0]).toMatchObject({
      teacherEligible: true,
      studentEligible: false,
    });
  });

  it.each([
    ["empty", []],
    ["two values", ["maja.primjer@aai.ductus.test", "ivan.primjer@aai.ductus.test"]],
    ["a nested array", [["maja.primjer@aai.ductus.test"]]],
    ["a null member", [null]],
    ["a NUL byte", ["maja\u0000@aai.ductus.test"]],
  ])("A7 refuses a hrEduPersonUniqueID array with %s before any session", async (_label, value) => {
    idp.state.next = { userinfo: (u) => ({ ...u, hrEduPersonUniqueID: value }) };
    await expectRefused(await complete(await begin()));
  });

  it("FAK-14-SRV hands the released persistent identifier to the database, and refuses like any other mismatch", async () => {
    idp.state.next = { userinfo: (u) => ({ ...u, hrEduPersonPersistentID: ["pid-synthetic"] }) };
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).toMatchObject({ persistentId: "pid-synthetic" });

    deps.openSession.mockClear();
    deps.openSession.mockResolvedValueOnce({ ok: false, reason: "refused" });
    const refused = await complete(await begin());
    expect(refused.headers.get("location")).toContain("greska=login_failed");
    expect(cookieOf(refused, SESSION_COOKIE_NAME)).toBeUndefined();
    expect(JSON.stringify(errors.mock.calls)).not.toContain("pid-synthetic");
  });

  // M5-15 (FAK-14-SRV): an unsolicited identifier must never reach storage,
  // the browser or the login log, and cannot replace hrEduPersonUniqueID.
  describe.each(["ID token", "UserInfo"])("unsolicited OIB in %s", (source) => {
    const marker = "synthetic-discard-only";
    const extra = {
      ["OIB"]: marker,
      oib: marker,
      hrEduPersonOIB: [marker],
      hrEduPersonPersonalUniqueID: [marker],
    };

    async function login(withIdentity: boolean) {
      const logs = vi.spyOn(console, "log").mockImplementation(() => {});
      const attach = vi.fn((claims: Record<string, unknown>) => ({ ...claims, ...extra }));
      idp.state.next = {
        claims: source === "ID token" ? attach : (claims) => claims,
        userinfo: (claims) => {
          const info = source === "UserInfo" ? attach(claims) : claims;
          return withIdentity ? info : { ...info, hrEduPersonUniqueID: null };
        },
      };
      const response = await complete(await begin());
      expect(attach).toHaveBeenCalledTimes(1);
      const output = JSON.stringify([
        deps.openSession.mock.calls,
        Object.fromEntries(response.headers),
        response.headers.getSetCookie(),
        await response.text(),
        errors.mock.calls,
        logs.mock.calls,
      ]);
      expect(output).not.toContain(marker);
      return response;
    }

    it("discards the identifier on successful login", async () => {
      const response = await login(true);
      expect(cookieOf(response, SESSION_COOKIE_NAME)).toBeDefined();
      expect(deps.openSession).toHaveBeenCalledTimes(1);
      const input = deps.openSession.mock.calls[0]![0] as Record<string, unknown>;
      for (const key of Object.keys(extra)) expect(input).not.toHaveProperty(key);
      expect(input).toMatchObject({
        issuer: ISSUER,
        subject: ACCOUNT.sub,
        uniqueId: ACCOUNT.uniqueId,
        homeOrg: ACCOUNT.homeOrg,
      });
    });

    it("refuses a missing unique ID even with the unsolicited identifier", async () => {
      await expectRefused(await login(false));
      expect(errors).toHaveBeenCalledWith("login failed", "claims", "missing_claim");
    });
  });

  it("A9 does not fall back to the ID token when the userinfo array is ambiguous", async () => {
    idp.state.next = {
      claims: (c) => ({
        ...c,
        hrEduPersonUniqueID: [ACCOUNT.uniqueId],
        hrEduPersonHomeOrg: [ACCOUNT.homeOrg],
      }),
      userinfo: (u) => ({ ...u, hrEduPersonHomeOrg: ["aai.ductus.test", "drugi.ductus.test"] }),
    };
    await expectRefused(await complete(await begin()));
  });

  it("A10 refuses userinfo for another subject, or a subject as an array", async () => {
    idp.state.next = { userinfo: (u) => ({ ...u, sub: "sub-aai-8" }) };
    await expectRefused(await complete(await begin()), 400);
    idp.state.next = { userinfo: (u) => ({ ...u, sub: [ACCOUNT.sub] }) };
    await expectRefused(await complete(await begin()), 400);
  });

  it("A13 signs in without a name when the names come as arrays (known limit, #757)", async () => {
    idp.state.next = {
      userinfo: (u) => ({ ...u, given_name: ["Maja"], family_name: ["Primjerić"] }),
    };
    expect((await complete(await begin())).status).toBe(303);
    expect(deps.openSession.mock.calls[0]![0]).not.toHaveProperty("givenName");
  });

  it("A15 logs a stage and a reason, never a value of the arrays", async () => {
    idp.state.next = {
      userinfo: (u) => ({
        ...u,
        hrEduPersonUniqueID: ["maja.primjer@aai.ductus.test", "ivan.primjer@aai.ductus.test"],
      }),
    };
    await expectRefused(await complete(await begin()));
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("invalid_claim");
    for (const value of [
      "maja.primjer",
      "ivan.primjer",
      "aai.ductus.test",
      ACCOUNT.sub,
      CLIENT_SECRET,
    ])
      expect(logged).not.toContain(value);
  });
});
