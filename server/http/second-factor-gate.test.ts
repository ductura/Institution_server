// IDE-2FA-SRV-PROVEDBA: the second-factor gate around an institution
// administrator's routes, over a fake state reader, served by a real HTTP server.
// IDE-2FA-SRV-NASTAVNIK: and around a teacher's routes while the institution's
// teacher setting is ON.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_FORBIDDEN,
  ROUTES,
  SECOND_FACTOR_CLASSES,
  SIGNED_IN_ADMIN_EXEMPT,
  SIGNED_IN_ADMIN_ROUTE_IDS,
  SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES,
  SIGNED_IN_TEACHER_EXEMPT,
  SIGNED_IN_TEACHER_ROUTE_IDS,
  TEACHER_ROUTE_IDS_OWN_REFUSAL,
  errorBody,
  secondFactorReasonKey,
} from "../contracts/index.ts";
import type { SecondFactorStatus, SecondFactorStatusReader } from "../database/index.ts";
import { sessionTag } from "../session/index.ts";

import type { Route } from "./router.ts";
import {
  needsSecondFactor,
  needsTeacherSecondFactor,
  needsTeacherSecondFactorOwn,
  secondFactorReason,
  withSecondFactorGate,
} from "./second-factor-gate.ts";

// An invented 43-character token only.
const TOKEN = "izmisljeni_token_sesije_0123456789abcdefghi";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ADMIN_ROUTE = "institution.legal-holds.post";
const STATE: SecondFactorStatus = {
  required: true,
  adminRequired: true,
  teacherRequired: false,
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
const TEACHER_ACCESS = [
  "teacher",
  "course_teacher",
  "mentor_teacher",
  "owner_or_course_teacher",
  "owner_or_mentor",
];
const teacherRoute = ROUTES.find(
  (route) => route.access === "course_teacher" && route.errors.some((e) => e === ADMIN_FORBIDDEN),
)!;
/** A teacher's route whose 403 the gate added (the last error, no other 403 forbidden). */
const addedTeacherRoute = ROUTES.find(
  (route) =>
    needsTeacherSecondFactor(route.id) &&
    route.access !== "course_teacher" &&
    route.errors.at(-1) === ADMIN_FORBIDDEN,
)!;
const PLAIN_FORBIDDEN = JSON.stringify(errorBody("forbidden", 403));
const studentRoute = ROUTES.find((route) => route.access === "student")!;
/** The teacher setting ON for a confirmed teacher who is no administrator. */
const TEACHER_ON: Partial<SecondFactorStatus> = { adminRequired: false, teacherRequired: true };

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
    const { call, handler } = await serve(
      reads({ required: false, adminRequired: false, totp: "none" }),
    );
    expect((await call()).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("does not ask an administrator's route for the teacher setting", async () => {
    const { call, handler } = await serve(reads({ ...TEACHER_ON, totp: "none" }));
    expect((await call()).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("leaves a teacher to the handler while the teacher setting is OFF", async () => {
    const { call, handler, read } = await serve(
      reads({ required: false, adminRequired: false, teacherRequired: false, totp: "none" }),
      teacherRoute.id,
    );
    expect((await call()).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith(TOKEN);
  });

  it("leaves an administrator who teaches to a teacher's route while the setting is OFF", async () => {
    const { call, handler } = await serve(reads({ totp: "none" }), teacherRoute.id);
    expect((await call()).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("refuses a teacher without the proof while the setting is ON, and runs nothing", async () => {
    for (const [value, reason] of [
      [{ totp: "none" }, "second_factor_enrolment_required"],
      [{ totp: "active" }, "second_factor_required"],
    ] as const) {
      for (const id of [teacherRoute.id, addedTeacherRoute.id]) {
        const { call, handler } = await serve(reads({ ...TEACHER_ON, ...value }), id);
        const answer = await call();
        expect(answer.status, id).toBe(403);
        expect(answer.body, id).toMatchObject({
          error: "forbidden",
          reason,
          reasonKey: secondFactorReasonKey(reason),
        });
        expect(Value.Check(ADMIN_FORBIDDEN.body as TSchema, answer.body), id).toBe(true);
        expect(handler).not.toHaveBeenCalled();
        await new Promise((done) => server!.close(done));
        server = undefined;
      }
    }
  });

  it("passes a teacher whose session has the proof while the setting is ON", async () => {
    const { call, handler } = await serve(
      reads({ ...TEACHER_ON, totp: "active", confirmed: true }),
      teacherRoute.id,
    );
    expect((await call()).status).toBe(201);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("fails closed on a teacher's route too when the state cannot be read", async () => {
    const { call, handler } = await serve(
      async () => ({ status: "unavailable", reason: "status_malformed" }),
      teacherRoute.id,
    );
    expect((await call()).status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  });

  it("refuses a teacher on a listed signed_in route while the setting is ON", async () => {
    const { call, handler } = await serve(
      reads({ ...TEACHER_ON, totp: "active" }),
      "work.export-pdf.get",
    );
    const answer = await call();
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ error: "forbidden", reason: "second_factor_required" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("asks on a route of both lists while either setting asks", async () => {
    for (const id of ["mentorship.substitutions.get", "settings.values.put"]) {
      for (const value of [TEACHER_ON, { adminRequired: true, teacherRequired: false }]) {
        const { call, handler } = await serve(reads(value), id);
        const answer = await call();
        expect(answer.status, id).toBe(403);
        expect(answer.body, id).toMatchObject({ reason: "second_factor_required" });
        expect(handler).not.toHaveBeenCalled();
        await new Promise((done) => server!.close(done));
        server = undefined;
      }
      const { call } = await serve(reads({ adminRequired: false, teacherRequired: false }), id);
      expect((await call()).status, id).toBe(201);
      await new Promise((done) => server!.close(done));
      server = undefined;
    }
  });

  it.each(["evidence.replay.post", "evidence.replay-authors.post"])(
    "gates %s for a teacher with the replay's own refusals",
    async (routeId) => {
      const replay = contractOf(routeId);
      const bodyOf = (status: number) => replay.errors.find((e) => e.status === status)!.body;
      const refused = await serve(reads({ ...TEACHER_ON, totp: "active" }), replay.id);
      const answer = await refused.call();
      expect(answer).toEqual({ status: 403, body: { status: "forbidden" } });
      expect(Value.Check(bodyOf(403) as TSchema, answer.body)).toBe(true);
      expect(refused.handler).not.toHaveBeenCalled();
      await new Promise((done) => server!.close(done));
      server = undefined;

      const down = await serve(
        async () => ({ status: "unavailable", reason: "status_malformed" }),
        replay.id,
      );
      const unavailable = await down.call();
      expect(unavailable).toEqual({
        status: 503,
        body: { status: "unavailable", stage: "context" },
      });
      expect(Value.Check(bodyOf(503) as TSchema, unavailable.body)).toBe(true);
      await new Promise((done) => server!.close(done));
      server = undefined;

      const gone = await serve(async () => ({ status: "unauthenticated" }), replay.id);
      const unauthenticated = await gone.call();
      expect(unauthenticated).toEqual({ status: 401, body: { status: "unauthenticated" } });
      expect(Value.Check(bodyOf(401) as TSchema, unauthenticated.body)).toBe(true);
      expect(gone.handler).not.toHaveBeenCalled();
      await new Promise((done) => server!.close(done));
      server = undefined;

      // The owner (no teacher setting asks of a student) and a confirmed teacher pass.
      for (const value of [
        { adminRequired: false, teacherRequired: false, totp: "none" as const },
        { ...TEACHER_ON, confirmed: true },
      ]) {
        const { call, handler } = await serve(reads(value), replay.id);
        expect((await call()).status).toBe(201);
        expect(handler).toHaveBeenCalledOnce();
        await new Promise((done) => server!.close(done));
        server = undefined;
      }
    },
  );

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

  it("returns every other route as it is, so a student's route reads nothing", async () => {
    const route: Route = { contract: studentRoute, handle: async () => undefined };
    const read = vi.fn(reads(TEACHER_ON));
    const [same] = withSecondFactorGate([route], read);
    expect(same).toBe(route);
    const { call, handler } = await serve(read, studentRoute.id);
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

  it("refuses at wrap time a teacher's route on a path that must stay reachable", () => {
    const contract = { ...teacherRoute, path: "/api/v1/health/teacher" };
    expect(() =>
      withSecondFactorGate([{ contract, handle: async () => undefined }], reads({})),
    ).toThrow(/must stay reachable/u);
  });
});

/** The signed_in route ids missing from the class catalogue, and the catalogue ids of no signed_in route. */
function catalogueGaps(routes: readonly { readonly id: string; readonly access: string }[]) {
  const classified = new Set(SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES.map(([id]) => id));
  const signedIn = new Set(routes.filter((r) => r.access === "signed_in").map((r) => r.id));
  return {
    unclassified: [...signedIn].filter((id) => !classified.has(id)).sort(),
    extra: [...classified].filter((id) => !signedIn.has(id)).sort(),
  };
}

describe("the second-factor class of every signed_in route (ARH-S3)", () => {
  it("is declared exactly once for every signed_in route and for no other", () => {
    const ids = SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES.map(([id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(catalogueGaps(ROUTES)).toEqual({ unclassified: [], extra: [] });
    for (const [id, cls] of SIGNED_IN_SECOND_FACTOR_CLASS_ENTRIES)
      expect(SECOND_FACTOR_CLASSES, id).toContain(cls);
  });

  it("finds a new signed_in route whatever its summary says", () => {
    const added = {
      ...contractOf("profile.me.get"),
      id: "example.new-route.get",
      summary: "Neutral wording",
      description: undefined,
    };
    expect(catalogueGaps([...ROUTES, added]).unclassified).toEqual(["example.new-route.get"]);
  });

  // The lists as they stood by hand before the catalogue: this change moves
  // them, it does not change which routes the gate covers.
  it("derives the two lists the gate read before the catalogue, unchanged", () => {
    expect([...SIGNED_IN_ADMIN_ROUTE_IDS].sort()).toEqual([
      "app-admin.lekta-editor-repair.put",
      "infrastructure.metrics.get",
      "infrastructure.permission.get",
      "institution.action-log-export.get",
      "institution.action-log.get",
      // AI-RAZINE-FAKULTET-RUTE-SRV: new with the route; the faculty's AI levels.
      "institution.ai-levels.get",
      // ARH-D3: new with the route; the platform's decision on a proposed addendum.
      "institution.legal-addendum-decision.post",
      // ARH-D3: new with the route; the open proposals that decision is taken on.
      "institution.legal-addendum-proposals.get",
      "institution.student-data-export-students.get",
      "institution.student-data-exports.get",
      "institution.thesis-forms.get",
      "mentorship.substitution-end.post",
      "mentorship.substitutions.get",
      "settings.values.get",
      "settings.values.put",
      "support.network-tool-runs.post",
      "support.network-tools.get",
      "support.problem-report-status.post",
      "support.problem-reports.get",
      "work.retention.get",
    ]);
    expect([...SIGNED_IN_TEACHER_ROUTE_IDS].sort()).toEqual([
      "course.weekly-plan-material.get",
      // AI-RAZINE-FAKULTET-RUTE-SRV: new with the route; the faculty's AI levels.
      "institution.ai-levels.get",
      "mentorship.substitution-end.post",
      "mentorship.substitutions.get",
      "notifications.assessment-objections.list.get",
      "notifications.deadline-requests.list.get",
      "notifications.messages-and-slots.list.get",
      "notifications.work-events.list.get",
      "practice.entries.get",
      "practice.placements.get",
      "practice.signoffs.get",
      "settings.values.get",
      "settings.values.put",
      "support.problem-report-status.post",
      "support.problem-reports.get",
      "teacher.course-action-log.get",
      "work.export-pdf-choice.get",
      "work.export-pdf-print.get",
      "work.export-pdf-with-uncited.get",
      "work.export-pdf.get",
      "work.retention.get",
    ]);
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

  it("cover the list of the institution's users, which is never read without the factor", async () => {
    expect(needsSecondFactor("institution.users.get")).toBe(true);
    expect(needsSecondFactor("institution.users-search.get")).toBe(true);
    const { call, handler } = await serve(reads({}), "institution.users.get");
    const answer = await call();
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ reason: "second_factor_required" });
    expect(handler).not.toHaveBeenCalled();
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

  it("cover every write of the application administrator (private finding 137)", () => {
    expect(needsSecondFactor("app-admin.lekta-editor-repair.put")).toBe(true);
    const writes = ROUTES.filter((r) => r.id.startsWith("app-admin.") && r.method !== "GET");
    expect(writes.map((r) => r.id)).toContain("app-admin.lekta-editor-repair.put");
    for (const route of writes) {
      expect(needsSecondFactor(route.id), route.id).toBe(true);
      expect(SIGNED_IN_ADMIN_EXEMPT.has(route.id), route.id).toBe(false);
    }
  });

  it("administrator's exemptions: each a signed_in route off the list, with a reason", () => {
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

  it("teacher's routes: every route of a teacher's access the administrator's gate leaves", () => {
    const teacher = ROUTES.filter((r) => needsTeacherSecondFactor(r.id));
    expect(teacher.length).toBeGreaterThan(0);
    expect(teacher.map((r) => r.id).sort()).toEqual(
      ROUTES.filter(
        (r) =>
          (TEACHER_ACCESS.includes(r.access) ||
            (r.access === "signed_in" && SIGNED_IN_TEACHER_ROUTE_IDS.has(r.id))) &&
          !TEACHER_ROUTE_IDS_OWN_REFUSAL.has(r.id),
      )
        .map((r) => r.id)
        .sort(),
    );
    for (const route of teacher) {
      // A route on both lists is a signed_in one of both closed lists.
      if (needsSecondFactor(route.id)) {
        expect(SIGNED_IN_ADMIN_ROUTE_IDS.has(route.id), route.id).toBe(true);
        expect(SIGNED_IN_TEACHER_ROUTE_IDS.has(route.id), route.id).toBe(true);
      }
      const codes = route.errors.map((e) => `${e.status} ${e.code}`);
      expect(codes, route.id).toEqual(
        expect.arrayContaining(["401 unauthorized", "503 unavailable"]),
      );
      // A single plain 403 forbidden became ADMIN_FORBIDDEN, and a route that
      // declared none gained it (defineRoute; the owner's decision of 18 December 2026).
      const forbidden = route.errors.filter((e) => e.status === 403 && e.code === "forbidden");
      expect(forbidden, route.id).toEqual([ADMIN_FORBIDDEN]);
      expect(JSON.stringify(forbidden[0]!.body), route.id).not.toBe(PLAIN_FORBIDDEN);
    }
    for (const id of TEACHER_ROUTE_IDS_OWN_REFUSAL) {
      expect(needsTeacherSecondFactor(id), id).toBe(false);
      expect(needsTeacherSecondFactorOwn(id), id).toBe(true);
    }
    expect(needsTeacherSecondFactor(studentRoute.id)).toBe(false);
    expect(needsTeacherSecondFactorOwn(studentRoute.id)).toBe(false);
  });

  it("teacher's routes: no administrator's signed_in route off both teacher lists, each exemption with a reason", () => {
    const unlisted = [...SIGNED_IN_ADMIN_ROUTE_IDS].filter(
      (id) => !SIGNED_IN_TEACHER_ROUTE_IDS.has(id) && !SIGNED_IN_TEACHER_EXEMPT.has(id),
    );
    expect(unlisted).toEqual([]);
    for (const id of SIGNED_IN_TEACHER_ROUTE_IDS) {
      expect(ROUTES.find((r) => r.id === id)?.access, id).toBe("signed_in");
      expect(needsTeacherSecondFactor(id), id).toBe(true);
    }
    for (const [id, reason] of SIGNED_IN_TEACHER_EXEMPT) {
      expect(ROUTES.find((r) => r.id === id)?.access, id).toBe("signed_in");
      expect(SIGNED_IN_TEACHER_ROUTE_IDS.has(id), id).toBe(false);
      expect(needsTeacherSecondFactor(id), id).toBe(false);
      expect(reason.length, id).toBeGreaterThan(0);
    }
  });

  it("teacher's routes: the supervised work, the replay and practice are covered", () => {
    for (const id of [
      "work.export-pdf.get",
      "work.export-pdf-with-uncited.get",
      "work.export-pdf-choice.get",
      "work.export-pdf-print.get",
      "teacher.course-action-log.get",
      "practice.placements.get",
      "practice.entries.get",
      "practice.signoffs.get",
      "notifications.work-events.list.get",
      "mentorship.substitutions.get",
      "mentorship.substitution-end.post",
      "settings.values.get",
      "settings.values.put",
      "support.problem-reports.get",
      "support.problem-report-status.post",
      "course.weekly-plan-material.get",
    ])
      expect(needsTeacherSecondFactor(id), id).toBe(true);
    expect(needsTeacherSecondFactorOwn("evidence.replay.post")).toBe(true);
    expect(needsTeacherSecondFactorOwn("evidence.replay-authors.post")).toBe(true);
  });

  it("teacher's routes: none on a path that must stay reachable, none of the operator", () => {
    for (const route of ROUTES.filter((r) => needsTeacherSecondFactor(r.id))) {
      expect(route.path.startsWith("/api/v1/auth/"), route.id).toBe(false);
      expect(route.path.startsWith("/api/v1/health"), route.id).toBe(false);
      expect(route.path.startsWith("/api/v1/platform/"), route.id).toBe(false);
      expect(route.path.includes("logout"), route.id).toBe(false);
      expect(route.access, route.id).not.toBe("operator");
    }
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
      "withSecondFactorGate( withFreshSecondFactor( withAdminTrail(options.routes, operatorTrail), createFreshSecondFactorReader(databases.main.withActor), ), databases.main.totp.status, )",
    );
  });
});
