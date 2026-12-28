import * as fc from "fast-check";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { noticeFingerprint } from "../domain/notice/fingerprint.ts";

import { SESSION_COOKIE_NAME } from "../session/session-token.ts";
import type { ActorTransaction, WithActor } from "../database/with-actor.ts";
import { createAssignmentPostHandler } from "./assignment-route.ts";
import { createAssignmentResponse, parseAssignmentInput } from "./create-assignment.ts";

type QueryRow = Record<string, unknown>;

const ORIGIN = "https://ductus.example";
const COURSE = "00000000-0000-4000-8000-000000000010";
const REQUEST_ID = "00000000-0000-4000-8000-000000000020";
const ASSIGNMENT_ID = "00000000-0000-4000-8000-000000000030";
const INPUT = {
  title: "Esej o izmišljenoj temi",
  instructions: "Upute za izmišljeni zadatak.",
  workType: "essay",
  opensAt: "2026-11-02T08:00:00+01:00",
  dueAt: "2026-12-01T23:59:00+01:00",
  aiPolicy: "partially_allowed",
  aiPurposes: ["proofreading"],
  evidenceProfile: "basic",
  importAllowed: false,
};

function request(body: string, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/api/institution/courses/${COURSE}/assignments`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      "idempotency-key": REQUEST_ID,
      ...headers,
    },
    body,
  });
}

function routedRequest(
  body: NonNullable<RequestInit["body"]>,
  headers: Record<string, string> = {},
): NextRequest {
  const url = `https://attacker.example/api/institution/courses/${COURSE}/assignments`;
  const requestHeaders = new Headers({
    origin: ORIGIN,
    "content-type": "application/json",
    "idempotency-key": REQUEST_ID,
    host: new URL(url).host,
    ...headers,
  });
  const requestValue = new NextRequest(url, {
    method: "POST",
    headers: requestHeaders,
    body,
    duplex: "half",
  } as unknown as ConstructorParameters<typeof NextRequest>[1]);
  requestValue.cookies.set(SESSION_COOKIE_NAME, "cookie-session-token");
  return requestValue;
}

function assignmentPost(withActor: WithActor) {
  return createAssignmentPostHandler({
    withActor,
    getRedirectUri: () => `${ORIGIN}/api/auth/callback`,
  });
}

function dependencies(responseId = ASSIGNMENT_ID, rejection?: { code: string; message: string }) {
  const calls: Array<[string | null | undefined]> = [];
  const queries: Array<{ sql: string; values?: readonly unknown[] | undefined }> = [];
  const withActor = Object.assign(
    async <T>(
      token: string | null | undefined,
      fn: (tx: ActorTransaction) => Promise<T>,
    ): Promise<T> => {
      calls.push([token]);
      if (rejection) throw rejection;
      const tx: ActorTransaction = {
        query: async <Row extends QueryRow = QueryRow>(
          sql: string,
          values?: readonly unknown[],
        ) => {
          queries.push({ sql, values });
          return { rows: [{ id: responseId } as unknown as Row], rowCount: 1 };
        },
      };
      return fn(tx);
    },
    { calls, queries },
  );
  return withActor as WithActor & typeof withActor;
}

async function send(
  body: string,
  withActor = dependencies(),
  requestValue = request(body),
  token: string | null = "session-token",
) {
  return createAssignmentResponse(requestValue, token, withActor, ORIGIN, COURSE);
}

describe("createAssignmentResponse", () => {
  it("calls the authenticated RPC with the cookie token and idempotency key", async () => {
    const withActor = dependencies();
    const response = await send(JSON.stringify(INPUT), withActor);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: ASSIGNMENT_ID });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(withActor.calls).toHaveLength(1);
    const [token] = withActor.calls[0]!;
    expect(token).toBe("session-token");
    expect(withActor.queries).toHaveLength(1);
    expect(withActor.queries[0]!.sql).toMatch(/\$1::uuid,\s*\$2::uuid,\s*\$3::text/);
    expect(withActor.queries[0]!.sql).toContain("$11::boolean");
    expect(withActor.queries[0]!.sql).not.toContain(INPUT.title);
    expect(withActor.queries[0]!.values).toEqual([
      COURSE,
      REQUEST_ID,
      INPUT.title,
      INPUT.instructions,
      INPUT.workType,
      INPUT.opensAt,
      INPUT.dueAt,
      INPUT.aiPolicy,
      INPUT.aiPurposes,
      INPUT.evidenceProfile,
      INPUT.importAllowed,
      null,
      null,
    ]);
    expect(withActor.queries[0]!.sql).toContain("$12::integer, $13::integer");
  });

  it.each([
    [{ wordMin: 2000, wordMax: 2500 }, 2000, 2500],
    [{ wordMin: null, wordMax: null }, null, null],
    [{ wordMin: 1500 }, 1500, null],
    [{ wordMax: 1_000_000 }, null, 1_000_000],
    [{ wordMin: 1, wordMax: 1 }, 1, 1],
  ] as const)(
    "passes the word range %j to the RPC in the last two places (DAN-229)",
    async (range, min, max) => {
      const withActor = dependencies();
      const response = await send(JSON.stringify({ ...INPUT, ...range }), withActor);
      expect(response.status).toBe(201);
      expect(withActor.queries[0]!.values?.slice(11)).toEqual([min, max]);
    },
  );

  it.each([
    { wordMin: 0 },
    { wordMax: -1 },
    { wordMax: 1_000_001 },
    { wordMin: 2500, wordMax: 2000 },
    { wordMin: 1.5 },
    { wordMin: "2000" },
    { wordMax: true },
    { wordMin: [2000] },
    { wordMin: 1e21 },
  ])("refuses the word range %j with 422 before the database (DAN-229)", async (range) => {
    const withActor = dependencies();
    const response = await send(JSON.stringify({ ...INPUT, ...range }), withActor);
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({ error: "invalid_input" });
    expect(withActor.calls).toHaveLength(0);
  });

  it("refuses a cross-origin request before reading its body or opening a transaction", async () => {
    const withActor = dependencies();
    const foreign = request(JSON.stringify(INPUT), { origin: "https://evil.example" });
    const response = await send(JSON.stringify(INPUT), withActor, foreign);
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(foreign.bodyUsed).toBe(false);
    expect(withActor.calls).toHaveLength(0);
  });

  it("requires a UUID request key and JSON content type", async () => {
    for (const [headers, status, error] of [
      [{ "idempotency-key": "not-a-uuid" }, 400, "invalid_idempotency_key"],
      [{ "content-type": "text/plain" }, 415, "unsupported_media_type"],
    ] as const) {
      const withActor = dependencies();
      const response = await send(
        JSON.stringify(INPUT),
        withActor,
        request(JSON.stringify(INPUT), headers),
      );
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toEqual({ error });
      expect(withActor.calls).toHaveLength(0);
    }

    const withActor = dependencies();
    const missingKeyRequest = request(JSON.stringify(INPUT));
    missingKeyRequest.headers.delete("idempotency-key");
    const missingKeyResponse = await send(JSON.stringify(INPUT), withActor, missingKeyRequest);
    expect(missingKeyResponse.status).toBe(400);
    await expect(missingKeyResponse.json()).resolves.toEqual({ error: "invalid_idempotency_key" });
    expect(withActor.calls).toHaveLength(0);

    const noContentTypeActor = dependencies();
    const noContentTypeRequest = request(JSON.stringify(INPUT));
    noContentTypeRequest.headers.delete("content-type");
    const noContentTypeResponse = await send(
      JSON.stringify(INPUT),
      noContentTypeActor,
      noContentTypeRequest,
    );
    expect(noContentTypeResponse.status).toBe(415);
    await expect(noContentTypeResponse.json()).resolves.toEqual({
      error: "unsupported_media_type",
    });
    expect(noContentTypeActor.calls).toHaveLength(0);
  });

  it.each([
    "not-json",
    JSON.stringify({ ...INPUT, unexpected: true }),
    JSON.stringify({ ...INPUT, opensAt: "2026-11-02T08:00:00" }),
    JSON.stringify({ ...INPUT, dueAt: "2026-02-30T08:00:00Z" }),
    JSON.stringify({ ...INPUT, title: "naslov\u0000s NUL-om" }),
    JSON.stringify({ ...INPUT, instructions: "upute\u0000s NUL-om" }),
    JSON.stringify({ ...INPUT, aiPurposes: ["proofreading", "proofreading"] }),
    JSON.stringify({ ...INPUT, aiPolicy: "prohibited" }),
  ])("refuses malformed or non-contract input without calling the database", async (body) => {
    const withActor = dependencies();
    const response = await send(body, withActor);
    expect(response.status).toBe(body === "not-json" ? 400 : 422);
    expect(withActor.calls).toHaveLength(0);
  });

  it("rejects invalid UTF-8 instead of replacing bytes during JSON parsing", async () => {
    const withActor = dependencies();
    const raw = new Uint8Array([0xff, 0xfe]);
    const bodyRequest = new Request(`${ORIGIN}/api`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        "idempotency-key": REQUEST_ID,
      },
      body: raw,
    });
    const response = await send("", withActor, bodyRequest);
    expect(response.status).toBe(400);
    expect(withActor.calls).toHaveLength(0);
  });

  it("bounds the whole request before parsing", async () => {
    const withActor = dependencies();
    const response = await send(
      JSON.stringify({ ...INPUT, instructions: "x".repeat(91_000) }),
      withActor,
    );
    expect(response.status).toBe(413);
    expect(withActor.calls).toHaveLength(0);
  });

  it.each([
    ["ZD401", 401, "unauthenticated"],
    ["ZD403", 403, "forbidden"],
    ["ZD409", 409, "idempotency_conflict"],
    ["ZD422", 422, "invalid_input"],
    ["XX001", 503, "assignment_unavailable"],
  ] as const)("maps database code %s without exposing its message", async (code, status, error) => {
    const withActor = dependencies(ASSIGNMENT_ID, { code, message: "sensitive input" });
    const response = await send(JSON.stringify(INPUT), withActor);
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ error });
  });

  it("rejects a malformed path identifier before opening a transaction", async () => {
    const withActor = dependencies();
    const response = await createAssignmentResponse(
      request(JSON.stringify(INPUT)),
      "token",
      withActor,
      ORIGIN,
      "../not-a-uuid",
    );
    expect(response.status).toBe(400);
    expect(withActor.calls).toHaveLength(0);
  });

  it("uses the session cookie and configured OIDC origin instead of Host", async () => {
    const withActor = dependencies();
    const response = await assignmentPost(withActor)(
      routedRequest(JSON.stringify(INPUT), { host: "attacker.example" }),
      { params: Promise.resolve({ courseId: COURSE }) },
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(withActor.calls).toEqual([["cookie-session-token"]]);

    const spoofedActor = dependencies();
    const spoofedOrigin = routedRequest(JSON.stringify(INPUT), {
      host: "attacker.example",
      origin: "https://attacker.example",
    });
    const denied = await assignmentPost(spoofedActor)(spoofedOrigin, {
      params: Promise.resolve({ courseId: COURSE }),
    });
    expect(denied.status).toBe(403);
    expect(denied.headers.get("cache-control")).toBe("no-store");
    expect(spoofedActor.calls).toHaveLength(0);
  });

  it("rejects cross-site Fetch Metadata at the HTTP boundary before opening a transaction", async () => {
    const withActor = dependencies();
    const requestValue = routedRequest(JSON.stringify(INPUT), { "sec-fetch-site": "cross-site" });
    const response = await assignmentPost(withActor)(requestValue, {
      params: Promise.resolve({ courseId: COURSE }),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(requestValue.bodyUsed).toBe(false);
    expect(withActor.calls).toHaveLength(0);
  });

  it("times out a slow request body at the HTTP boundary without opening a transaction", async () => {
    vi.useFakeTimers();
    const withActor = dependencies();
    const streamState = { cancelled: false };
    const slowBody = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {});
      },
      cancel() {
        streamState.cancelled = true;
      },
    });
    try {
      const responsePromise = assignmentPost(withActor)(routedRequest(slowBody), {
        params: Promise.resolve({ courseId: COURSE }),
      });
      await vi.advanceTimersByTimeAsync(10_000);
      const response = await responsePromise;
      expect(response.status).toBe(408);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await expect(response.json()).resolves.toEqual({ error: "body_timeout" });
      expect(streamState.cancelled).toBe(true);
      expect(withActor.calls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

// DAN-306, review c.6632344287 and QA c.6632559838: the supported years are
// 1000 to 9999 after conversion to UTC, as institution.is_assignment_content
// holds them (db/tests/105-notice-fingerprint.sql, section 12). An offset
// that moves the instant out of that range is refused, one that keeps it in
// is accepted; the notice fingerprint then writes the same year as SQL.
describe("the supported years of an assignment instant (DAN-306)", () => {
  const INSTANTS: ReadonlyArray<readonly [string, boolean, string]> = [
    ["2026-11-02T08:00:00Z", true, "Z inside the range"],
    ["0001-01-01T00:00:00+14:00", false, "a positive offset into UTC year 0"],
    ["0001-01-01T00:00:00+01:00", false, "a positive offset into UTC year 0"],
    ["1000-01-01T00:00:00+01:00", false, "a positive offset into UTC year 999"],
    ["9999-12-31T23:00:00-01:00", false, "a negative offset into UTC year 10000"],
    ["1000-01-01T00:00:00-01:00", true, "an offset that stays at the lower edge"],
    ["0999-12-31T23:00:00-01:00", true, "a local year 999 that is UTC year 1000"],
    ["1000-01-01T00:00:00Z", true, "the first supported instant"],
    ["9999-12-31T23:59:59.999Z", true, "the last supported millisecond"],
    ["9999-12-31T23:00:00+14:00", true, "an offset that stays at the upper edge"],
    ["0999-12-31T23:59:59.999999Z", false, "the last microsecond before the range"],
    ["1000-01-01T00:00:00.000001Z", true, "the first microsecond of the range"],
    ["0000-01-01T00:00:00Z", false, "year 0000"],
    ["0500-06-01T00:00:00Z", false, "a year below 1000"],
    ["2026-11-02T08:00:00", false, "no zone"],
    ["2026-02-30T08:00:00Z", false, "a day that does not exist"],
  ];

  it.each(INSTANTS)("%s: accepted %s (%s)", (instant, accepted) => {
    expect(parseAssignmentInput({ ...INPUT, opensAt: instant }) !== null).toBe(accepted);
    expect(parseAssignmentInput({ ...INPUT, dueAt: instant }) !== null).toBe(accepted);
  });

  it("accepts an instant if and only if its UTC year is 1000 to 9999, and then has a fingerprint", async () => {
    const low = new Date(0);
    low.setUTCFullYear(1, 0, 1);
    const high = new Date(0);
    high.setUTCFullYear(10000, 0, 2);
    const offsets = fc.oneof(
      fc.integer({ min: -(13 * 60 + 59), max: 13 * 60 + 59 }),
      fc.constantFrom(14 * 60, -14 * 60),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: low.getTime() - 86_400_000, max: high.getTime() }),
        offsets,
        async (ms, offset) => {
          const local = new Date(ms + offset * 60_000);
          const year = local.getUTCFullYear();
          fc.pre(year >= 1 && year <= 9999);
          const sign = offset < 0 ? "-" : "+";
          const zone = `${sign}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
          const instant = `${local.toISOString().slice(0, 23)}${zone}`;
          const utcYear = new Date(ms).getUTCFullYear();
          const supported = utcYear >= 1000 && utcYear <= 9999;
          expect(parseAssignmentInput({ ...INPUT, opensAt: instant }) !== null).toBe(supported);
          if (supported) {
            await expect(
              noticeFingerprint({
                templateVersion: 1,
                title: INPUT.title,
                instructions: INPUT.instructions,
                workType: INPUT.workType,
                opensAt: new Date(Date.parse(instant)).toISOString(),
                dueAt: "2026-12-01T22:59:00.000Z",
                aiPolicy: INPUT.aiPolicy,
                aiPurposes: INPUT.aiPurposes,
                evidenceProfile: INPUT.evidenceProfile,
                wordMin: null,
                wordMax: null,
              }),
            ).resolves.toMatch(/^[0-9a-f]{64}$/);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
