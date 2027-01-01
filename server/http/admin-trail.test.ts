// SIG-ADMIN-TRAG: the trail of an institution administrator's routes over a
// fake session and log, served by a real HTTP server.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ROUTES } from "../contracts/index.ts";
import { OPERATOR_ACTION_KINDS } from "../database/index.ts";
import { checkEvent } from "../log/index.ts";

import {
  ADMIN_TRAIL_ACCOUNT_KINDS,
  ADMIN_TRAIL_ACTIONS,
  ADMIN_TRAIL_EXEMPT,
  OPERATOR_EXEMPT,
  OPERATOR_RECORDED,
  SHARED_ADMIN_EXEMPT,
  SHARED_ADMIN_RECORDED,
  withAdminTrail,
} from "./admin-trail.ts";
import { createOperatorTrail } from "./operator-trail.ts";
import type { Route } from "./router.ts";

// Invented ids and an invented 43-character token only.
const USER = "1c2d3e4f-5061-4728-93a4-b5c6d7e8f901";
const INSTITUTION = "6e7f8091-a2b3-4c4d-9e5f-60718293a4b5";
const TOKEN = "izmisljeni_token_sesije_0123456789abcdefghi";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const AT = new Date("2026-12-11T10:00:00.000Z");
const ROUTE_ID = "institution.legal-holds.post";

type Actor = { userId: string | null; institutionId: string | null };

const contractOf = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(id);
  return found;
};

let server: Server | undefined;
afterEach(async () => {
  await new Promise((done) => (server === undefined ? done(undefined) : server.close(done)));
  server = undefined;
});

/** One wrapped route behind a real server; the handler answers `status` or throws. */
async function serve(options: {
  actor?: () => Promise<Actor>;
  status?: number;
  throws?: boolean;
  id?: string;
}) {
  const handler = vi.fn<Route["handle"]>(async (_request, response) => {
    if (options.throws === true) throw new Error("handler fault");
    response.statusCode = options.status ?? 201;
    response.end("{}");
  });
  const read = vi.fn(options.actor ?? (async () => ({ userId: USER, institutionId: INSTITUTION })));
  const log = vi.fn(async (_record: unknown) => ({ ok: true }) as never);
  const trail = createOperatorTrail({
    actors: { currentActor: read, currentActorWithInstitution: read } as never,
    write: log as never,
    now: () => AT,
  });
  const route: Route = { contract: contractOf(options.id ?? ROUTE_ID), handle: handler };
  const [wrapped] = withAdminTrail([route], trail);
  server = createServer((request, response) => {
    wrapped!.handle(request, response).catch(() => {
      response.statusCode = 500;
      response.end();
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const call = (cookie?: string) =>
    fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
      headers: cookie === undefined ? {} : { cookie },
    });
  const records = () => log.mock.calls.map(([record]) => record as Record<string, unknown>);
  return { call, handler, read, records };
}

describe("ADMIN_TRAIL_ACTIONS", () => {
  it("names only routes of the contracts that change state", () => {
    for (const id of ADMIN_TRAIL_ACTIONS.keys()) expect(contractOf(id).method).not.toBe("GET");
  });

  it("names for every route an action the catalog takes from the account kind it names", () => {
    for (const [id, action] of ADMIN_TRAIL_ACTIONS) {
      const accountKind = ADMIN_TRAIL_ACCOUNT_KINDS.get(id) ?? "institution_admin";
      const record = {
        time: AT.toISOString(),
        event: "admin.action",
        requestId: "0f1e2d3c-4b5a-4697-8877-665544332211",
        accountKind,
        fields: { action, outcome: "succeeded", institutionId: INSTITUTION, userId: USER },
      };
      expect(checkEvent(record).ok, id).toBe(true);
    }
  });

  it("names another account kind only for routes of the table", () => {
    for (const id of ADMIN_TRAIL_ACCOUNT_KINDS.keys())
      expect(ADMIN_TRAIL_ACTIONS.has(id), id).toBe(true);
  });

  it("ARH-S4: holds or exempts every administrator's route that changes state", () => {
    const changing = ROUTES.filter(
      (route) => route.access === "institution_admin" && route.method !== "GET",
    ).map((route) => route.id);
    for (const id of changing) {
      expect(ADMIN_TRAIL_ACTIONS.has(id) || ADMIN_TRAIL_EXEMPT.has(id), id).toBe(true);
    }
    for (const id of ADMIN_TRAIL_EXEMPT.keys()) {
      expect(contractOf(id).method, id).not.toBe("GET");
      expect(ADMIN_TRAIL_ACTIONS.has(id), id).toBe(false);
    }
  });

  it("ARH-S9d: records or exempts every operator's route that changes state, never both", () => {
    const changing = ROUTES.filter(
      (route) => route.access === "operator" && route.method !== "GET",
    ).map((route) => route.id);
    expect([...OPERATOR_RECORDED.keys(), ...OPERATOR_EXEMPT.keys()].sort()).toEqual(
      changing.sort(),
    );
    for (const [id, why] of OPERATOR_EXEMPT) expect(why, id).not.toBe("");
  });

  it("ARH-S9d: names for the operator only actions the database's overview reads", () => {
    const sql = readFileSync(
      new URL(
        "../../db/main/migrations/20261227360000_operator_action_sources.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const read = sql.slice(0, sql.indexOf("-- migrate:down"));
    for (const [id, action] of OPERATOR_RECORDED) {
      const known =
        read.includes(`'${action}'`) ||
        (OPERATOR_ACTION_KINDS as readonly string[]).includes(action);
      expect(known, id).toBe(true);
    }
  });

  it("ARH-S9d: records or exempts each shared administrator's route, never both", () => {
    for (const id of [...SHARED_ADMIN_RECORDED.keys(), ...SHARED_ADMIN_EXEMPT.keys()]) {
      expect(contractOf(id).method, id).not.toBe("GET");
      expect(["institution_admin", "operator"], id).not.toContain(contractOf(id).access);
      expect(ADMIN_TRAIL_ACTIONS.has(id), id).toBe(false);
    }
    for (const [id, why] of SHARED_ADMIN_EXEMPT) {
      expect(SHARED_ADMIN_RECORDED.has(id), id).toBe(false);
      expect(why, id).not.toBe("");
    }
  });

  it("ARH-S9d: names for the shared routes only actions the administrators' log reads", () => {
    const sql = readFileSync(
      new URL("../../db/main/migrations/20261227370000_shared_admin_actions.sql", import.meta.url),
      "utf8",
    );
    const read = sql.slice(0, sql.indexOf("-- migrate:down"));
    for (const [id, actions] of SHARED_ADMIN_RECORDED) {
      for (const action of actions) expect(read.includes(`'${action}'`), id).toBe(true);
    }
  });

  it("lets every route of the table refuse with 401 and 503 by its contract", () => {
    for (const id of ADMIN_TRAIL_ACTIONS.keys()) {
      const errors = contractOf(id).errors.map((error) => `${error.status} ${error.code}`);
      expect(errors, id).toContain("401 unauthorized");
      expect(errors, id).toContain("503 unavailable");
    }
  });
});

describe("withAdminTrail", () => {
  it("returns a route outside the table as it is", () => {
    const route: Route = { contract: contractOf("settings.values.put"), handle: async () => {} };
    const trail = vi.fn();
    expect(withAdminTrail([route], trail as never)).toEqual([route]);
    expect(withAdminTrail([route], trail as never)[0]).toBe(route);
  });

  it("runs the action and writes one record that it succeeded", async () => {
    const { call, handler, records } = await serve({});
    expect((await call(COOKIE)).status).toBe(201);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({
      event: "admin.action",
      accountKind: "institution_admin",
      fields: {
        action: "place_legal_hold",
        outcome: "succeeded",
        institutionId: INSTITUTION,
        userId: USER,
      },
    });
  });

  it("names the action of the route it wraps", async () => {
    const { call, records } = await serve({ id: "institution.role-revocation.post", status: 200 });
    expect((await call(COOKIE)).status).toBe(200);
    expect(records()[0]).toMatchObject({ fields: { action: "assign_student_teacher_roles" } });
  });

  it("ARH-D4: records a course handover as manage_courses_and_members", async () => {
    const { call, records } = await serve({
      id: "institution.admin-course-handover.post",
      status: 200,
    });
    expect((await call(COOKIE)).status).toBe(200);
    expect(records()[0]).toMatchObject({
      fields: { action: "manage_courses_and_members", outcome: "succeeded" },
    });
  });

  it.each(["institution.admin-ai-record.put", "institution.admin-ai-record-check.post"] as const)(
    "FAK-10-SRV: records %s as change_institution_settings",
    async (id) => {
      const { call, records } = await serve({ id, status: 200 });
      expect((await call(COOKIE)).status).toBe(200);
      expect(records()[0]).toMatchObject({
        fields: { action: "change_institution_settings", outcome: "succeeded" },
      });
    },
  );

  it("RITAM-ROK-SRV: records the rhythm switch of a unit as change_institution_settings", async () => {
    const { call, records } = await serve({
      id: "institution.admin-rhythm-unit.put",
      status: 200,
    });
    expect((await call(COOKIE)).status).toBe(200);
    expect(records()[0]).toMatchObject({
      fields: { action: "change_institution_settings", outcome: "succeeded" },
    });
  });

  it("FAK-15-SRV: records the unit of a course as manage_courses_and_members", async () => {
    const { call, records } = await serve({
      id: "institution.admin-course-unit.put",
      status: 200,
    });
    expect((await call(COOKIE)).status).toBe(200);
    expect(records()[0]).toMatchObject({
      fields: { action: "manage_courses_and_members", outcome: "succeeded" },
    });
  });

  it.each([
    "institution.admin-appointment.post",
    "institution.network-engineer-appointment.post",
    "institution.network-engineer-revocation.post",
  ])("records an appointment route as assign_admin_network_engineer_roles (%s)", async (id) => {
    const { call, records } = await serve({ id, status: 200 });
    expect((await call(COOKIE)).status).toBe(200);
    expect(records()[0]).toMatchObject({
      fields: { action: "assign_admin_network_engineer_roles" },
    });
  });

  it("names the application administrator for its route (ARH-S4)", async () => {
    const { call, records } = await serve({ id: "app-admin.lekta-editor-repair.put", status: 200 });
    expect((await call(COOKIE)).status).toBe(200);
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({
      accountKind: "app_admin",
      fields: { action: "change_institution_settings" },
    });
  });

  it.each([403, 404, 409, 422])("writes no record for a refused attempt (%i)", async (status) => {
    const { call, handler, records } = await serve({ status });
    expect((await call(COOKIE)).status).toBe(status);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(records()).toEqual([]);
  });

  it("answers 401 for a session without an actor and never runs the action", async () => {
    const { call, handler, records } = await serve({
      actor: async () => ({ userId: null, institutionId: null }),
    });
    expect((await call(COOKIE)).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    expect(records()).toEqual([]);
  });

  it("answers 503 for an actor without an institution and never runs the action", async () => {
    const { call, handler } = await serve({
      actor: async () => ({ userId: USER, institutionId: null }),
    });
    expect((await call(COOKIE)).status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers 503 when the catalog refuses the record, and never runs the action", async () => {
    // An actor id that is no UUID: the record cannot be written, so nothing runs.
    const { call, handler, records } = await serve({
      actor: async () => ({ userId: "ne-uuid", institutionId: INSTITUTION }),
    });
    expect((await call(COOKIE)).status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
    expect(records()).toEqual([]);
  });

  it("answers 503 when the session cannot be read, and never runs the action", async () => {
    const { call, handler } = await serve({
      actor: () => Promise.reject(new Error("database down")),
    });
    expect((await call(COOKIE)).status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  });

  it("leaves a request without a session to the handler, which refuses it", async () => {
    const { call, handler, read, records } = await serve({ status: 401 });
    expect((await call()).status).toBe(401);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(records()).toEqual([]);
  });

  it("lets a fault of the handler through and writes no record", async () => {
    const { call, handler, records } = await serve({ throws: true });
    expect((await call(COOKIE)).status).toBe(500);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(records()).toEqual([]);
  });
});

describe("server.ts", () => {
  it("mounts every route through the trail, once", () => {
    const source = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
    const code = source.replace(/^\s*\/\/.*$/gmu, "");
    expect(code.match(/withAdminTrail\(/gu)).toHaveLength(1);
    // IDE-2FA-SRV-PROVEDBA: the second-factor gate wraps the trail (second-factor-gate.test.ts).
    expect(code.replace(/\s+/gu, " ")).toContain(
      "routes: limitAccount( withSecondFactorGate( withFreshSecondFactor( withAdminTrail(options.routes, operatorTrail), createFreshSecondFactorReader(databases.main.withActor), ),",
    );
  });
});
