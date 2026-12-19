// IDE-2FA-SRV: the TOTP routes on a real server with the real pipeline and a
// fake port. Every log record passes the real catalog check; no record and no
// stderr line carries a secret or a code. All values are invented.
import { request as httpRequest } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { SecondFactorStatusReader, TotpAuth } from "../database/index.ts";
import { checkEvent } from "../log/index.ts";
import {
  base32Encode,
  recoveryCodeHash,
  sealTotpSecret,
  totpCode,
  totpStep,
} from "../session/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import { createTotpRoutes } from "./totp.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "Izmisljeni_token-sesije_totp_00000000000001";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const KEY = Buffer.alloc(32, 5);
const CREDENTIAL = "00000000-0000-4000-8000-0000000000aa";
const SECRET = Buffer.alloc(20, 3);
const NOW = Date.UTC(2026, 11, 18, 9, 0, 0);
const NOW_CODE = totpCode(SECRET, totpStep(NOW));
const STATUS = {
  required: true,
  adminRequired: true,
  teacherRequired: false,
  totp: "active",
  webauthn: false,
  confirmed: false,
  recoveryCodesLeft: 10,
  locked: false,
} as const;

type Call = [string, ...unknown[]];
let server: Running | undefined;
let calls: Call[] = [];
let records: unknown[] = [];
let activity = 0;
let port: Record<keyof TotpAuth, (...args: unknown[]) => Promise<unknown>>;

function defaultPort(): typeof port {
  return {
    begin: async () => ({ status: "begun" }),
    secret: async () => ({
      status: "read",
      row: {
        credentialId: CREDENTIAL,
        sealed: sealTotpSecret(KEY, CREDENTIAL, SECRET),
        lastStep: null,
      },
    }),
    confirm: async (...args) => ({ status: args[3] === null ? "verified" : "enrolled" }),
    fail: async () => ({ status: "counted", locked: false }),
    recover: async () => ({ status: "confirmed" }),
    replaceCodes: async () => ({ status: "replaced" }),
  };
}

async function start({
  key = KEY as Buffer | null,
  status = (async () => ({ status: "read", value: STATUS })) as SecondFactorStatusReader,
} = {}) {
  const totp = Object.fromEntries(
    Object.keys(port).map((name) => [
      name,
      (...args: unknown[]) => {
        calls.push([name, ...args]);
        return port[name as keyof TotpAuth](...args);
      },
    ]),
  ) as unknown as TotpAuth;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createTotpRoutes({
      totp,
      status,
      key,
      now: () => new Date(NOW),
      randomBytes: (size) => Buffer.alloc(size, 3),
      randomUUID: () => CREDENTIAL,
      bodyTimeoutMs: 300,
      recordActivity: async () => {
        activity += 1;
      },
      log: async (record) => {
        records.push(record);
        return { ok: true } as never;
      },
    }),
  });
}

afterEach(async () => {
  calls = [];
  records = [];
  activity = 0;
  vi.restoreAllMocks();
  await server?.close();
  server = undefined;
});

type Answer = { status: number; headers: Record<string, unknown>; body: string };
function send(method: string, path: string, body?: unknown, cookie = COOKIE): Promise<Answer> {
  const text = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server!.port,
        method,
        path,
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          cookie,
          ...(text === undefined
            ? {}
            : Object.fromEntries([
                ["content-type", "application/json"],
                ["content-length", String(Buffer.byteLength(text))],
              ])),
        },
      },
      (res) => {
        let got = "";
        res.on("data", (chunk: Buffer) => (got += chunk.toString("utf8")));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: got }),
        );
      },
    );
    req.on("error", reject);
    req.end(text);
  });
}
const codeOf = (got: Answer) => (JSON.parse(got.body) as { code: string }).code;
/** The log is not awaited by the route; let its microtasks run. */
const settled = () => new Promise((resolve) => setImmediate(resolve));
const events = async () => {
  await settled();
  for (const record of records) expect(checkEvent(record).ok, JSON.stringify(record)).toBe(true);
  return records.map((record) => {
    const { event, fields } = record as { event: string; fields: unknown };
    return { event, fields };
  });
};

describe("GET /api/v1/auth/second-factor", () => {
  it("answers the caller's state and 401 without a session", async () => {
    port = defaultPort();
    await start();
    const got = await send("GET", "/api/v1/auth/second-factor");
    expect(got.status).toBe(200);
    // Which requirement applies is never published.
    expect(JSON.parse(got.body)).toEqual({
      required: true,
      totp: "active",
      webauthn: false,
      confirmed: false,
      recoveryCodesLeft: 10,
      locked: false,
    });
    expect((await send("GET", "/api/v1/auth/second-factor", undefined, "")).status).toBe(401);
  });
});

describe("enrolment", () => {
  it("seals the secret, answers it once with no-store and logs no secret", async () => {
    port = defaultPort();
    await start();
    const got = await send("POST", "/api/v1/auth/totp/enrolment", {});
    expect(got.status).toBe(200);
    expect(got.headers["cache-control"]).toBe("no-store");
    const body = JSON.parse(got.body) as { secret: string; otpauthUri: string };
    expect(body.secret).toBe(base32Encode(SECRET));
    expect(body.otpauthUri).toContain(`secret=${body.secret}`);
    const [name, token, credential, sealed] = calls[0]!;
    expect([name, token, credential]).toEqual(["begin", TOKEN, CREDENTIAL]);
    expect((sealed as { ciphertext: Buffer }).ciphertext.includes(SECRET)).toBe(false);
    expect(await events()).toEqual([{ event: "authn.totp_enrolment_started", fields: {} }]);
    expect(JSON.stringify(records)).not.toContain(body.secret);
    expect(activity).toBe(1);
  });

  it("answers 503 with a closed reason and no port call while the key is missing", async () => {
    port = defaultPort();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await start({ key: null });
    for (const path of ["enrolment", "enrolment/confirm", "verify"]) {
      const body = path === "enrolment" ? {} : { code: NOW_CODE };
      const got = await send("POST", `/api/v1/auth/totp/${path}`, body);
      expect([got.status, codeOf(got)]).toEqual([503, "unavailable"]);
    }
    expect(calls).toEqual([]);
    const lines = spy.mock.calls.map((call) => JSON.parse(String(call[0])) as { reason: string });
    expect(lines.map((line) => line.reason)).toEqual(["key_missing", "key_missing", "key_missing"]);
  });

  it("confirms with a code and answers ten recovery codes whose hashes went to the port", async () => {
    port = defaultPort();
    await start();
    const got = await send("POST", "/api/v1/auth/totp/enrolment/confirm", { code: NOW_CODE });
    expect(got.status).toBe(200);
    expect(got.headers["cache-control"]).toBe("no-store");
    const { recoveryCodes } = JSON.parse(got.body) as { recoveryCodes: string[] };
    expect(recoveryCodes).toHaveLength(10);
    expect(calls.map(([name]) => name)).toEqual(["secret", "confirm"]);
    expect(calls[0]).toEqual(["secret", TOKEN, true]);
    const [, , credential, step, hashes] = calls[1]!;
    expect([credential, step]).toEqual([CREDENTIAL, totpStep(NOW)]);
    expect(hashes).toEqual(recoveryCodes.map((code) => recoveryCodeHash(code)));
    expect(await events()).toEqual([{ event: "authn.totp_enrolment_confirmed", fields: {} }]);
    expect(JSON.stringify(records)).not.toContain(recoveryCodes[0]);
  });
});

describe("verify", () => {
  it("confirms the session with 204 no-store", async () => {
    port = defaultPort();
    await start();
    const got = await send("POST", "/api/v1/auth/totp/verify", { code: NOW_CODE });
    expect(got.status).toBe(204);
    expect(got.headers["cache-control"]).toBe("no-store");
    expect(calls[0]).toEqual(["secret", TOKEN, false]);
    expect(calls[1]).toEqual(["confirm", TOKEN, CREDENTIAL, totpStep(NOW), null]);
    expect(await events()).toEqual([{ event: "authn.totp_verified", fields: {} }]);
  });

  it("counts a wrong code: 422 code_refused, then 429 on the attempt that locks", async () => {
    port = defaultPort();
    await start();
    const wrong = NOW_CODE === "000000" ? "111111" : "000000";
    const first = await send("POST", "/api/v1/auth/totp/verify", { code: wrong });
    expect([first.status, codeOf(first)]).toEqual([422, "code_refused"]);
    port.fail = async () => ({ status: "counted", locked: true });
    const last = await send("POST", "/api/v1/auth/totp/verify", { code: wrong });
    expect([last.status, codeOf(last)]).toEqual([429, "too_many_attempts"]);
    expect(calls.filter(([name]) => name === "confirm")).toEqual([]);
    expect(calls.filter(([name]) => name === "fail")).toEqual([
      ["fail", TOKEN, CREDENTIAL],
      ["fail", TOKEN, CREDENTIAL],
    ]);
    expect(await events()).toEqual([
      { event: "authn.totp_failed", fields: { reason: "wrong_code", locked: false } },
      { event: "authn.totp_failed", fields: { reason: "wrong_code", locked: true } },
    ]);
    expect(JSON.stringify(records)).not.toContain(wrong);
  });

  it("does not count while locked: the read refuses first", async () => {
    port = { ...defaultPort(), secret: async () => ({ status: "locked" }) };
    await start();
    const got = await send("POST", "/api/v1/auth/totp/verify", { code: NOW_CODE });
    expect([got.status, codeOf(got)]).toEqual([429, "too_many_attempts"]);
    expect(calls.map(([name]) => name)).toEqual(["secret"]);
    expect(await events()).toEqual([]);
  });

  it("answers a replayed code 422 without counting, and an unreadable secret 503", async () => {
    port = { ...defaultPort(), confirm: async () => ({ status: "replayed" }) };
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await start();
    const replayed = await send("POST", "/api/v1/auth/totp/verify", { code: NOW_CODE });
    expect([replayed.status, codeOf(replayed)]).toEqual([422, "code_refused"]);
    expect(calls.map(([name]) => name)).toEqual(["secret", "confirm"]);
    calls = [];
    port.secret = async () => ({
      status: "read",
      row: {
        credentialId: CREDENTIAL,
        sealed: sealTotpSecret(Buffer.alloc(32, 6), CREDENTIAL, SECRET),
        lastStep: null,
      },
    });
    const broken = await send("POST", "/api/v1/auth/totp/verify", { code: NOW_CODE });
    expect([broken.status, codeOf(broken)]).toEqual([503, "unavailable"]);
    expect(calls.map(([name]) => name)).toEqual(["secret"]);
    expect(JSON.parse(String(spy.mock.calls.at(-1)?.[0]))).toMatchObject({
      event: "totp_fault",
      reason: "secret_unreadable",
    });
  });

  it("refuses a code of a step already accepted 422 without counting it", async () => {
    const readAt = (lastStep: number) => async () => ({
      status: "read",
      row: { credentialId: CREDENTIAL, sealed: sealTotpSecret(KEY, CREDENTIAL, SECRET), lastStep },
    });
    port = { ...defaultPort(), secret: readAt(totpStep(NOW)) };
    await start();
    for (let i = 0; i < 6; i += 1) {
      const used = await send("POST", "/api/v1/auth/totp/verify", { code: NOW_CODE });
      expect([used.status, codeOf(used)]).toEqual([422, "code_refused"]);
    }
    const earlier = totpCode(SECRET, totpStep(NOW) - 1);
    const before = await send("POST", "/api/v1/auth/totp/verify", { code: earlier });
    expect([before.status, codeOf(before)]).toEqual([422, "code_refused"]);
    expect(calls.map(([name]) => name)).toEqual(Array(7).fill("secret"));
    expect(await events()).toEqual([]);
    calls = [];
    port.secret = readAt(totpStep(NOW) - 1);
    const next = await send("POST", "/api/v1/auth/totp/verify", { code: NOW_CODE });
    expect(next.status).toBe(204);
    expect(calls.map(([name]) => name)).toEqual(["secret", "confirm"]);
  });

  it("maps refusals of the read to 401 and 403", async () => {
    port = { ...defaultPort(), secret: async () => ({ status: "forbidden" }) };
    await start();
    const forbidden = await send("POST", "/api/v1/auth/totp/verify", { code: NOW_CODE });
    expect([forbidden.status, codeOf(forbidden)]).toEqual([403, "forbidden"]);
    port.secret = async () => ({ status: "unauthenticated" });
    expect((await send("POST", "/api/v1/auth/totp/verify", { code: NOW_CODE })).status).toBe(401);
    const bad = await send("POST", "/api/v1/auth/totp/verify", { code: "12345" });
    expect([bad.status, codeOf(bad)]).toEqual([422, "invalid_input"]);
  });
});

describe("recovery", () => {
  const CODE = "AAAA-BBBB-CCCC-DDDD";

  it("spends a code as typed (lower case, no dashes) and answers 204", async () => {
    port = defaultPort();
    await start();
    const got = await send("POST", "/api/v1/auth/totp/recovery", { code: "aaaabbbbccccdddd" });
    expect(got.status).toBe(204);
    expect(calls).toEqual([["recover", TOKEN, recoveryCodeHash(CODE)]]);
    expect(await events()).toEqual([{ event: "authn.totp_recovery_code_used", fields: {} }]);
  });

  it("answers a wrong code 422 and the attempt that locks 429, as verify", async () => {
    port = { ...defaultPort(), recover: async () => ({ status: "refused" }) };
    await start();
    const first = await send("POST", "/api/v1/auth/totp/recovery", { code: CODE });
    expect([first.status, codeOf(first)]).toEqual([422, "code_refused"]);
    port.recover = async () => ({ status: "locked" });
    const last = await send("POST", "/api/v1/auth/totp/recovery", { code: CODE });
    expect([last.status, codeOf(last)]).toEqual([429, "too_many_attempts"]);
    expect(await events()).toEqual([
      { event: "authn.totp_failed", fields: { reason: "wrong_recovery_code", locked: false } },
      { event: "authn.totp_failed", fields: { reason: "wrong_recovery_code", locked: true } },
    ]);
    expect(JSON.stringify(records)).not.toContain("BBBB");
  });
});

describe("new recovery codes", () => {
  it("replaces every code and answers the new ones once", async () => {
    port = defaultPort();
    await start();
    const got = await send("POST", "/api/v1/auth/totp/recovery-codes", {});
    expect(got.status).toBe(200);
    expect(got.headers["cache-control"]).toBe("no-store");
    const { recoveryCodes } = JSON.parse(got.body) as { recoveryCodes: string[] };
    expect(calls).toEqual([["replaceCodes", TOKEN, recoveryCodes.map((c) => recoveryCodeHash(c))]]);
    expect(await events()).toEqual([
      { event: "authn.totp_recovery_codes_regenerated", fields: {} },
    ]);
  });

  it("answers 403 without a confirmed factor", async () => {
    port = { ...defaultPort(), replaceCodes: async () => ({ status: "forbidden" }) };
    await start();
    const got = await send("POST", "/api/v1/auth/totp/recovery-codes", {});
    expect([got.status, codeOf(got)]).toEqual([403, "forbidden"]);
    expect(await events()).toEqual([]);
  });

  it("logs a malformed answer of the replacement under its closed reason", async () => {
    port = {
      ...defaultPort(),
      replaceCodes: async () => ({ status: "unavailable", reason: "replaceCodes_malformed" }),
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await start();
    const got = await send("POST", "/api/v1/auth/totp/recovery-codes", {});
    expect([got.status, codeOf(got)]).toEqual([503, "unavailable"]);
    expect(JSON.parse(String(spy.mock.calls.at(-1)?.[0]))).toMatchObject({
      event: "totp_fault",
      reason: "replaceCodes_malformed",
    });
  });
});
