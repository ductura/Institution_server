// PROC-DODATAK-SRV: the HTTP edge of the add-in for Word and LibreOffice over a fake
// database. The relation to the work is the database's (db/main/tests/326-addin-link.sql);
// here: what reaches the database (only hashes, never the code or the token), what is
// refused before it (fields outside the contract, a missing token, an Origin the
// LibreOffice extension never sends), and how refusals map to answers.
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import {
  addinReceptionMounted,
  bearerTokenOf,
  createAddinLinkRoutesFor,
  isStorableSnapshot,
  newPairingCode,
  normalizePairingCode,
} from "./index.ts";

const SESSION = "S".repeat(43);
const COOKIE = `__Host-ductus_session=${SESSION}`;
const ORIGIN = "https://ductura.example.invalid";
const WORK = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b";
const LINK = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c01";
const RECORD = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d02";
const AT = new Date("2026-12-08T20:00:00.000Z");
const LATER = new Date("2026-12-08T20:10:00.000Z");
const ADDIN_TOKEN = "A".repeat(43);
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

const PENDING_ROW = {
  linkId: LINK,
  state: "pending",
  source: null,
  codeExpiresAt: LATER,
  createdAt: AT,
  pairedAt: null,
  revokedAt: null,
};

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Call = { token: string | null | undefined; sql: string; values: readonly unknown[] };
type Answer = (sql: string, values: readonly unknown[]) => object[] | Error;

const failure = (code: string) => Object.assign(new Error(code), { code });

async function serve(answer: Answer) {
  const calls: Call[] = [];
  const withActor: WithActor = (token, run) =>
    run({
      async query<Row>(sql: string, values: readonly unknown[] = []) {
        calls.push({ token, sql, values });
        const rows = answer(sql, values);
        if (rows instanceof Error) throw rows;
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createAddinLinkRoutesFor({ withActor }, { enabled: true }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1`;
  const send = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, init);
  const student = (method: string, path = `/student/assignments/${WORK}/addin-link`) =>
    send(path, {
      method,
      headers: { cookie: COOKIE, ...(method === "GET" ? {} : { origin: ORIGIN }) },
    });
  const addin = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    send(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { calls, student, addin, send };
}

describe("student routes", () => {
  it("creates a pairing code, sends only its SHA-256 and shows the code once", async () => {
    const { calls, student } = await serve(() => [PENDING_ROW]);
    const response = await student("POST");
    expect(response.status).toBe(201);
    const body = (await response.json()) as { code: string; link: unknown };
    expect(body.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/u);
    expect(body.link).toEqual({
      linkId: LINK,
      state: "pending",
      source: null,
      codeExpiresAt: LATER.toISOString(),
      createdAt: AT.toISOString(),
      pairedAt: null,
      revokedAt: null,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.token).toBe(SESSION);
    expect(calls[0]!.values).toEqual([WORK, sha(body.code)]);
    expect(JSON.stringify(calls)).not.toContain(body.code);
  });

  it("tries a new code when the first collides with another pending one", async () => {
    let first = true;
    const { calls, student } = await serve(() => {
      if (first) {
        first = false;
        return failure("23505");
      }
      return [PENDING_ROW];
    });
    expect((await student("POST")).status).toBe(201);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.values[1]).not.toBe(calls[1]!.values[1]);
  });

  it.each([
    ["ZD401", 401, "unauthorized"],
    ["ZD403", 404, "not_found"],
    ["ZD409", 409, "conflict"],
  ])("maps %s on create to %i", async (code, status, error) => {
    const { student } = await serve(() => failure(code));
    const response = await student("POST");
    expect(response.status).toBe(status);
    expect(((await response.json()) as { error: string }).error).toBe(error);
  });

  it("answers someone else's or a malformed work as 404 without reaching the database", async () => {
    const { calls, student } = await serve(() => failure("ZD403"));
    expect((await student("GET")).status).toBe(404);
    expect((await student("GET", "/student/assignments/nije-uuid/addin-link")).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it("refuses a student route without a session, and a POST with a body", async () => {
    const { calls, send } = await serve(() => [PENDING_ROW]);
    const path = `/student/assignments/${WORK}/addin-link`;
    expect((await send(path)).status).toBe(401);
    const withBody = await send(path, {
      method: "POST",
      headers: { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" },
      body: "{}",
    });
    expect(withBody.status).toBe(413);
    // A cross-site page cannot start a link with the student's cookie.
    const crossSite = await send(path, {
      method: "POST",
      headers: { cookie: COOKIE, origin: "https://drugo.example.invalid" },
    });
    expect(crossSite.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("reads the live link and the records with their source, newest first", async () => {
    const { student } = await serve((sql) =>
      sql.includes("addin_link_current")
        ? [{ ...PENDING_ROW, state: "paired", source: "addin_libreoffice", pairedAt: AT }]
        : [
            {
              recordId: RECORD,
              linkId: LINK,
              kind: "paste",
              trigger: null,
              characters: 120,
              source: "addin_libreoffice",
              receivedAt: LATER,
              total: "7",
            },
          ],
    );
    const response = await student("GET");
    expect(response.headers.get("Ductura-Link-Guard")).toBe("1");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      link: expect.objectContaining({ state: "paired", source: "addin_libreoffice" }),
      records: [
        {
          recordId: RECORD,
          linkId: LINK,
          kind: "paste",
          trigger: null,
          characters: 120,
          source: "addin_libreoffice",
          receivedAt: LATER.toISOString(),
        },
      ],
      recordCount: 7,
    });
  });

  it("refuses a query on the reads", async () => {
    const { calls, send } = await serve(() => []);
    const response = await send(`/student/assignments/${WORK}/addin-link?all=1`, {
      headers: { cookie: COOKIE },
    });
    expect(response.status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("only advertises guarded disconnect on successful reads", async () => {
    const { student } = await serve(() => failure("ZD404"));
    const response = await student("GET");
    expect(response.status).toBe(404);
    expect(response.headers.has("Ductura-Link-Guard")).toBe(false);
  });

  it("checks the expected link of a disconnect against the changed row", async () => {
    const { send } = await serve(() => [{ ...PENDING_ROW, state: "revoked", revokedAt: LATER }]);
    const disconnect = (id: string) =>
      send(`/student/assignments/${WORK}/addin-link`, {
        method: "DELETE",
        headers: { cookie: COOKIE, origin: ORIGIN, "Ductura-Expected-Link-Id": id },
      });
    const stale = await disconnect("1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c02");
    expect(stale.status).toBe(404);
    expect(await stale.json()).toMatchObject({ code: "not_found" });
    const ok = await disconnect(LINK);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ link: { linkId: LINK, state: "revoked" } });
  });

  it("refuses empty, malformed and repeated expected link headers before the database", async () => {
    const { calls, send } = await serve(() => []);
    for (const values of [[""], [LINK + "x"], [LINK, LINK]]) {
      const headers = new Headers({ cookie: COOKIE, origin: ORIGIN });
      for (const value of values) headers.append("Ductura-Expected-Link-Id", value);
      const response = await send(`/student/assignments/${WORK}/addin-link`, {
        method: "DELETE",
        headers,
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "not_found" });
    }
    expect(calls).toHaveLength(0);
  });

  it("disconnects, and 404 when there is nothing live", async () => {
    const revoked = { ...PENDING_ROW, state: "revoked", revokedAt: LATER };
    let live = true;
    const { student } = await serve(() => {
      if (!live) return failure("ZD404");
      live = false;
      return [revoked];
    });
    const first = await student("DELETE");
    expect(first.status).toBe(200);
    expect(((await first.json()) as { link: { state: string } }).link.state).toBe("revoked");
    expect((await student("DELETE")).status).toBe(404);
  });

  it("reads a snapshot with its text and a paste without content", async () => {
    const row = {
      recordId: RECORD,
      linkId: LINK,
      trigger: "save",
      source: "addin_word",
      receivedAt: AT,
    };
    let kind = "snapshot";
    const { student } = await serve(() => [
      kind === "snapshot"
        ? { ...row, kind, characters: 16, body: "Izmišljeni tekst" }
        : { ...row, kind, trigger: null, characters: 9, body: null },
    ]);
    const path = `/student/assignments/${WORK}/addin-records/${RECORD}`;
    const snapshot = await student("GET", path);
    expect(snapshot.status).toBe(200);
    expect(((await snapshot.json()) as { text: string }).text).toBe("Izmišljeni tekst");
    kind = "paste";
    expect(((await (await student("GET", path)).json()) as { text: null }).text).toBeNull();
  });

  it("answers another student's record as 404", async () => {
    const { student } = await serve(() => failure("ZD404"));
    const response = await student("GET", `/student/assignments/${WORK}/addin-records/${RECORD}`);
    expect(response.status).toBe(404);
  });
});

describe("add-in routes", () => {
  const PAIRED = [{ linkId: LINK, source: "addin_word", assignmentId: WORK }];

  it("pairs without Origin or cookie and sends only hashes", async () => {
    const { calls, addin } = await serve(() => PAIRED);
    const response = await addin("/addin/pair", { code: "k7mp-2qxa", application: "word" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string };
    expect(body).toEqual({
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
      linkId: LINK,
      assignmentId: WORK,
      source: "addin_word",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.token).toBeNull();
    expect(calls[0]!.values).toEqual([sha("K7MP2QXA"), sha(body.token), "addin_word"]);
    expect(JSON.stringify(calls)).not.toContain(body.token);
  });

  it("ignores a session cookie on pairing: the call still has no actor", async () => {
    const { calls, addin } = await serve(() => PAIRED);
    await addin(
      "/addin/pair",
      { code: "K7MP2QXA", application: "libreoffice" },
      { cookie: COOKIE },
    );
    expect(calls[0]!.token).toBeNull();
  });

  it("answers an expired, used or unknown code as 404", async () => {
    const { addin } = await serve(() => failure("ZD404"));
    const response = await addin("/addin/pair", { code: "K7MP2QXA", application: "word" });
    expect(response.status).toBe(404);
  });

  it("answers a code that cannot be one as 404 without reaching the database", async () => {
    const { calls, addin } = await serve(() => PAIRED);
    for (const code of ["K7MP2QX", "K7MP2QX0", "ŠŠŠŠŠŠŠŠ", "K7MP2QXAB"]) {
      expect((await addin("/addin/pair", { code, application: "word" })).status).toBe(404);
    }
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["an extra field", { code: "K7MP2QXA", application: "word", documentName: "rad.docx" }],
    ["another program", { code: "K7MP2QXA", application: "pages" }],
    ["no application", { code: "K7MP2QXA" }],
  ])("refuses a pairing body with %s as 422", async (_, body) => {
    const { calls, addin } = await serve(() => PAIRED);
    expect((await addin("/addin/pair", body)).status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  const bearer = { authorization: `Bearer ${ADDIN_TOKEN}` };
  const ACCEPTED = [{ recordId: RECORD, source: "addin_word", receivedAt: AT }];

  it("receives a snapshot over the token's hash", async () => {
    const { calls, addin } = await serve(() => ACCEPTED);
    const response = await addin(
      "/addin/records",
      { kind: "snapshot", trigger: "save", text: "Izmišljeni tekst 😀" },
      bearer,
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      recordId: RECORD,
      source: "addin_word",
      receivedAt: AT.toISOString(),
    });
    expect(calls[0]!.token).toBeNull();
    expect(calls[0]!.values).toEqual([
      sha(ADDIN_TOKEN),
      "snapshot",
      "save",
      "Izmišljeni tekst 😀",
      null,
    ]);
  });

  it("receives a paste as its length only", async () => {
    const { calls, addin } = await serve(() => ACCEPTED);
    const response = await addin("/addin/records", { kind: "paste", characters: 120 }, bearer);
    expect(response.status).toBe(201);
    expect(calls[0]!.values).toEqual([sha(ADDIN_TOKEN), "paste", null, null, 120]);
  });

  it("ARH-S9b: passes the request key lower-cased; other content under it is 422", async () => {
    const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
    let answer: object[] | Error = ACCEPTED;
    const { calls, addin } = await serve(() => answer);
    const send = (requestKey: string) =>
      addin("/addin/records", { kind: "paste", characters: 120, requestKey }, bearer);
    expect((await send(KEY)).status).toBe(201);
    expect(calls[0]!.sql).toContain("app.addin_record_add_with_key(");
    expect(calls[0]!.values).toEqual([
      sha(ADDIN_TOKEN),
      KEY.toLowerCase(),
      "paste",
      null,
      null,
      120,
    ]);
    answer = failure("ZD409");
    expect((await send(KEY)).status).toBe(422);
    expect((await send("nije-uuid")).status).toBe(422);
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["no Authorization", {}],
    ["a malformed token", { authorization: "Bearer kratko" }],
    ["another scheme", { authorization: `Basic ${ADDIN_TOKEN}` }],
    ["only a session cookie", { cookie: COOKIE }],
  ])("refuses a record with %s as 401 without reaching the database", async (_, headers) => {
    const { calls, addin } = await serve(() => ACCEPTED);
    const response = await addin("/addin/records", { kind: "paste", characters: 3 }, headers);
    expect(response.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("refuses a revoked or unknown token as 401", async () => {
    const { addin } = await serve(() => failure("ZD401"));
    const response = await addin("/addin/records", { kind: "paste", characters: 3 }, bearer);
    expect(response.status).toBe(401);
  });

  it("maps a second snapshot within ten seconds to 429 too_many_attempts", async () => {
    const { addin } = await serve(() => failure("ZD429"));
    const response = await addin(
      "/addin/records",
      { kind: "snapshot", trigger: "interval", text: "x" },
      bearer,
    );
    expect(response.status).toBe(429);
    expect(((await response.json()) as { error: string }).error).toBe("too_many_attempts");
  });

  it.each([
    ["keystrokes", { kind: "paste", characters: 3, keys: ["a", "b", "c"] }],
    ["the content of the clipboard", { kind: "paste", characters: 3, text: "tuđi tekst" }],
    ["another document", { kind: "snapshot", trigger: "save", text: "x", documentName: "b.docx" }],
    ["the screen", { kind: "screenshot", image: "AAAA" }],
    ["the camera", { kind: "camera", frame: "AAAA" }],
    ["other programs", { kind: "programs", names: ["preglednik"] }],
    ["a paste of nothing", { kind: "paste", characters: 0 }],
    ["a snapshot without a trigger", { kind: "snapshot", text: "x" }],
    ["a lone surrogate", { kind: "snapshot", trigger: "save", text: "a\ud800b" }],
    ["a NUL", { kind: "snapshot", trigger: "save", text: "a\u0000b" }],
  ])("refuses a record carrying %s as 422 before the database", async (_, body) => {
    const { calls, addin } = await serve(() => ACCEPTED);
    const response = await addin("/addin/records", body, bearer);
    expect(response.status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("refuses a record that is not JSON", async () => {
    const { addin } = await serve(() => ACCEPTED);
    expect((await addin("/addin/records", "{", bearer)).status).toBe(400);
    expect(
      (
        await addin("/addin/records", "x", {
          ...bearer,
          "content-type": "text/plain",
        })
      ).status,
    ).toBe(415);
  });

  it("answers a throw of the database as 503", async () => {
    const { addin } = await serve(() => new Error("connection lost"));
    const response = await addin("/addin/records", { kind: "paste", characters: 3 }, bearer);
    expect(response.status).toBe(503);
  });
});

describe("off in production", () => {
  it("answers every route as for nothing that exists and never reaches the database", async () => {
    const touched = vi.fn();
    const withActor: WithActor = () => {
      touched();
      throw new Error("must not be called");
    };
    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createAddinLinkRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${running.port}/api/v1`;
    const json = { "content-type": "application/json" };
    const answers = await Promise.all([
      fetch(`${base}/student/assignments/${WORK}/addin-link`, { headers: { cookie: COOKIE } }),
      fetch(`${base}/student/assignments/${WORK}/addin-link`, {
        method: "POST",
        headers: { cookie: COOKIE, origin: ORIGIN },
      }),
      fetch(`${base}/addin/pair`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ code: "K7MP2QXA", application: "word" }),
      }),
      fetch(`${base}/addin/records`, {
        method: "POST",
        headers: { ...json, authorization: `Bearer ${ADDIN_TOKEN}` },
        body: JSON.stringify({ kind: "paste", characters: 3 }),
      }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404, 401]);
    expect(touched).not.toHaveBeenCalled();
  });
});

describe("rules", () => {
  it("normalises a typed code and refuses what cannot be one", () => {
    expect(normalizePairingCode(" k7mp-2qxa ")).toBe("K7MP2QXA");
    expect(normalizePairingCode("K7MP 2QXA")).toBe("K7MP2QXA");
    expect(normalizePairingCode("K7MP2QX1")).toBeNull();
    expect(normalizePairingCode("")).toBeNull();
  });

  it("makes codes of the alphabet only", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(normalizePairingCode(newPairingCode())).not.toBeNull();
    }
  });

  it("reads exactly one bearer token", () => {
    const of = (authorization?: string[]) =>
      bearerTokenOf({
        headersDistinct: authorization === undefined ? {} : { authorization },
      } as never);
    expect(of([`Bearer ${ADDIN_TOKEN}`])).toBe(ADDIN_TOKEN);
    expect(of([`Bearer ${ADDIN_TOKEN}`, `Bearer ${ADDIN_TOKEN}`])).toBeUndefined();
    expect(of([`bearer ${ADDIN_TOKEN}`])).toBeUndefined();
    expect(of()).toBeUndefined();
  });

  it("stores a snapshot only when PostgreSQL can hold it", () => {
    expect(isStorableSnapshot("")).toBe(true);
    expect(isStorableSnapshot("😀".repeat(1_000_000))).toBe(true);
    expect(isStorableSnapshot("a".repeat(1_000_001))).toBe(false);
    expect(isStorableSnapshot("\udc00")).toBe(false);
  });

  it("is on only in local, CI and staging builds", () => {
    expect(addinReceptionMounted({ local: true, staging: false })).toBe(true);
    expect(addinReceptionMounted({ local: false, staging: true })).toBe(true);
    expect(addinReceptionMounted({ local: false, staging: false })).toBe(false);
  });
});
