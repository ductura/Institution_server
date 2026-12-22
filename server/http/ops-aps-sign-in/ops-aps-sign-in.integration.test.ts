import { createHash } from "node:crypto";
import { Agent, request as httpRequest } from "node:http";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { OperatorApsCodeIssue } from "../../database/index.ts";
import type { IdleTracker } from "../../identity/index.ts";
import { parseAllowedNetworks } from "../../traffic/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import {
  apsOperatorLoginUrl,
  apsSignInRefusalRedirect,
  apsSignInRefusedLine,
  createOpsApsSignInRoute,
} from "./index.ts";

// ARH-S7c: GET /api/v1/ops/aps-prijava behind the real steps 3 and 8 of the
// pipeline, over a fake port. Every token, address and value is invented.
const PATH = "/api/v1/ops/aps-prijava";
const STATE = "izmisljeni-state-aps-0000000000000000000001";
const TARGET = "https://aps.example.invalid/prijava/operator";
const ENV = { DUCTURA_APS_OPERATOR_LOGIN_URL: TARGET };
const ORIGIN = "https://ductura.example.invalid";
const TOKENS = {
  operator: "izmisljeni-token-operatera-0000000000000001",
  unconfirmed: "izmisljeni-token-operatera-bez-fido2-000001",
  student: "izmisljeni-token-studenta-00000000000000001",
  teacher: "izmisljeni-token-nastavnika-000000000000001",
  institutionAdmin: "izmisljeni-token-admina-ustanove-0000000001",
  appAdmin: "izmisljeni-token-admina-aplikacije-00000001",
} as const;
const cookie = (token: string) => `__Host-ductus_session=${token}`;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest();

const issued: { token: string; codeHash: Buffer; stateHash: Buffer }[] = [];
let answer: (token: string) => Promise<OperatorApsCodeIssue>;
const codes = {
  issue: async (token: string, codeHash: Buffer, stateHash: Buffer) => {
    issued.push({ token, codeHash, stateHash });
    return answer(token);
  },
};
// The session as the database reads it; null once the session has ended.
let liveUser: string | null = "izmisljeni-korisnik";
const actorReader = {
  currentActor: async () => ({ userId: liveUser, institutionId: null }),
};
// Step 8 as the policy source reads app.operator_session_state: only the
// operator is listed; the app administrator is not an operator.
const operators = async (token: string) =>
  token === TOKENS.operator || token === TOKENS.unconfirmed
    ? ("listed" as const)
    : ("not_listed" as const);
const secondFactor = async (token: string) =>
  token === TOKENS.operator ? ("confirmed" as const) : ("unconfirmed" as const);
const nets = (text: string) => {
  const parsed = parseAllowedNetworks(text);
  if (parsed === null) throw new Error(text);
  return () => parsed;
};

const denied: string[] = [];
const servers: Running[] = [];
let open: Running;
let elsewhere: Running;
let off: Running;
async function start(
  networks: string,
  env: Record<string, string> = ENV,
  layers: {
    operators?: typeof operators;
    secondFactor?: typeof secondFactor;
    idle?: IdleTracker;
  } = {},
): Promise<Running> {
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({
      expectedOrigin: ORIGIN,
      allowedNetworks: nets(networks),
      operators: layers.operators ?? operators,
      secondFactor: layers.secondFactor ?? secondFactor,
      operatorDenialLog: ({ reason }) => denied.push(reason),
      operatorRefusalRedirect: apsSignInRefusalRedirect(env),
    }),
    databases: createDatabases(),
    ...(layers.idle === undefined ? {} : { idle: layers.idle }),
    routes: [createOpsApsSignInRoute({ env, codes, actorReader })],
  });
  servers.push(running);
  return running;
}
beforeAll(async () => {
  open = await start("127.0.0.0/8");
  elsewhere = await start("198.51.100.0/24");
  off = await start("127.0.0.0/8", {});
});
afterAll(async () => {
  agent.destroy();
  await Promise.all(servers.map(async (running) => running.close()));
});

type Reply = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};
// node:http, not fetch: fetch adds Sec-Fetch-Mode: cors on its own. The agent
// asks to keep the connection, so "connection: close" is the server's own word.
const agent = new Agent({ keepAlive: true });
const send = (port: number, path: string, headers: Record<string, string>, method = "GET") =>
  new Promise<Reply>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers, agent }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
const get = (
  token: string | null = TOKENS.operator,
  query = `?state=${STATE}`,
  server = open,
  extra: Record<string, string> = { "sec-fetch-mode": "navigate", "sec-fetch-site": "cross-site" },
) =>
  send(server.port, `${PATH}${query}`, {
    ...(token === null ? {} : { cookie: cookie(token) }),
    ...extra,
  });
const header = (reply: Reply, name: string) => {
  const value = reply.headers[name];
  return typeof value === "string" ? value : null;
};
const reset = () => {
  issued.length = 0;
  denied.length = 0;
  liveUser = "izmisljeni-korisnik";
  answer = async () => ({ status: "issued", expiresAt: new Date("2026-12-21T10:01:00Z") });
};

describe("ops.aps-sign-in.get", () => {
  it("303 to the address of the environment, with a fresh code and the state; only hashes go to the port", async () => {
    reset();
    const response = await get();
    expect(response.status).toBe(303);
    expect(header(response, "connection")).toBe("keep-alive");
    expect(header(response, "cache-control")).toBe("no-store");
    expect(header(response, "referrer-policy")).toBe("no-referrer");
    const location = new URL(header(response, "location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(TARGET);
    expect([...location.searchParams.keys()]).toEqual(["code", "state"]);
    const code = location.searchParams.get("code") ?? "";
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(location.searchParams.get("state")).toBe(STATE);
    expect(issued).toHaveLength(1);
    expect(issued[0]?.token).toBe(TOKENS.operator);
    expect(issued[0]?.codeHash.equals(sha256(code))).toBe(true);
    expect(issued[0]?.stateHash.equals(sha256(STATE))).toBe(true);
    const again = new URL(header(await get(), "location") ?? "");
    expect(again.searchParams.get("code")).not.toBe(code);
  });

  it("a navigation without Sec-Fetch headers is served too", async () => {
    reset();
    expect((await get(TOKENS.operator, `?state=${STATE}`, open, {})).status).toBe(303);
  });

  it.each([
    ["student", TOKENS.student],
    ["teacher", TOKENS.teacher],
    ["institution administrator", TOKENS.institutionAdmin],
    ["app administrator", TOKENS.appAdmin],
  ])("403 for the %s, and no code is issued (step 8)", async (_who, token) => {
    reset();
    const response = await get(token);
    expect(response.status).toBe(403);
    expect(header(response, "location")).toBeNull();
    expect(issued).toEqual([]);
  });

  it("403 for an app administrator the list would let through: the database refuses", async () => {
    reset();
    const everyone = await start("127.0.0.0/8", ENV, {
      operators: async () => "listed",
      secondFactor: async () => "confirmed",
    });
    answer = async () => ({ status: "forbidden" });
    const response = await get(TOKENS.appAdmin, `?state=${STATE}`, everyone, {});
    expect(response.status).toBe(403);
    expect(issued.map((call) => call.token)).toEqual([TOKENS.appAdmin]);
    expect(header(response, "location")).toBeNull();
    // A navigation learns no more: an error at the configured address, never a code.
    const navigated = await get(TOKENS.appAdmin, `?state=${STATE}`, everyone);
    expect(navigated.status).toBe(303);
    expect(header(navigated, "location")).toBe(`${TARGET}?error=access_denied`);
  });

  it("403 from a network outside OPERATOR_ALLOWED_NETWORKS, and no code is issued (step 3)", async () => {
    reset();
    expect((await get(TOKENS.operator, `?state=${STATE}`, elsewhere)).status).toBe(403);
    expect(issued).toEqual([]);
  });

  it("403 for anything but a navigation", async () => {
    reset();
    for (const mode of ["cors", "no-cors", "same-origin", "websocket"]) {
      const response = await get(TOKENS.operator, `?state=${STATE}`, open, {
        "sec-fetch-mode": mode,
      });
      expect(response.status, mode).toBe(403);
    }
    expect(issued).toEqual([]);
  });

  it("401 and 403 without a session, a live one and a security key, when it is no navigation", async () => {
    reset();
    const plain = (token: string | null) => get(token, `?state=${STATE}`, open, {});
    expect((await plain(null)).status).toBe(401);
    expect((await plain(TOKENS.unconfirmed)).status).toBe(403);
    expect(issued).toEqual([]);
    answer = async () => ({ status: "unauthenticated" });
    expect((await plain(TOKENS.operator)).status).toBe(401);
  });

  it("a navigation that lacks only the session or the key goes back to the configured address with a reason", async () => {
    reset();
    const back = async (token: string | null, reason: string, query = `?state=${STATE}`) => {
      const response = await get(token, query);
      expect(response.status).toBe(303);
      expect(header(response, "location")).toBe(`${TARGET}?error=${reason}`);
      expect(header(response, "cache-control")).toBe("no-store");
      expect(header(response, "referrer-policy")).toBe("no-referrer");
      expect(header(response, "x-content-type-options")).toBe("nosniff");
      expect(header(response, "x-request-id")).toMatch(/^[0-9a-f-]{36}$/u);
      expect(header(response, "connection")).toBe("close");
      expect(response.body).toBe("");
    };
    await back(null, "login_required");
    await back(TOKENS.unconfirmed, "second_factor_required");
    // Nothing of the request reaches the address.
    await back(null, "login_required", "?redirect_uri=https://drugdje.example.invalid&error=x");
    expect(issued).toEqual([]);
    expect(denied).toEqual(["not_signed_in", "second_factor_required", "not_signed_in"]);
    answer = async () => ({ status: "unauthenticated" });
    await back(TOKENS.operator, "login_required");
    answer = async () => ({ status: "forbidden" });
    await back(TOKENS.operator, "access_denied");
  });

  it("only a GET navigation is redirected", async () => {
    reset();
    const navigation = { "sec-fetch-mode": "navigate", "sec-fetch-site": "cross-site" };
    for (const [method, extra] of [
      ["HEAD", navigation],
      ["POST", navigation],
      ["GET", { "sec-fetch-mode": "cors" }],
      ["HEAD", {}],
    ] as const) {
      const response = await send(open.port, `${PATH}?state=${STATE}`, extra, method);
      expect(response.status, method).toBeGreaterThanOrEqual(400);
      expect(header(response, "location"), method).toBeNull();
    }
    expect(issued).toEqual([]);
  });

  it("a redirected refusal does not extend the session, an issued code does", async () => {
    reset();
    const touched: string[] = [];
    const tracked = await start("127.0.0.0/8", ENV, {
      idle: {
        check: async () => "active",
        touch: (token) => void touched.push(token),
        size: () => touched.length,
      },
    });
    const navigate = () => get(TOKENS.operator, `?state=${STATE}`, tracked);
    for (const status of ["forbidden", "unauthenticated"] as const) {
      answer = async () => ({ status });
      expect((await navigate()).status, status).toBe(303);
      expect(touched, status).toEqual([]);
    }
    reset();
    expect((await navigate()).status).toBe(303);
    expect(touched).toEqual([TOKENS.operator]);
  });

  it("an idle session goes the same way, and only on a navigation", async () => {
    reset();
    const idle = await start("127.0.0.0/8", ENV, {
      idle: { check: async () => "expired", touch: () => undefined, size: () => 0 },
    });
    const navigated = await get(TOKENS.operator, `?state=${STATE}`, idle);
    expect(navigated.status).toBe(303);
    expect(header(navigated, "location")).toBe(`${TARGET}?error=login_required`);
    expect((await get(TOKENS.operator, `?state=${STATE}`, idle, {})).status).toBe(401);
    expect(issued).toEqual([]);
  });

  it("no other operator path is redirected", async () => {
    reset();
    const response = await send(open.port, "/api/v1/ops/status", { "sec-fetch-mode": "navigate" });
    expect(response.status).toBe(401);
    expect(header(response, "location")).toBeNull();
  });

  it.each([
    ["no query", ""],
    ["a short state", "?state=abc"],
    ["a state with other characters", `?state=${STATE}%2B`],
    ["a second state", `?state=${STATE}&state=${STATE}`],
    ["another key", `?state=${STATE}&x=1`],
    ["a redirect of its own", `?state=${STATE}&redirect_uri=https://napadac.example.invalid`],
  ])("422 for %s, and no code is issued", async (_case, query) => {
    reset();
    expect((await get(TOKENS.operator, query)).status).toBe(422);
    expect(issued).toEqual([]);
  });

  it("422 when the database refuses the input", async () => {
    reset();
    answer = async () => ({ status: "invalid" });
    expect((await get()).status).toBe(422);
  });

  it("404 while DUCTURA_APS_OPERATOR_LOGIN_URL is not set", async () => {
    reset();
    expect((await get(TOKENS.operator, `?state=${STATE}`, off)).status).toBe(404);
    expect(issued).toEqual([]);
  });

  it("without a session and an address it is 401, never 404", async () => {
    reset();
    expect((await get(null, `?state=${STATE}`, off)).status).toBe(401);
    liveUser = null;
    expect((await get(TOKENS.operator, `?state=${STATE}`, off)).status).toBe(401);
    expect(issued).toEqual([]);
  });

  it("503 when the database fails, without a code and without detail", async () => {
    reset();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    answer = () => Promise.reject(new Error("connection to 10.0.0.5 refused"));
    const response = await get();
    expect(response.status).toBe(503);
    expect(header(response, "location")).toBeNull();
    expect(response.body).not.toContain("10.0.0.5");
    vi.restoreAllMocks();
  });
});

describe("apsOperatorLoginUrl", () => {
  it.each([
    [undefined, null],
    ["", null],
    ["nije-adresa", null],
    ["http://aps.example.invalid/prijava", null],
    ["https://korisnik:lozinka@aps.example.invalid/prijava", null],
    ["https://aps.example.invalid/prijava#x", null],
    ["https://aps.example.invalid/prijava?code=1", null],
    ["https://aps.example.invalid/prijava?state=1", null],
    ["javascript:alert(1)", null],
    [TARGET, TARGET],
    ["http://localhost:3001/prijava", "http://localhost:3001/prijava"],
    ["http://127.0.0.1:3001/prijava", "http://127.0.0.1:3001/prijava"],
  ])("%s → %s", (value, expected) => {
    expect(apsOperatorLoginUrl({ DUCTURA_APS_OPERATOR_LOGIN_URL: value })?.href ?? null).toBe(
      expected,
    );
  });
});

describe("apsSignInRefusedLine", () => {
  const TOKEN = "izmisljeni-token-za-razmjenu-operatera-0123456789";
  const line = (variables: string[]) =>
    JSON.stringify({ event: "server.aps_sign_in_refused", variables });
  it.each([
    [{}, null],
    [{ DUCTURA_APS_OPERATOR_LOGIN_URL: "", DUCTURA_OPERATOR_EXCHANGE_TOKEN: "" }, null],
    [{ DUCTURA_APS_OPERATOR_LOGIN_URL: TARGET, DUCTURA_OPERATOR_EXCHANGE_TOKEN: TOKEN }, null],
    [
      { DUCTURA_APS_OPERATOR_LOGIN_URL: "http://aps.example.invalid/tajna-putanja" },
      line(["DUCTURA_APS_OPERATOR_LOGIN_URL"]),
    ],
    [
      { DUCTURA_OPERATOR_EXCHANGE_TOKEN: "prekratka-tajna" },
      line(["DUCTURA_OPERATOR_EXCHANGE_TOKEN"]),
    ],
    [
      { DUCTURA_OPERATOR_EXCHANGE_TOKEN: `${TOKEN} s razmakom` },
      line(["DUCTURA_OPERATOR_EXCHANGE_TOKEN"]),
    ],
    [
      { DUCTURA_OPERATOR_EXCHANGE_TOKEN: TOKEN, DUCTURA_PROVISIONING_TOKEN: TOKEN },
      line(["DUCTURA_OPERATOR_EXCHANGE_TOKEN"]),
    ],
    [
      { DUCTURA_APS_OPERATOR_LOGIN_URL: "nije-adresa", DUCTURA_OPERATOR_EXCHANGE_TOKEN: "x" },
      line(["DUCTURA_APS_OPERATOR_LOGIN_URL", "DUCTURA_OPERATOR_EXCHANGE_TOKEN"]),
    ],
  ])("names only a set and refused variable, never its value (%#)", (env, expected) => {
    expect(apsSignInRefusedLine(env)).toBe(expected);
  });
});
