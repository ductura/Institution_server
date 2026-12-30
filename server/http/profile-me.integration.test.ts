// GET /api/v1/me (contract Ductus#2028 c.6993786629 §3.3) on a real server
// with the real pipeline, over a fake reader: every vector of the contract,
// cookie included, and no read without a well-formed session cookie. All
// values are invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { MyAccount, MyAccountResult } from "../database/index.ts";
import { accountSessionTag, principalScope, sessionTag } from "../session/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { createMeRoute, createMeStandingReader, type MeStanding } from "./profile-me.ts";
import { type Running, startServer } from "./start.ts";

type Vector = {
  name: string;
  request: { headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(new URL("../contracts/vectors/profile.me.get.json", import.meta.url), "utf8"),
  ) as { vectors: Vector[] }
).vectors;
const vector = (name: string) => VECTORS.find((v) => v.name === name)!;

// Invented internal ids behind the success vectors: their journalScope is
// principalScope of these, so the vectors pin the derivation.
const INSTITUTION = "00000000-0000-4000-8000-0000000000f1";
const PERSON: Record<string, string> = {
  student: "00000000-0000-4000-8000-0000000000a1",
  "teacher-without-name": "00000000-0000-4000-8000-0000000000b2",
  // SRV-MENTOR-PRAVO: the same student, not in a last year.
  "student-not-eligible": "00000000-0000-4000-8000-0000000000a1",
  // ARH-B1b: a person with no role reads an empty list, not the default student.
  "unconfirmed-without-role": "00000000-0000-4000-8000-0000000000d4",
};
const SUCCESS = Object.keys(PERSON);
const DERIVED = new Set([
  "journalScope",
  "sessionTag",
  "mentorshipEligible",
  "operator",
  "appAdmin",
]);
const signedIn = (v: Vector, userId: string, institutionId = INSTITUTION): MyAccountResult => {
  const account = Object.fromEntries(
    Object.entries(v.response.body).filter(([key]) => !DERIVED.has(key)),
  );
  return { ok: true, value: account as MyAccount, userId, institutionId };
};

let server: Running | undefined;
const reads: string[] = [];
let answer: () => Promise<MyAccountResult>;
// SRV-MENTOR-PRAVO: app.actor_mentorship_eligible() of the session, true unless a test says otherwise.
const eligibleReads: string[] = [];
let eligible: () => Promise<boolean> = async () => true;
// ARH-B1b: the operator list and app.my_app_admin() of the session, neither unless a test says otherwise.
const standingReads: string[] = [];
let standing: () => Promise<MeStanding> = async () => ({ operator: false, appAdmin: false });

async function start(next: () => Promise<MyAccountResult>) {
  answer = next;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [
      createMeRoute(
        async (token) => {
          reads.push(token);
          return answer();
        },
        async (token) => {
          eligibleReads.push(token);
          return eligible();
        },
        async (token) => {
          standingReads.push(token);
          return standing();
        },
        async () => "ab".repeat(32),
      ),
    ],
  });
}
afterEach(async () => {
  reads.length = 0;
  eligibleReads.length = 0;
  eligible = async () => true;
  standingReads.length = 0;
  standing = async () => ({ operator: false, appAdmin: false });
  vi.restoreAllMocks();
  await server?.close();
  server = undefined;
});

let responseKey: string | string[] | undefined;
function get(headers: Record<string, string> = {}): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: server!.port, method: "GET", path: "/api/v1/me", headers },
      (res) => {
        responseKey = res.headers["ductus-journal-key"];
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}
const tokenOf = (v: Vector) => v.request.headers!.cookie!.slice("__Host-ductus_session=".length);
const withoutRequestId = (body: unknown) =>
  Object.fromEntries(
    Object.entries(body as Record<string, unknown>).filter(([k]) => k !== "requestId"),
  );

describe("GET /api/v1/me", () => {
  it("issues the local draft key only to a same-origin, authenticated opt-in", async () => {
    const v = vector("student");
    await start(async () => signedIn(v, PERSON.student!));
    const headers = { ...v.request.headers, "sec-fetch-site": "same-origin" };
    await get(headers);
    expect(responseKey).toBeUndefined();
    const ask = { ...headers, "ductus-journal-key": "1" };
    expect((await get(ask)).status).toBe(200);
    expect(responseKey).toBe("ab".repeat(32));
    expect((await get({ ...ask, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(responseKey).toBeUndefined();
    answer = async () => ({ ok: false, reason: "unauthenticated" });
    expect((await get(ask)).status).toBe(401);
    expect(responseKey).toBeUndefined();
  });

  it("every success vector is answered here", () => {
    expect(
      VECTORS.filter((v) => v.response.status === 200)
        .map((v) => v.name)
        .sort(),
    ).toEqual([...SUCCESS].sort());
  });

  it.each(SUCCESS)("answers the %s vector", async (name) => {
    const v = vector(name);
    eligible = async () => v.response.body.mentorshipEligible as boolean;
    standing = async () => ({
      operator: v.response.body.operator as boolean,
      appAdmin: v.response.body.appAdmin as boolean,
    });
    await start(async () => signedIn(v, PERSON[name]!));
    const got = await get(v.request.headers);
    expect(got).toEqual({ status: 200, body: v.response.body });
    expect(eligibleReads).toEqual([tokenOf(v)]);
    expect(standingReads).toEqual([tokenOf(v)]);
    expect(v.response.body.journalScope).toBe(principalScope(PERSON[name]!, INSTITUTION));
    expect(v.response.body.sessionTag).toBe(accountSessionTag(tokenOf(v)));
    expect(reads).toEqual([tokenOf(v)]);
  });

  it("SRV-MENTOR-PRAVO: no eligibility read without a session, and a failed one is 503", async () => {
    const v = vector("student");
    await start(async () => ({ ok: false, reason: "unauthenticated" }));
    expect((await get(v.request.headers)).status).toBe(401);
    expect(eligibleReads).toEqual([]);
    await server?.close();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    eligible = async () => {
      throw new Error("connection lost");
    };
    await start(async () => signedIn(v, PERSON.student!));
    expect((await get(v.request.headers)).status).toBe(503);
  });

  it.each([
    ["ZD401", "unauthorized", 401],
    ["08006", "unavailable", 503],
    ["XX000", "unavailable", 503],
  ] as const)("maps eligibility failure %s to %s", async (code, problem, status) => {
    const v = vector("student");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    eligible = async () => {
      throw Object.assign(new Error("synthetic database failure"), { code });
    };
    await start(async () => signedIn(v, PERSON.student!));

    const got = await get(v.request.headers);
    expect([got.status, withoutRequestId(got.body)]).toEqual([
      status,
      vector(problem).response.body,
    ]);
    expect(reads).toEqual([tokenOf(v)]);
    expect(eligibleReads).toEqual([tokenOf(v)]);
    expect(logged).toHaveBeenCalledTimes(status === 401 ? 0 : 1);
  });

  it("ARH-B1b: the vector without a role reads an empty list, not the default student", () => {
    expect(vector("unconfirmed-without-role").response.body.roles).toEqual([]);
  });

  it.each([
    ["ZD401", "unauthorized", 401],
    ["08006", "unavailable", 503],
  ] as const)("ARH-B1b: maps standing failure %s to %s", async (code, problem, status) => {
    const v = vector("student");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    standing = async () => {
      throw Object.assign(new Error("synthetic database failure"), { code });
    };
    await start(async () => signedIn(v, PERSON.student!));
    const got = await get(v.request.headers);
    expect([got.status, withoutRequestId(got.body)]).toEqual([
      status,
      vector(problem).response.body,
    ]);
    expect(standingReads).toEqual([tokenOf(v)]);
    expect(logged).toHaveBeenCalledTimes(status === 401 ? 0 : 1);
  });

  it("ARH-B1b: no standing read without a session", async () => {
    await start(async () => ({ ok: false, reason: "unauthenticated" }));
    expect((await get(vector("student").request.headers)).status).toBe(401);
    expect(standingReads).toEqual([]);
  });

  it("journalScope is 64 lowercase hex and names no internal id", async () => {
    const v = vector("student");
    await start(async () => signedIn(v, PERSON.student!));
    const got = await get(v.request.headers);
    const body = got.body as Record<string, unknown>;
    expect(body.journalScope).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(body)).not.toContain(PERSON.student);
    expect(JSON.stringify(body)).not.toContain(INSTITUTION);
  });

  it("the same person has the same journalScope in another session", async () => {
    const v = vector("student");
    await start(async () => signedIn(v, PERSON.student!));
    const first = await get(v.request.headers);
    const second = await get({ cookie: `__Host-ductus_session=${"d".repeat(43)}` });
    expect(second.status).toBe(200);
    expect((second.body as Record<string, unknown>).journalScope).toBe(
      (first.body as Record<string, unknown>).journalScope,
    );
    expect(reads).toEqual([tokenOf(v), "d".repeat(43)]);
  });

  it("two people, or one id in two institutions, have different journalScopes", async () => {
    const v = vector("student");
    const other = "00000000-0000-4000-8000-0000000000c3";
    const scopes: unknown[] = [];
    for (const [userId, institutionId] of [
      [PERSON.student!, INSTITUTION],
      [other, INSTITUTION],
      [PERSON.student!, "00000000-0000-4000-8000-0000000000f2"],
    ] as const) {
      await start(async () => signedIn(v, userId, institutionId));
      scopes.push(((await get(v.request.headers)).body as Record<string, unknown>).journalScope);
      await server?.close();
      server = undefined;
    }
    expect(new Set(scopes).size).toBe(3);
  });

  it("sessionTag is 64 lowercase hex and names no session value", async () => {
    const v = vector("student");
    await start(async () => signedIn(v, PERSON.student!));
    const got = await get(v.request.headers);
    const body = got.body as Record<string, unknown>;
    expect(body.sessionTag).toMatch(/^[0-9a-f]{64}$/);
    expect(body.sessionTag).not.toBe(body.journalScope);
    const text = JSON.stringify(body);
    for (const secret of [tokenOf(v), PERSON.student!, INSTITUTION]) {
      expect(text).not.toContain(secret);
    }
    // Neither the database's token digest nor the ended mark's tag.
    const digest = createHash("sha256").update(tokenOf(v), "utf8").digest("hex");
    expect(body.sessionTag).not.toBe(digest);
    expect(body.sessionTag).not.toBe(sessionTag(tokenOf(v)));
  });

  it("the same session has the same sessionTag on every read", async () => {
    const v = vector("student");
    await start(async () => signedIn(v, PERSON.student!));
    const first = await get(v.request.headers);
    const second = await get(v.request.headers);
    expect((second.body as Record<string, unknown>).sessionTag).toBe(
      (first.body as Record<string, unknown>).sessionTag,
    );
  });

  it("a new login of the same person has another sessionTag", async () => {
    const v = vector("student");
    await start(async () => signedIn(v, PERSON.student!));
    const first = (await get(v.request.headers)).body as Record<string, unknown>;
    const again = (await get({ cookie: `__Host-ductus_session=${"e".repeat(43)}` })).body as Record<
      string,
      unknown
    >;
    expect(again.journalScope).toBe(first.journalScope);
    expect(again.sessionTag).not.toBe(first.sessionTag);
  });

  it("two people signed in at once have different sessionTags", async () => {
    const student = vector("student");
    const teacher = vector("teacher-without-name");
    await start(async () => signedIn(student, PERSON.student!));
    const a = (await get(student.request.headers)).body as Record<string, unknown>;
    answer = async () => signedIn(teacher, PERSON["teacher-without-name"]!);
    const b = (await get(teacher.request.headers)).body as Record<string, unknown>;
    expect(a.sessionTag).not.toBe(b.sessionTag);
  });

  it("401 sends no sessionTag", async () => {
    await start(async () => ({ ok: false, reason: "unauthenticated" }));
    const got = await get(vector("student").request.headers);
    expect(got.status).toBe(401);
    expect(got.body).not.toHaveProperty("sessionTag");
  });

  it("401 without a cookie, before any read", async () => {
    await start(async () => ({ ok: false, reason: "unauthenticated" }));
    const got = await get();
    expect([got.status, withoutRequestId(got.body)]).toEqual([
      401,
      vector("unauthorized").response.body,
    ]);
    expect(reads).toEqual([]);
  });

  it("401 when the database finds no live session behind the cookie", async () => {
    const v = vector("student");
    await start(async () => ({ ok: false, reason: "unauthenticated" }));
    const got = await get(v.request.headers);
    expect(got.status).toBe(401);
    expect(reads).toEqual([tokenOf(v)]);
  });

  it("403 for a cross-site request, before any read", async () => {
    const v = vector("forbidden");
    await start(async () => ({ ok: false, reason: "unauthenticated" }));
    const got = await get(v.request.headers);
    expect([got.status, withoutRequestId(got.body)]).toEqual([403, v.response.body]);
    expect(reads).toEqual([]);
  });

  it("503 when the read fails", async () => {
    const v = vector("unavailable");
    vi.spyOn(console, "error").mockImplementation(() => {});
    await start(async () => {
      throw new Error("down");
    });
    const got = await get(v.request.headers);
    expect([got.status, withoutRequestId(got.body)]).toEqual([503, v.response.body]);
  });
});

describe("createMeStandingReader", () => {
  const since = "2026-12-01T00:00:00.000Z";
  const read = (operator: string, admin: { ok: boolean; reason?: string; since?: string }) =>
    createMeStandingReader(
      async () => operator,
      async () => admin,
    )("t");

  it.each([
    ["confirmed", true],
    ["unconfirmed", true],
    ["not_listed", false],
  ] as const)("operator list state %s reads operator %s", async (state, operator) => {
    expect(await read(state, { ok: false, reason: "forbidden" })).toEqual({
      operator,
      appAdmin: false,
    });
  });

  it("app.my_app_admin() reads appAdmin", async () => {
    expect(await read("not_listed", { ok: true, since })).toEqual({
      operator: false,
      appAdmin: true,
    });
  });

  it("an ended session is ZD401 from either reader", async () => {
    await expect(read("unauthenticated", { ok: true, since })).rejects.toMatchObject({
      code: "ZD401",
    });
    await expect(read("confirmed", { ok: false, reason: "unauthenticated" })).rejects.toMatchObject(
      { code: "ZD401" },
    );
  });

  it("an unavailable operator list is a failure, never false", async () => {
    const got = read("unavailable", { ok: true, since });
    await expect(got).rejects.toThrow();
    await expect(got).rejects.not.toMatchObject({ code: "ZD401" });
  });
});
