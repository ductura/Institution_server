// ARH-S7c: POST /internal/v1/operator-prijava/iskoristi through the real
// pipeline over a fake port. Every token and value is invented.
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { OperatorApsRedeemed } from "../database/index.ts";
import { createDatabases } from "./databases.ts";
import {
  checkExchangeBody,
  createInternalOperatorSignInRoute,
  operatorExchangeToken,
} from "./internal-operator-sign-in.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";

const PATH = "/internal/v1/operator-prijava/iskoristi";
const TOKEN = "izmisljeni-token-za-razmjenu-operatera-0123456789";
const PROVISIONING = "izmisljeni-token-za-provisioning-0123456789abcdef";
const ENV = { DUCTURA_OPERATOR_EXCHANGE_TOKEN: TOKEN, DUCTURA_PROVISIONING_TOKEN: PROVISIONING };
const KOD = "A".repeat(42) + "b";
const STATE = "izmisljeni-state-aps-0000000000000000000001";
const SUBJECT = "00000000-0000-4000-8000-0000000000a1";
const CONFIRMED = new Date("2026-12-21T10:00:00.000Z");
const EXPIRES = new Date("2026-12-21T10:15:00.000Z");
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest();

let running: Running | null = null;
afterEach(async () => {
  await running?.close();
  running = null;
  vi.restoreAllMocks();
});

const calls: { codeHash: Buffer; stateHash: Buffer }[] = [];
async function start(
  answer: () => Promise<OperatorApsRedeemed | null>,
  env: Record<string, string | undefined> = ENV,
): Promise<number> {
  calls.length = 0;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [
      createInternalOperatorSignInRoute({
        env,
        timeoutMs: 200,
        codes: {
          redeem: async (codeHash, stateHash) => {
            calls.push({ codeHash, stateHash });
            return answer();
          },
        },
      }),
    ],
  });
  return running.port;
}
const found = async (): Promise<OperatorApsRedeemed> => ({
  subject: SUBJECT,
  confirmedAt: CONFIRMED,
  expiresAt: EXPIRES,
});

type Reply = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};
function send(
  port: number,
  body: string,
  headers: Record<string, string | string[]> = {
    authorization: `Bearer ${TOKEN}`,
    "content-type": "application/json",
  },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path: PATH, method: "POST", headers, agent: false },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
const BODY = JSON.stringify({ code: KOD, state: STATE });

describe("internal.operator-sign-in.post", () => {
  it("200 with the operator, hashes only to the port, no Origin needed", async () => {
    const port = await start(found);
    const reply = await send(port, BODY);
    expect(reply.status).toBe(200);
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(reply.body)).toEqual({
      subjekt: SUBJECT,
      uloga: "operator",
      fido2PotvrdenoU: CONFIRMED.toISOString(),
      istjece: EXPIRES.toISOString(),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.codeHash.equals(sha256(KOD))).toBe(true);
    expect(calls[0]?.stateHash.equals(sha256(STATE))).toBe(true);
  });

  it("410 when the code is unknown, spent, expired, for another state or the operator is revoked", async () => {
    const port = await start(async () => null);
    const reply = await send(port, BODY);
    expect(reply.status).toBe(410);
    expect(reply.body).toBe("");
  });

  it.each([
    ["no token", {}],
    ["a wrong token", { authorization: `Bearer ${TOKEN}x` }],
    ["the provisioning token", { authorization: `Bearer ${PROVISIONING}` }],
    ["another scheme", { authorization: `Basic ${TOKEN}` }],
  ])("401 for %s, and the port is not asked", async (_case, auth: Record<string, string>) => {
    const port = await start(found);
    const reply = await send(port, BODY, { ...auth, "content-type": "application/json" });
    expect(reply.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it.each([
    ["unset", {}],
    ["too short", { DUCTURA_OPERATOR_EXCHANGE_TOKEN: "kratki-token" }],
    [
      "equal to the provisioning token",
      { DUCTURA_OPERATOR_EXCHANGE_TOKEN: PROVISIONING, DUCTURA_PROVISIONING_TOKEN: PROVISIONING },
    ],
  ])("404 while the token is %s", async (_case, env: Record<string, string>) => {
    const port = await start(found, env);
    const reply = await send(port, BODY, {
      authorization: `Bearer ${env.DUCTURA_OPERATOR_EXCHANGE_TOKEN ?? TOKEN}`,
      "content-type": "application/json",
    });
    expect(reply.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["not JSON", "code=1", "application/json"],
    ["another content type", BODY, "text/plain"],
    ["the old key kod", JSON.stringify({ kod: KOD, state: STATE }), "application/json"],
    ["an extra key", JSON.stringify({ code: KOD, state: STATE, x: 1 }), "application/json"],
    ["a missing state", JSON.stringify({ code: KOD }), "application/json"],
    ["a short code", JSON.stringify({ code: "abc", state: STATE }), "application/json"],
    ["a short state", JSON.stringify({ code: KOD, state: "abc" }), "application/json"],
    ["an array", JSON.stringify([KOD, STATE]), "application/json"],
    [
      "a body over the limit",
      JSON.stringify({ code: KOD, state: "a".repeat(2048) }),
      "application/json",
    ],
  ])("400 for %s, and the port is not asked", async (_case, body, type) => {
    const port = await start(found);
    const reply = await send(port, body, {
      authorization: `Bearer ${TOKEN}`,
      "content-type": type,
    });
    expect(reply.status).toBe(400);
    expect(JSON.parse(reply.body)).toEqual({ greska: "neispravan_unos" });
    expect(calls).toEqual([]);
  });

  it("503 when the database fails, without detail", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const port = await start(() => Promise.reject(new Error("connection to 10.0.0.5 refused")));
    const reply = await send(port, BODY);
    expect(reply.status).toBe(503);
    expect(reply.body).not.toContain("10.0.0.5");
  });
});

describe("operatorExchangeToken and checkExchangeBody", () => {
  it("the token is off unless long enough and separate from provisioning", () => {
    expect(operatorExchangeToken({})).toBeNull();
    expect(operatorExchangeToken({ DUCTURA_OPERATOR_EXCHANGE_TOKEN: "x".repeat(31) })).toBeNull();
    expect(operatorExchangeToken({ DUCTURA_OPERATOR_EXCHANGE_TOKEN: "x".repeat(32) })).toBe(
      "x".repeat(32),
    );
    expect(
      operatorExchangeToken({
        DUCTURA_OPERATOR_EXCHANGE_TOKEN: PROVISIONING,
        DUCTURA_PROVISIONING_TOKEN: PROVISIONING,
      }),
    ).toBeNull();
    expect(operatorExchangeToken(ENV)).toBe(TOKEN);
  });

  it("a getter is not a value", () => {
    const body = { code: KOD } as Record<string, unknown>;
    Object.defineProperty(body, "state", { enumerable: true, get: () => STATE });
    expect(checkExchangeBody(body)).toBeNull();
    expect(checkExchangeBody({ code: KOD, state: STATE })).toEqual({ code: KOD, state: STATE });
    expect(checkExchangeBody(null)).toBeNull();
  });
});
