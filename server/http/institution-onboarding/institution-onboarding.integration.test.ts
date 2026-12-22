import { readFileSync } from "node:fs";

import { createHash } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";

import {
  createDatabases,
  createLayers,
  createOperatorTrail,
  startServer,
  type Running,
} from "../index.ts";
import { createInstitutionOnboardingRoutesFor, onboardingIssuer } from "./index.ts";

// NF-O-USTANOVE-SRV. The five onboarding routes on a real server with the real
// pipeline. Step 8 is the real one: `server` lists every account as an operator
// with a confirmed second factor, `closed` has no operator list. The database
// is a fake that answers by the function a statement calls (the SQL side is the
// pgTAP file of the migration); `coded` makes it refuse. The trail is the real
// one over a fake log. All ids, times, slugs and texts are invented.
const OPS = "/api/v1/ops/institutions";
const ADMINS = (slug: string) => `${OPS}/${slug}/administrators`;
const BRANDING = (slug: string) => `${OPS}/${slug}/branding`;
const MINE = "/api/v1/institution/onboarding";
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "O".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const ADMIN_USER = "acc00000-0000-4000-8000-0000000000a1";
const FAK_A = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const EVENT_A = "1e000000-0000-4000-8000-000000000001";
const EVENT_B = "1e000000-0000-4000-8000-000000000002";
const AT = new Date("2026-12-12T09:00:00.000Z");
const LATER = new Date("2026-12-12T10:00:00.000Z");
const NOW = new Date("2026-12-12T10:00:01.000Z");
const REF = "URBROJ-2026-0123";
const SLUG = "demo-ustanova";
const ISSUER = "https://aai.example.invalid";

type Statement = { token: string | null | undefined; text: string; values: unknown[] | undefined };
const statements: Statement[] = [];
const answer = vi.fn<(text: string, values: unknown[] | undefined) => unknown>();
const withActor: WithActor = (token, run) =>
  run({
    query: async (text: string, values?: unknown[]) => {
      statements.push({ token, text, values });
      const result = answer(text, values);
      if (result instanceof Error) throw result;
      return { rows: result } as never;
    },
  } as ActorTransaction);
const called = (fn: string) => statements.filter((s) => s.text.includes(`${fn}(`));

const log = vi.fn(async (_record: unknown) => ({ ok: true }) as never);
let actor: { userId: string | null; institutionId: string | null } = {
  userId: OPERATOR,
  institutionId: FAK_A,
};
const trail = createOperatorTrail({
  actors: {
    currentActor: async () => actor,
    currentActorWithInstitution: () => Promise.reject(new Error("not read")),
  } as never,
  write: log,
  now: () => NOW,
});
/** The admin.action records of the trail, as the log got them. */
const records = () =>
  log.mock.calls.map(([record]) => {
    const { event, accountKind, fields } = record as {
      event: string;
      accountKind: string;
      fields: Record<string, unknown>;
    };
    return { event, accountKind, fields };
  });
const record = (action: string, outcome: string) => ({
  event: "admin.action",
  accountKind: "operator",
  fields: { action, outcome, institutionId: FAK_A, userId: OPERATOR },
});
const recordActivity = vi.fn(async (_token: string) => undefined);

const coded = (code: string) => Object.assign(new Error(code), { code });
/** What the trail waits for before it reads the log. */
const settled = () => vi.waitFor(() => expect(log).toHaveBeenCalled());
const quiet = () => new Promise((resolve) => setTimeout(resolve, 30));

let server: Running;
let closed: Running;
let noIssuer: Running;
/** The routes as server/server.ts builds them: no recordActivity passed. */
let defaults: Running;

const institutionRow = (over: Record<string, unknown> = {}) => ({
  slug: SLUG,
  displayName: "Izmišljena ustanova",
  aaiHomeOrg: "demo-ustanova.example.invalid",
  studentSeats: 100,
  teacherSeats: 10,
  networkEngineerSeats: 2,
  institutionAdminSeats: 3,
  administrators: 1,
  branded: true,
  createdAt: AT,
  ...over,
});
const eventRow = (over: Record<string, unknown> = {}) => ({
  eventId: EVENT_A,
  action: "created",
  slug: SLUG,
  operatorId: OPERATOR,
  requestRef: REF,
  userId: null,
  at: AT,
  ...over,
});

type Refusals = Partial<
  Record<"create" | "appoint" | "branding" | "institutions" | "events" | "mine", unknown>
>;

/** The operator's database: every call passes; `rows` replaces what a function answers. */
function database(rows: Refusals = {}, outcome: "created" | "existing" = "created") {
  const pick = (key: keyof Refusals, fallback: unknown) => (key in rows ? rows[key] : fallback);
  answer.mockImplementation((text) => {
    if (text.includes("app.operator_create_institution(")) {
      return pick("create", [{ outcome, slug: SLUG, operatorId: OPERATOR, createdAt: AT }]);
    }
    if (text.includes("app.operator_appoint_first_admin(")) {
      return pick("appoint", [
        { userId: ADMIN_USER, appointed: true, operatorId: OPERATOR, appointedAt: LATER },
      ]);
    }
    if (text.includes("app.operator_put_institution_branding(")) {
      return pick("branding", [{ operatorId: OPERATOR, updatedAt: LATER }]);
    }
    if (text.includes("app.operator_institutions("))
      return pick("institutions", [institutionRow()]);
    if (text.includes("app.operator_institution_onboarding(")) {
      return pick("events", [eventRow()]);
    }
    if (text.includes("app.my_institution_onboarding(")) {
      return pick("mine", [
        {
          eventId: EVENT_B,
          action: "admin_appointed",
          requestRef: REF,
          userId: ADMIN_USER,
          at: LATER,
        },
      ]);
    }
    return new Error(`unexpected statement: ${text}`);
  });
}

async function start(
  layers: Parameters<typeof createLayers>[0],
  issuer: string | undefined,
  activity: { recordActivity?: typeof recordActivity } = { recordActivity },
): Promise<Running> {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: createInstitutionOnboardingRoutesFor({ withActor }, { trail, issuer, ...activity }),
  });
}

beforeAll(async () => {
  const listed = {
    expectedOrigin: ORIGIN,
    operators: async () => "listed" as const,
    secondFactor: async () => "confirmed" as const,
  };
  server = await start(listed, ISSUER);
  noIssuer = await start(listed, undefined);
  defaults = await start(listed, ISSUER, {});
  closed = await start({ expectedOrigin: ORIGIN }, ISSUER);
});
afterAll(async () => {
  await server.close();
  await closed.close();
  await noIssuer.close();
  await defaults.close();
});
beforeEach(() => {
  answer.mockReset();
  log.mockClear();
  recordActivity.mockClear();
  statements.length = 0;
  actor = { userId: OPERATOR, institutionId: FAK_A };
});

const url = (running: Running, path: string) => `http://127.0.0.1:${running.port}${path}`;
function get(
  path: string,
  headers: Record<string, string> = { cookie: COOKIE },
  running: Running = server,
) {
  return fetch(url(running, path), { headers });
}
function send(
  method: "POST" | "PUT",
  path: string,
  body: unknown,
  running: Running = server,
  headers: Record<string, string> = {},
) {
  return fetch(url(running, path), {
    method,
    headers: {
      cookie: COOKIE,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const post = (path: string, body: unknown, running: Running = server) =>
  send("POST", path, body, running);
const put = (path: string, body: unknown, running: Running = server) =>
  send("PUT", path, body, running);
const codeOf = async (response: Response) => ((await response.json()) as { code: string }).code;

const INSTITUTION = {
  slug: SLUG,
  displayName: "Izmišljena ustanova",
  aaiHomeOrg: "demo-ustanova.example.invalid",
  studentSeats: 100,
  teacherSeats: 10,
  networkEngineerSeats: 2,
  institutionAdminSeats: 3,
  requestRef: REF,
};
const FIRST_ADMIN = {
  hrEduPersonUniqueId: "demo-admin@demo-ustanova.example.invalid",
  requestRef: REF,
};

// A tiny valid PNG: the one the branding tests already use.
const PNG = Buffer.from(
  (
    JSON.parse(
      readFileSync(
        new URL("../../contracts/vectors/institution.branding-logo.get.json", import.meta.url),
        "utf8",
      ),
    ) as { vectors: { name: string; response: { body: string } }[] }
  ).vectors.find((v) => v.name === "png")!.response.body,
  "base64",
);
const MARK = {
  shortLabel: "DEMO",
  universityNameHr: "Izmišljeno sveučilište",
  universityNameEn: "Invented University",
  sourceUrl: "https://primjer.invalid/znak.png",
  permissionNote: "Izmišljena napomena o dopuštenju.",
  logoMediaType: "image/png",
  logoBase64: PNG.toString("base64"),
  requestRef: REF,
};

type Change = {
  name: string;
  path: string;
  method: "POST" | "PUT";
  body: unknown;
  action: string;
  fn: string;
  key: keyof Refusals;
  /** A DB code for which this route declares no answer is 503. */
  conflict: boolean;
};
const CHANGES: Change[] = [
  {
    name: "create",
    path: OPS,
    method: "POST",
    body: INSTITUTION,
    action: "create_institution",
    fn: "app.operator_create_institution",
    key: "create",
    conflict: true,
  },
  {
    name: "appoint",
    path: ADMINS(SLUG),
    method: "POST",
    body: FIRST_ADMIN,
    action: "appoint_institution_admin",
    fn: "app.operator_appoint_first_admin",
    key: "appoint",
    conflict: true,
  },
  {
    name: "branding",
    path: BRANDING(SLUG),
    method: "PUT",
    body: MARK,
    action: "set_institution_branding",
    fn: "app.operator_put_institution_branding",
    key: "branding",
    conflict: false,
  },
];
const sendChange = (c: Change, running: Running = server) =>
  send(c.method, c.path, c.body, running);

describe("ops.institutions.get", () => {
  it("lists the institutions and the log for the operator and asks one more than a page", async () => {
    database();
    const response = await get(OPS);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      institutions: [
        {
          ...institutionRow(),
          createdAt: "2026-12-12T09:00:00.000Z",
        },
      ],
      events: [{ ...eventRow(), at: "2026-12-12T09:00:00.000Z" }],
      truncated: false,
    });
    expect(called("app.operator_institutions").map((s) => s.values)).toEqual([[1001]]);
    expect(called("app.operator_institution_onboarding").map((s) => s.values)).toEqual([[1001]]);
    expect(statements.every((s) => s.token === TOKEN)).toBe(true);
  });

  // The database counts characters (char_length), so 200 emoji are a name it keeps.
  it("counts the characters of a display name, not its UTF-16 units", async () => {
    const displayName = "\u{1F600}".repeat(200);
    database({ institutions: [institutionRow({ displayName }), institutionRow({ slug: "b2" })] });
    const res = await get(OPS);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { institutions: { displayName: string }[] };
    expect(body.institutions.map((i) => i.displayName)).toEqual([
      displayName,
      "Izmišljena ustanova",
    ]);
    database({ institutions: [institutionRow({ displayName: `${displayName}a` })] });
    expect((await get(OPS)).status).toBe(503);
  });

  // The web client refuses a whole answer that carries a field it does not know.
  it("answers a log entry with exactly the published fields, never the source", async () => {
    database({ institutions: [], events: [eventRow({ source: "aps" })] });
    const res = await get(OPS);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { events: Record<string, unknown>[] };
    expect(body.events.map((e) => Object.keys(e).sort())).toEqual([
      ["action", "at", "eventId", "operatorId", "requestRef", "slug", "userId"],
    ]);
    expect(
      called("app.operator_institution_onboarding")
        .map((s) => s.text)
        .join(),
    ).not.toContain("source");
  });

  it("says truncated when one more than a page came back, and gives a page", async () => {
    const many = Array.from({ length: 1001 }, (_, i) =>
      institutionRow({ slug: `demo-${String(i).padStart(4, "0")}` }),
    );
    database({ institutions: many, events: [] });
    const body = (await (await get(OPS)).json()) as { institutions: unknown[]; truncated: boolean };
    expect(body.institutions).toHaveLength(1000);
    expect(body.truncated).toBe(true);
  });

  it("is 401 without a session (step 8) and writes no trail record", async () => {
    database();
    const response = await get(OPS, {});
    expect(response.status).toBe(401);
    expect(await codeOf(response)).toBe("unauthenticated");
    expect(statements).toEqual([]);
  });

  it("is 403 on a server without the operator list (step 8), touching nothing", async () => {
    database();
    const response = await get(OPS, { cookie: COOKIE }, closed);
    expect(response.status).toBe(403);
    expect(answer).not.toHaveBeenCalled();
  });

  it("is 403 for an account the database does not take as an operator", async () => {
    database({ institutions: coded("ZD403"), events: coded("ZD403") });
    const response = await get(OPS);
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("forbidden");
  });

  it("is 401 when the database does not know the session, 503 on an unknown fault", async () => {
    database({ institutions: coded("ZD401") });
    expect((await get(OPS)).status).toBe(401);
    database({ institutions: coded("XX000") });
    expect((await get(OPS)).status).toBe(503);
    // The route declares no 404 or 409: they are 503.
    database({ institutions: coded("ZD404") });
    expect((await get(OPS)).status).toBe(503);
    database({ institutions: coded("ZD409") });
    expect((await get(OPS)).status).toBe(503);
  });

  it("refuses a query as 422 before the database and a cross-site read as 403", async () => {
    database();
    expect((await get(`${OPS}?slug=${SLUG}`)).status).toBe(422);
    expect(answer).not.toHaveBeenCalled();
    const cross = await get(OPS, { cookie: COOKIE, "sec-fetch-site": "cross-site" });
    expect(cross.status).toBe(403);
    expect(answer).not.toHaveBeenCalled();
  });

  it.each([
    ["a malformed institution", { institutions: [institutionRow({ studentSeats: -1 })] }],
    ["a log entry with a user on a creation", { events: [eventRow({ userId: ADMIN_USER })] }],
    ["a log entry of another action word", { events: [eventRow({ action: "deleted" })] }],
  ])("answers 503 for %s", async (_, rows) => {
    database(rows);
    expect((await get(OPS)).status).toBe(503);
  });
});

describe("ops.institutions.post", () => {
  it("records the session's activity over main by default, as the server mounts it", async () => {
    database();
    const response = await post(OPS, INSTITUTION, defaults);
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(called("identity.touch_current_session")).toHaveLength(1));
  });

  it("creates the institution with the server's issuer, seats in order, and logs it", async () => {
    database();
    const response = await post(OPS, INSTITUTION);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      slug: SLUG,
      created: true,
      createdAt: "2026-12-12T09:00:00.000Z",
    });
    expect(called("app.operator_create_institution").map((s) => s.values)).toEqual([
      [SLUG, "Izmišljena ustanova", "demo-ustanova.example.invalid", ISSUER, 100, 10, 2, 3, REF],
    ]);
    await settled();
    expect(records()).toEqual([record("create_institution", "succeeded")]);
    await vi.waitFor(() => expect(recordActivity).toHaveBeenCalledWith(TOKEN));
  });

  it("counts the characters of a sent display name, not its UTF-16 units", async () => {
    database();
    const displayName = "\u{1F393}".repeat(200);
    expect((await post(OPS, { ...INSTITUTION, displayName })).status).toBe(200);
    expect(called("app.operator_create_institution").map((s) => s.values)).toEqual([
      expect.arrayContaining([displayName]),
    ]);
  });

  it.each([
    ["letters", "a"],
    ["emoji", "\u{1F393}"],
  ])("refuses a display name of 201 %s as 422 before the database", async (_, character) => {
    database();
    const response = await post(OPS, { ...INSTITUTION, displayName: character.repeat(201) });
    expect(response.status).toBe(422);
    expect(await codeOf(response)).toBe("invalid_input");
    expect(called("app.operator_create_institution")).toEqual([]);
  });

  it("the same data again is created false, still through the trail", async () => {
    database({}, "existing");
    const response = await post(OPS, INSTITUTION);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { created: boolean }).created).toBe(false);
  });

  it("is 401 without a session and 403 behind a closed step 8", async () => {
    database();
    const none = await fetch(url(server, OPS), {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify(INSTITUTION),
    });
    expect(none.status).toBe(401);
    expect((await post(OPS, INSTITUTION, closed)).status).toBe(403);
    expect(answer).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("is 401 when the operator trail knows no account, 503 when it has no institution", async () => {
    database();
    actor = { userId: null, institutionId: null };
    expect((await post(OPS, INSTITUTION)).status).toBe(401);
    actor = { userId: OPERATOR, institutionId: null };
    expect((await post(OPS, INSTITUTION)).status).toBe(503);
    // Nothing ran.
    expect(statements).toEqual([]);
  });

  it("is 503 without the server's issuer, before the database and the trail", async () => {
    database();
    const response = await post(OPS, INSTITUTION, noIssuer);
    expect(response.status).toBe(503);
    expect(statements).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it("is 415 for another content type and 400 for a body that is no JSON", async () => {
    database();
    const text = await send("POST", OPS, JSON.stringify(INSTITUTION), server, {
      "content-type": "text/plain",
    });
    expect(text.status).toBe(415);
    expect((await post(OPS, "{not json")).status).toBe(400);
    expect(statements).toEqual([]);
  });

  it("is 413 for a body over 2048 bytes", async () => {
    database();
    const response = await post(OPS, { ...INSTITUTION, displayName: "x".repeat(2100) });
    expect(response.status).toBe(413);
    expect(statements).toEqual([]);
  });

  it.each([
    ["an extra key", { ...INSTITUTION, institutionId: FAK_A }],
    ["a missing key", { ...INSTITUTION, teacherSeats: undefined }],
    ["a request reference with a space at the start", { ...INSTITUTION, requestRef: " URBROJ-1" }],
    ["a request reference with a space at the end", { ...INSTITUTION, requestRef: "URBROJ-1 " }],
    ["an empty request reference", { ...INSTITUTION, requestRef: "" }],
    ["an upper-case home organisation", { ...INSTITUTION, aaiHomeOrg: "Demo.example.invalid" }],
    ["a home organisation without a dot", { ...INSTITUTION, aaiHomeOrg: "demo" }],
    ["negative seats", { ...INSTITUTION, studentSeats: -1 }],
    ["fractional seats", { ...INSTITUTION, studentSeats: 1.5 }],
    ["too many seats", { ...INSTITUTION, studentSeats: 1_000_001 }],
    ["a slug in capitals", { ...INSTITUTION, slug: "Demo" }],
    ["a one-character slug", { ...INSTITUTION, slug: "d" }],
    ["a display name with a space at the end", { ...INSTITUTION, displayName: "Naziv " }],
    ["an array", [INSTITUTION]],
  ])("refuses %s as 422 before the database", async (_, body) => {
    database();
    const response = await post(OPS, body);
    expect(response.status).toBe(422);
    expect(await codeOf(response)).toBe("invalid_input");
    expect(statements).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it("is 403 for the database's ZD403 and logs the failed attempt", async () => {
    database({ create: coded("ZD403") });
    const response = await post(OPS, INSTITUTION);
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("forbidden");
    await settled();
    expect(records()).toEqual([record("create_institution", "failed")]);
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it("is 409 when the slug has other data or the home organisation is another's", async () => {
    database({ create: coded("ZD409") });
    const response = await post(OPS, INSTITUTION);
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe("conflict");
    await settled();
    expect(records()).toEqual([record("create_institution", "failed")]);
  });

  it("is 422 for the database's ZD422 and 503 for a malformed row", async () => {
    database({ create: coded("ZD422") });
    expect((await post(OPS, INSTITUTION)).status).toBe(422);
    database({ create: [{ outcome: "updated", slug: SLUG, operatorId: OPERATOR, createdAt: AT }] });
    const response = await post(OPS, INSTITUTION);
    expect(response.status).toBe(503);
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
    expect(records().at(-1)).toEqual(record("create_institution", "failed"));
  });

  it("answers 404 from the database as 503: the contract declares none here", async () => {
    database({ create: coded("ZD404") });
    expect((await post(OPS, INSTITUTION)).status).toBe(503);
  });
});

describe("ops.institution-administrators.post", () => {
  it("appoints the first administrator and passes slug, identifier and reference", async () => {
    database();
    const response = await post(ADMINS(SLUG), FIRST_ADMIN);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      slug: SLUG,
      userId: ADMIN_USER,
      appointed: true,
      appointedAt: "2026-12-12T10:00:00.000Z",
    });
    expect(called("app.operator_appoint_first_admin").map((s) => s.values)).toEqual([
      [SLUG, FIRST_ADMIN.hrEduPersonUniqueId, REF],
    ]);
    await settled();
    expect(records()).toEqual([record("appoint_institution_admin", "succeeded")]);
  });

  it("a person already in office is appointed false with no time", async () => {
    database({
      appoint: [{ userId: ADMIN_USER, appointed: false, operatorId: OPERATOR, appointedAt: null }],
    });
    const response = await post(ADMINS(SLUG), FIRST_ADMIN);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ appointed: false, appointedAt: null });
  });

  it("is 401 without a session and 403 behind a closed step 8", async () => {
    database();
    const none = await fetch(url(server, ADMINS(SLUG)), {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify(FIRST_ADMIN),
    });
    expect(none.status).toBe(401);
    expect((await post(ADMINS(SLUG), FIRST_ADMIN, closed)).status).toBe(403);
    expect(statements).toEqual([]);
  });

  it("is 403 for the database's ZD403 and logs the failed attempt", async () => {
    database({ appoint: coded("ZD403") });
    expect((await post(ADMINS(SLUG), FIRST_ADMIN)).status).toBe(403);
    await settled();
    expect(records()).toEqual([record("appoint_institution_admin", "failed")]);
  });

  it("is 404 for a slug the database does not know, and for an identifier only in another institution", async () => {
    database({ appoint: coded("ZD404") });
    const unknown = await post(ADMINS("demo-nepoznata"), FIRST_ADMIN);
    expect(unknown.status).toBe(404);
    expect(await codeOf(unknown)).toBe("not_found");
    // The database answers the same ZD404 for an identifier of another institution.
    const elsewhere = await post(ADMINS(SLUG), {
      hrEduPersonUniqueId: "demo-drugi@demo-druga.example.invalid",
      requestRef: REF,
    });
    expect(elsewhere.status).toBe(404);
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
    expect(records().map((r) => r.fields.outcome)).toEqual(["failed", "failed"]);
  });

  it.each(["Demo-Ustanova", "d", "demo_ustanova", "x".repeat(33)])(
    "a malformed slug %s in the path is 404 before the database and the trail",
    async (slug) => {
      database();
      const response = await post(ADMINS(slug), FIRST_ADMIN);
      expect(response.status).toBe(404);
      expect(await codeOf(response)).toBe("not_found");
      expect(statements).toEqual([]);
      await quiet();
      expect(log).not.toHaveBeenCalled();
    },
  );

  it("is 409 while another administrator is in office", async () => {
    database({ appoint: coded("ZD409") });
    const response = await post(ADMINS(SLUG), FIRST_ADMIN);
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe("conflict");
  });

  it("is 415 for another content type and 413 for a body over 1024 bytes", async () => {
    database();
    const text = await send("POST", ADMINS(SLUG), JSON.stringify(FIRST_ADMIN), server, {
      "content-type": "text/plain",
    });
    expect(text.status).toBe(415);
    const big = await post(ADMINS(SLUG), { ...FIRST_ADMIN, hrEduPersonUniqueId: "a".repeat(1100) });
    expect(big.status).toBe(413);
    expect(statements).toEqual([]);
  });

  it.each([
    ["an extra key", { ...FIRST_ADMIN, userId: ADMIN_USER }],
    ["a missing request reference", { hrEduPersonUniqueId: FIRST_ADMIN.hrEduPersonUniqueId }],
    ["a missing identifier", { requestRef: REF }],
    ["an identifier with a space", { ...FIRST_ADMIN, hrEduPersonUniqueId: "demo admin" }],
    ["an empty identifier", { ...FIRST_ADMIN, hrEduPersonUniqueId: "" }],
    ["a request reference with spaces at its ends", { ...FIRST_ADMIN, requestRef: "  URBROJ  " }],
  ])("refuses %s as 422 before the database", async (_, body) => {
    database();
    const response = await post(ADMINS(SLUG), body);
    expect(response.status).toBe(422);
    expect(statements).toEqual([]);
  });

  it.each([
    ["no user", { userId: null }],
    ["an appointment without its time", { appointed: true, appointedAt: null }],
    ["a time for one already in office", { appointed: false }],
  ])("is 503 for a row with %s", async (_, over) => {
    database({
      appoint: [
        { userId: ADMIN_USER, appointed: true, operatorId: OPERATOR, appointedAt: LATER, ...over },
      ],
    });
    expect((await post(ADMINS(SLUG), FIRST_ADMIN)).status).toBe(503);
  });
});

describe("ops.institution-branding.put", () => {
  it("stores the mark, answers it with the sha256 and size of the sent PNG, and logs it", async () => {
    database();
    const response = await put(BRANDING(SLUG), MARK);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as {
      shortLabel: string;
      logo: { sha256: string; bytes: number; mediaType: string };
      updatedAt: string;
    };
    expect(body.shortLabel).toBe("DEMO");
    expect(body.updatedAt).toBe("2026-12-12T10:00:00.000Z");
    expect(body.logo).toMatchObject({
      mediaType: "image/png",
      sha256: createHash("sha256").update(PNG).digest("hex"),
      bytes: PNG.length,
    });
    const [call] = called("app.operator_put_institution_branding");
    expect(call!.values![0]).toBe(SLUG);
    expect(call!.values![1]).toBe(REF);
    expect(call!.values![2]).toBe("DEMO");
    expect(Buffer.from(call!.values![5] as Buffer).equals(PNG)).toBe(true);
    expect(call!.values![6]).toBe("image/png");
    await settled();
    expect(records()).toEqual([record("set_institution_branding", "succeeded")]);
  });

  it("removes the logo when both logo fields are null", async () => {
    database();
    const response = await put(BRANDING(SLUG), { ...MARK, logoMediaType: null, logoBase64: null });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { logo: unknown }).logo).toBeNull();
    expect(called("app.operator_put_institution_branding")[0]!.values!.slice(5, 9)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it("is 401 without a session and 403 behind a closed step 8", async () => {
    database();
    const none = await fetch(url(server, BRANDING(SLUG)), {
      method: "PUT",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify(MARK),
    });
    expect(none.status).toBe(401);
    expect((await put(BRANDING(SLUG), MARK, closed)).status).toBe(403);
    expect(statements).toEqual([]);
  });

  it("is 403 for the database's ZD403 and 404 for the database's ZD404, both logged as failed", async () => {
    database({ branding: coded("ZD403") });
    expect((await put(BRANDING(SLUG), MARK)).status).toBe(403);
    database({ branding: coded("ZD404") });
    const unknown = await put(BRANDING("demo-nepoznata"), MARK);
    expect(unknown.status).toBe(404);
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
    expect(records().map((r) => r.fields.outcome)).toEqual(["failed", "failed"]);
  });

  it("a malformed slug in the path is 404 before the database and the trail", async () => {
    database();
    const response = await put(BRANDING("Demo_Ustanova"), MARK);
    expect(response.status).toBe(404);
    expect(statements).toEqual([]);
    await quiet();
    expect(log).not.toHaveBeenCalled();
  });

  it("is 415 for another content type and 413 for a body over its limit", async () => {
    database();
    const text = await send("PUT", BRANDING(SLUG), JSON.stringify(MARK), server, {
      "content-type": "text/plain",
    });
    expect(text.status).toBe(415);
    const big = await put(BRANDING(SLUG), { ...MARK, permissionNote: "x".repeat(361_000) });
    expect(big.status).toBe(413);
    expect(statements).toEqual([]);
  });

  const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
  it.each([
    [
      "an SVG logo type",
      { ...MARK, logoMediaType: "image/svg+xml", logoBase64: SVG.toString("base64") },
    ],
    ["SVG bytes under the PNG type", { ...MARK, logoBase64: SVG.toString("base64") }],
    ["a JPEG type", { ...MARK, logoMediaType: "image/jpeg" }],
    ["bytes without a type", { ...MARK, logoMediaType: null }],
    ["a type without bytes", { ...MARK, logoBase64: null }],
    ["a missing request reference", { ...MARK, requestRef: undefined }],
    ["a request reference with spaces at its ends", { ...MARK, requestRef: " URBROJ " }],
    ["an extra key", { ...MARK, slug: SLUG }],
    ["a short label over six characters", { ...MARK, shortLabel: "PREDUGO" }],
    ["an http source address", { ...MARK, sourceUrl: "http://primjer.invalid/znak.png" }],
  ])("refuses %s as 422 before the database", async (_, body) => {
    database();
    const response = await put(BRANDING(SLUG), body);
    expect(response.status).toBe(422);
    expect(await codeOf(response)).toBe("invalid_input");
    expect(statements).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it("answers the database's ZD409 as 503 (no conflict is declared) and a malformed row as 503", async () => {
    database({ branding: coded("ZD409") });
    expect((await put(BRANDING(SLUG), MARK)).status).toBe(503);
    database({ branding: [{ operatorId: "nije-uuid", updatedAt: LATER }] });
    expect((await put(BRANDING(SLUG), MARK)).status).toBe(503);
  });
});

describe("every change", () => {
  it.each(CHANGES)("$name: a closed step 8 touches nothing", async (c) => {
    database();
    expect((await sendChange(c, closed)).status).toBe(403);
    expect(statements).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it.each(CHANGES)(
    "$name: leaves one operator trail record per attempt that reached the database",
    async (c) => {
      database();
      expect((await sendChange(c)).status).toBe(200);
      database({ [c.key]: coded("ZD403") });
      expect((await sendChange(c)).status).toBe(403);
      await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
      expect(records()).toEqual([record(c.action, "succeeded"), record(c.action, "failed")]);
    },
  );

  it.each(CHANGES)("$name: an unknown fault is 503 and never an answer from the row", async (c) => {
    database({ [c.key]: new Error("database down") });
    const response = await sendChange(c);
    expect(response.status).toBe(503);
    expect(await codeOf(response)).toBe("unavailable");
  });

  it.each(CHANGES)("$name: a ZD401 from the database is 401 unauthenticated", async (c) => {
    database({ [c.key]: coded("ZD401") });
    const response = await sendChange(c);
    expect(response.status).toBe(401);
    expect(await codeOf(response)).toBe("unauthenticated");
  });
});

describe("institution.onboarding.get", () => {
  it("gives an administrator the log of the own institution, newest first", async () => {
    database();
    const response = await get(MINE);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      events: [
        {
          eventId: EVENT_B,
          action: "admin_appointed",
          requestRef: REF,
          userId: ADMIN_USER,
          at: "2026-12-12T10:00:00.000Z",
        },
      ],
      truncated: false,
    });
    expect(called("app.my_institution_onboarding").map((s) => s.values)).toEqual([[1001]]);
    // It is no operator route: it also answers on a server without the operator list.
    expect((await get(MINE, { cookie: COOKIE }, closed)).status).toBe(200);
  });

  it("says truncated when more than a page exists", async () => {
    database({
      mine: Array.from({ length: 1001 }, (_, i) => ({
        eventId: `1e000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        action: "created",
        requestRef: REF,
        userId: null,
        at: AT,
      })),
    });
    const body = (await (await get(MINE)).json()) as { events: unknown[]; truncated: boolean };
    expect(body.events).toHaveLength(1000);
    expect(body.truncated).toBe(true);
  });

  it("is 401 unauthorized without a session or for an unknown one", async () => {
    database();
    const response = await get(MINE, {});
    expect(response.status).toBe(401);
    expect(await codeOf(response)).toBe("unauthorized");
    expect(statements).toEqual([]);
    database({ mine: coded("ZD401") });
    expect((await get(MINE)).status).toBe(401);
  });

  it("is 403 for a teacher, a student or an account without the role (the database's ZD403)", async () => {
    database({ mine: coded("ZD403") });
    const response = await get(MINE);
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("forbidden");
  });

  it("is 403 for a cross-site read and 422 for a query, before the database", async () => {
    database();
    expect((await get(MINE, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await get(`${MINE}?institution=${SLUG}`)).status).toBe(422);
    expect(answer).not.toHaveBeenCalled();
  });

  it("answers an unknown fault, a 404, a 409 and a malformed row as 503", async () => {
    for (const rows of [
      { mine: coded("XX000") },
      { mine: coded("ZD404") },
      { mine: coded("ZD409") },
      {
        mine: [
          { eventId: EVENT_A, action: "created", requestRef: REF, userId: ADMIN_USER, at: AT },
        ],
      },
      {
        mine: [
          { eventId: EVENT_A, action: "admin_appointed", requestRef: REF, userId: null, at: AT },
        ],
      },
    ]) {
      database(rows);
      expect((await get(MINE)).status).toBe(503);
    }
  });
});

describe("onboardingIssuer", () => {
  it.each([
    ["no variable", undefined, undefined],
    [
      "a trailing slash dropped, as the login stores it",
      "https://aai.example.invalid/",
      "https://aai.example.invalid",
    ],
    ["no trailing slash kept as is", "https://aai.example.invalid", "https://aai.example.invalid"],
    [
      "a path kept with its slash",
      "https://aai.example.invalid/realm/",
      "https://aai.example.invalid/realm/",
    ],
    ["something that is no URL", "not a url", undefined],
    ["an empty value", "", undefined],
    [
      "an issuer too long for the column",
      `https://aai.example.invalid/${"a".repeat(260)}`,
      undefined,
    ],
  ])("%s", (_, raw, expected) => {
    expect(onboardingIssuer(raw === undefined ? {} : { OIDC_ISSUER: raw })).toBe(expected);
  });
});
