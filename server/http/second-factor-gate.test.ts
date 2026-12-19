// IDE-2FA-SRV-PROVEDBA: the second-factor gate around an institution
// administrator's routes, over a fake state reader, served by a real HTTP server.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_FORBIDDEN,
  ROUTES,
  SIGNED_IN_ADMIN_EXEMPT,
  SIGNED_IN_ADMIN_ROUTE_IDS,
  secondFactorReasonKey,
} from "../contracts/index.ts";
import type { SecondFactorStatus, SecondFactorStatusReader } from "../database/index.ts";
import { sessionTag } from "../session/index.ts";

import type { Route } from "./router.ts";
import {
  needsSecondFactor,
  secondFactorReason,
  withSecondFactorGate,
} from "./second-factor-gate.ts";

// An invented 43-character token only.
const TOKEN = "izmisljeni_token_sesije_0123456789abcdefghi";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ADMIN_ROUTE = "institution.legal-holds.post";
const STATE: SecondFactorStatus = {
  required: true,
  totp: "active",
  webauthn: false,
  confirmed: false,
  recoveryCodesLeft: 10,
  locked: false,
};

const contractOf = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(id);
  return found;
};
const teacherRoute = ROUTES.find((route) => route.access === "course_teacher")!;

let server: Server | undefined;
afterEach(async () => {
  await new Promise((done) => (server === undefined ? done(undefined) : server.close(done)));
  server = undefined;
  vi.restoreAllMocks();
});

/** One route behind the gate and a real server; the handler answers 201. */
async function serve(status: SecondFactorStatusReader, id = ADMIN_ROUTE) {
  const handler = vi.fn<Route["handle"]>(async (_request, response) => {
    response.statusCode = 201;
    response.end("{}");
  });
  const read = vi.fn(status);
  const [wrapped] = withSecondFactorGate([{ contract: contractOf(id), handle: handler }], read);
  server = createServer((request, response) => {
    wrapped!.handle(request, response).catch(() => {
      response.statusCode = 500;
      response.end();
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const call = async (cookie: string | null = COOKIE) => {
    const answer = await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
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
const reads =
  (value: Partial<SecondFactorStatus>): SecondFactorStatusReader =>
  async () => ({ status: "read", value: { ...STATE, ...value } });

describe("withSecondFactorGate", () => {
  it("refuses an administrator without the proof, with the reason, and runs nothing", async () => {
    const { call, handler, read } = await serve(reads({}));
    const answer = await call();
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({
      error: "forbidden",
      reason: "second_factor_required",
      reasonKey: secondFactorReasonKey("second_factor_required"),
    });
    expect(Value.Check(ADMIN_FORBIDDEN.body as TSchema, answer.body)).toBe(true);
    expect(read).toHaveBeenCalledWith(TOKEN);
    expect(handler).not.toHaveBeenCalled();
  });

  it("asks an administrator with no factor to enrol one, not a dead end", async () => {
    const { call, handler } = await serve(reads({ totp: "none" }));
    const answer = await call();
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({
      reason: "second_factor_enrolment_required",
      reasonKey: secondFactorReasonKey("second_factor_enrolment_required"),
    });
    expect(Value.Check(ADMIN_FORBIDDEN.body as TSchema, answer.body)).toBe(true);
    expect(handler).not.toHaveBeenCalled();
  });

  it("passes an administrator whose session has the proof (TOTP or a security key)", async () => {
    for (const value of [
      { totp: "active", webauthn: false, confirmed: true },
      { totp: "none", webauthn: true, confirmed: true },
    ] as const) {
      const { call, handler } = await serve(reads(value));
      expect((await call()).status).toBe(201);
      expect(handler).toHaveBeenCalledOnce();
      await new Promise((done) => server!.close(done));
      server = undefined;
    }
  });

  it("leaves an account with no second factor required (a teacher) to the handler", async () => {
    const { call, handler } = await serve(reads({ required: false, totp: "none" }));
    expect((await call()).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("leaves a request without a session cookie to the handler, without reading", async () => {
    const { call, handler, read } = await serve(reads({}));
    expect((await call(null)).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
  });

  it("answers 401 to a session cookie marked ended, and runs nothing", async () => {
    // The handler may read the raw cookie; a marked cookie must not pass as no session.
    const tag = sessionTag(TOKEN)!;
    for (const mark of [`ductus-ended-${tag}=1`, `ductus-ended=${tag}`]) {
      const { call, handler, read } = await serve(reads({}));
      const answer = await call(`${COOKIE}; ${mark}`);
      expect(answer.status).toBe(401);
      expect(answer.body).toMatchObject({ error: "unauthorized" });
      expect(handler).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      await new Promise((done) => server!.close(done));
      server = undefined;
    }
  });

  it("answers 401 to a session that is not live", async () => {
    const { call, handler } = await serve(async () => ({ status: "unauthenticated" }));
    const answer = await call();
    expect(answer.status).toBe(401);
    expect(answer.body).toMatchObject({ error: "unauthorized" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("fails closed with 503 when the state cannot be read or the read throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const status of [
      (async () => ({
        status: "unavailable",
        reason: "status_malformed",
      })) as SecondFactorStatusReader,
      async () => {
        throw new Error("database down");
      },
    ]) {
      const { call, handler } = await serve(status);
      const answer = await call();
      expect(answer.status).toBe(503);
      expect(answer.body).toMatchObject({ error: "unavailable" });
      expect(handler).not.toHaveBeenCalled();
      await new Promise((done) => server!.close(done));
      server = undefined;
    }
  });

  it("returns every other route as it is, so a teacher's route reads nothing", async () => {
    const route: Route = { contract: teacherRoute, handle: async () => undefined };
    const read = vi.fn(reads({}));
    const [same] = withSecondFactorGate([route], read);
    expect(same).toBe(route);
    const { call, handler } = await serve(read, teacherRoute.id);
    expect((await call()).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses at wrap time an administrator's route on a path that must stay reachable", () => {
    const contract = { ...contractOf(ADMIN_ROUTE), path: "/api/v1/auth/logout" };
    expect(() =>
      withSecondFactorGate([{ contract, handle: async () => undefined }], reads({})),
    ).toThrow(/must stay reachable/u);
  });
});

describe("the gated routes", () => {
  const gated = ROUTES.filter((route) => needsSecondFactor(route.id));

  it("are exactly the institution administrator's routes and the listed signed_in ones", () => {
    const admin = ROUTES.filter((r) => r.access === "institution_admin");
    expect(admin.length).toBeGreaterThan(0);
    expect(gated.map((r) => r.id).sort()).toEqual(
      [...admin.map((r) => r.id), ...SIGNED_IN_ADMIN_ROUTE_IDS].sort(),
    );
  });

  it("cover the institution's action record, its extract, data exports and problem reports", () => {
    for (const id of SIGNED_IN_ADMIN_ROUTE_IDS) {
      const route = ROUTES.find((r) => r.id === id);
      expect(route?.access, id).toBe("signed_in");
      expect(needsSecondFactor(id), id).toBe(true);
    }
    for (const id of ["institution.action-log.get", "institution.action-log-export.get"])
      expect(SIGNED_IN_ADMIN_ROUTE_IDS.has(id), id).toBe(true);
  });

  it("cover the network tools and the infrastructure views", () => {
    for (const id of [
      "support.network-tools.get",
      "support.network-tool-runs.post",
      "infrastructure.metrics.get",
      "infrastructure.permission.get",
    ])
      expect(needsSecondFactor(id), id).toBe(true);
  });

  it("leave no signed_in route that names an administrator off both lists", () => {
    const names = /\badmin(istrator)?s?\b/iu;
    const unlisted = ROUTES.filter(
      (r) =>
        r.access === "signed_in" &&
        names.test(`${r.summary} ${r.description ?? ""}`) &&
        !SIGNED_IN_ADMIN_ROUTE_IDS.has(r.id) &&
        !SIGNED_IN_ADMIN_EXEMPT.has(r.id),
    ).map((r) => r.id);
    expect(unlisted).toEqual([]);
    for (const [id, reason] of SIGNED_IN_ADMIN_EXEMPT) {
      expect(ROUTES.find((r) => r.id === id)?.access, id).toBe("signed_in");
      expect(SIGNED_IN_ADMIN_ROUTE_IDS.has(id), id).toBe(false);
      expect(reason.length, id).toBeGreaterThan(0);
    }
  });

  it("leave the other signed_in routes, an account's own record included, to the handler", () => {
    for (const id of ["profile.me.get", "student.action-log.get", "settings.personal.get"])
      expect(needsSecondFactor(id), id).toBe(false);
  });

  it("each declare the 401, the 503 and the forbidden with the reason", () => {
    for (const route of gated) {
      const codes = route.errors.map((e) => `${e.status} ${e.code}`);
      expect(codes, route.id).toEqual(
        expect.arrayContaining(["401 unauthorized", "403 forbidden", "503 unavailable"]),
      );
      expect(
        route.errors.filter((e) => e.code === "forbidden"),
        route.id,
      ).toEqual([ADMIN_FORBIDDEN]);
    }
  });

  it("leave getting the proof, logout, health and the operator reachable", () => {
    for (const route of ROUTES) {
      if (
        route.path.startsWith("/api/v1/auth/") ||
        route.path.startsWith("/api/v1/health") ||
        route.path.startsWith("/api/v1/platform/") ||
        route.path.includes("logout") ||
        route.path.includes("second-factor") ||
        route.access === "operator"
      )
        expect(needsSecondFactor(route.id), route.id).toBe(false);
    }
    expect(needsSecondFactor("auth.second-factor.get")).toBe(false);
  });

  it("reason: enrolment only when no factor is enrolled", () => {
    expect(secondFactorReason({ ...STATE, totp: "none" })).toBe("second_factor_enrolment_required");
    expect(secondFactorReason({ ...STATE, totp: "pending" })).toBe(
      "second_factor_enrolment_required",
    );
    expect(secondFactorReason({ ...STATE, totp: "none", webauthn: true })).toBe(
      "second_factor_required",
    );
    expect(secondFactorReason(STATE)).toBe("second_factor_required");
  });
});

describe("server.ts", () => {
  it("mounts every route through the gate once, around the trail, over the main state reader", () => {
    const source = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
    const code = source.replace(/^\s*\/\/.*$/gmu, "").replace(/\s+/gu, " ");
    expect(code.match(/withSecondFactorGate\(/gu)).toHaveLength(1);
    expect(code).toContain(
      "withSecondFactorGate( withAdminTrail(options.routes, operatorTrail), databases.main.totp.status, )",
    );
  });
});
