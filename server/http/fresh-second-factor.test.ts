// OC-85: the check of a confirmation at most 15 minutes old around each
// sensitive action, over a fake reader, served by a real HTTP server. The age
// itself is decided in the database (db/main/tests/586-fresh-second-factor.sql,
// tests/db/fresh-second-factor.integration.test.ts).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FRESH_SECOND_FACTOR_ROUTE_IDS,
  ROUTES,
  secondFactorReasonKey,
  type RouteContract,
} from "../contracts/index.ts";
import type { FreshSecondFactorReader } from "../database/index.ts";
import { sessionTag } from "../session/index.ts";

import { withFreshSecondFactor } from "./fresh-second-factor.ts";
import type { Route } from "./router.ts";

// An invented 43-character token only.
const TOKEN = "izmisljeni_token_sesije_0123456789abcdefghi";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const SENSITIVE = [...FRESH_SECOND_FACTOR_ROUTE_IDS];
const contractOf = (id: string): RouteContract => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(id);
  return found;
};
const route = (id: string, handle: Route["handle"] = async () => undefined): Route => ({
  contract: contractOf(id),
  handle,
});

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
  vi.restoreAllMocks();
});

/** One sensitive route behind the check and a real server; the handler answers 201. */
async function serve(id: string, reader: FreshSecondFactorReader) {
  const handler = vi.fn<Route["handle"]>(async (_request, response) => {
    response.statusCode = 201;
    response.end("{}");
  });
  const read = vi.fn(reader);
  const [wrapped] = withFreshSecondFactor([route(id, handler)], read);
  const server = createServer((request, response) => {
    wrapped!.handle(request, response).catch(() => {
      response.statusCode = 500;
      response.end();
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const call = async (cookie: string | null = COOKIE) => {
    const answer = await fetch(`http://127.0.0.1:${port}/`, {
      headers: cookie === null ? {} : { cookie },
    });
    const text = await answer.text();
    return {
      status: answer.status,
      body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
    };
  };
  return { call, handler, read };
}

describe("withFreshSecondFactor", () => {
  it("names the sensitive actions, and only them", () => {
    expect(SENSITIVE.toSorted()).toEqual([
      "institution.deletion-request-approve.post",
      "student.evidence-export.get",
      "teacher.work-conclusion-export.get",
    ]);
    const plain = route("student.work-trash.post");
    expect(withFreshSecondFactor([plain], vi.fn())[0]).toBe(plain);
  });

  it.each(SENSITIVE)("%s: refuses with the reason and runs nothing", async (id) => {
    for (const reason of ["second_factor_required", "second_factor_enrolment_required"] as const) {
      const { call, handler, read } = await serve(id, async () => ({
        status: "read",
        refusal: reason,
      }));
      const answer = await call();
      expect(answer.status).toBe(403);
      expect(answer.body).toMatchObject({
        error: "forbidden",
        reason,
        reasonKey: secondFactorReasonKey(reason),
      });
      const spec = contractOf(id).errors.find((e) => e.status === 403 && e.code === "forbidden")!;
      expect(Value.Check(spec.body as TSchema, answer.body)).toBe(true);
      expect(read).toHaveBeenCalledWith(TOKEN);
      expect(handler).not.toHaveBeenCalled();
    }
  });

  it.each(SENSITIVE)("%s: runs the handler when the database lets it go on", async (id) => {
    const { call, handler } = await serve(id, async () => ({ status: "read", refusal: null }));
    expect((await call()).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("leaves a request without a session cookie to the handler and reads nothing", async () => {
    const { call, handler, read } = await serve(SENSITIVE[0]!, vi.fn());
    expect((await call(null)).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
  });

  it("answers 401 for a session this browser marked ended and for one no longer live", async () => {
    const ended = await serve(SENSITIVE[0]!, vi.fn());
    const cookie = `${COOKIE}; ductus-ended-${sessionTag(TOKEN)}=1`;
    expect((await ended.call(cookie)).status).toBe(401);
    expect(ended.read).not.toHaveBeenCalled();
    expect(ended.handler).not.toHaveBeenCalled();
    const gone = await serve(SENSITIVE[0]!, async () => ({ status: "unauthenticated" }));
    expect((await gone.call()).status).toBe(401);
    expect(gone.handler).not.toHaveBeenCalled();
  });

  it("answers 503, never through, when the state cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const reader of [
      async () => ({ status: "unavailable", reason: "status_malformed" }) as const,
      async () => {
        throw new Error("database");
      },
    ]) {
      const { call, handler } = await serve(SENSITIVE[0]!, reader);
      const answer = await call();
      expect(answer.status).toBe(503);
      expect(answer.body).not.toHaveProperty("reason");
      expect(handler).not.toHaveBeenCalled();
    }
  });

  it("stops the start when a sensitive route could not declare the reason", () => {
    const sensitive = contractOf(SENSITIVE[0]!);
    const errors = sensitive.errors.filter((e) => e.status !== 403);
    expect(() =>
      withFreshSecondFactor(
        [{ contract: { ...sensitive, errors }, handle: async () => undefined }],
        vi.fn(),
      ),
    ).toThrow(`${sensitive.id} has no 403 forbidden with a reason`);
  });
});
