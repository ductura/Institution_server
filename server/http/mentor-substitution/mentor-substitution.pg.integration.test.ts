// NF-A-MENTOR-ZAMJENA-SRV (Ductus#2071): the mentor substitution routes over the live database roles
// (ductus_app with the caller's session token), through the real HTTP pipeline. Proves what the
// fake store of index.integration.test.ts cannot: only the mentor proposes, only an administrator
// of the institution decides, another institution's administrator finds nothing, the student is
// told once on the notice list of its own (and not on the generic inbox), and an early end is
// final. Fixture tokens of institution.inc: A Vesna and B Marko (teachers of fak-a), C Iva
// (administrator of fak-a), D Ana (Marko mentors her master thesis), H Lea (administrator of
// fak-b). Every person and name is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createMentorSubstitutionStore, type WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  createNotificationsRoutesFor,
  startServer,
} from "../index.ts";

import { createMentorSubstitutionRoutes } from "./index.ts";

type Body = {
  substitutionId?: string;
  status?: string;
  substitutions?: { part: string; status: string; studentId: string | null }[];
  notifications?: { kind: string; status?: string }[];
};

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = { vesna: "A", marko: "B", iva: "C", ana: "D", lea: "H" } as const;
const VESNA = "00000000-0000-4000-8000-000000000101";
const MISSING = "00000000-0000-4000-8000-00000000dead";
const DAY = 86_400_000;

it("a substitute proposed by the mentor and confirmed by the administrator, then ended", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      "SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED",
    );
    await db.exec(readFileSync(new URL("mentorship.inc", FIXTURES), "utf8"));
    await db.exec(
      "SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE",
    );
    await db.exec(`INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      VALUES (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Izmišljanić')`);
    const ms1 = (await db.query<{ id: string }>("SELECT pg_temp.id('ms1')::text AS id")).rows[0]!
      .id;

    let queue: Promise<unknown> = Promise.resolve();
    const withOneActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const withActor: WithActor = (token, run) => {
      const next = queue.then(() => withOneActor(token, run));
      queue = next.catch(() => undefined);
      return next;
    };
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [
        ...createMentorSubstitutionRoutes({
          store: createMentorSubstitutionStore(withActor),
          recordActivity: async () => undefined,
        }),
        ...createNotificationsRoutesFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const call = async (
      method: "GET" | "POST",
      who: keyof typeof TOKEN | null,
      path: string,
      body?: unknown,
    ) => {
      const answer = await fetch(base + path, {
        method,
        headers: {
          ...(who === null ? {} : { cookie: `__Host-ductus_session=${TOKEN[who].repeat(43)}` }),
          ...(method === "POST" ? { origin: ORIGIN, "sec-fetch-site": "same-origin" } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: answer.status, body: (await answer.json()) as Body };
    };
    const now = Date.now();
    const period = {
      substituteId: VESNA,
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 30 * DAY).toISOString(),
    };
    const propose = (who: keyof typeof TOKEN | null, body: unknown = period, id = ms1) =>
      call("POST", who, `/mentorships/${id}/substitutions`, body);
    const decide = (who: keyof typeof TOKEN | null, id: string, decision: string) =>
      call("POST", who, `/institution/mentor-substitutions/${id}/decision`, { decision });
    const end = (who: keyof typeof TOKEN | null, id: string) =>
      call("POST", who, `/mentor-substitutions/${id}/end`);

    // Who may not propose, and what is not a proposal.
    expect((await propose(null)).status).toBe(401);
    expect((await propose("vesna")).status).toBe(404);
    expect((await propose("ana")).status).toBe(404);
    expect((await propose("lea")).status).toBe(404);
    expect((await propose("marko", period, MISSING)).status).toBe(404);
    expect((await propose("marko", period, "nije-uuid")).status).toBe(422);
    expect((await propose("marko", { ...period, endsAt: period.startsAt })).status).toBe(422);
    expect((await propose("marko", { ...period, substituteId: MISSING })).status).toBe(404);

    // Marko proposes; nobody is told and Vesna sees nothing yet.
    const proposed = await propose("marko");
    expect(proposed.status).toBe(201);
    expect(proposed.body.status).toBe("pending");
    const id = proposed.body.substitutionId!;
    expect((await propose("marko")).status).toBe(409);
    expect((await call("GET", "vesna", "/mentor-substitutions")).body.substitutions).toEqual([]);
    expect(
      (await call("GET", "ana", "/notifications/mentor-substitutes")).body.notifications,
    ).toEqual([]);

    // Who may not decide.
    expect((await decide(null, id, "confirm")).status).toBe(401);
    expect((await decide("marko", id, "confirm")).status).toBe(403);
    expect((await decide("vesna", id, "confirm")).status).toBe(403);
    expect((await decide("lea", id, "confirm")).status).toBe(404);
    expect((await decide("iva", MISSING, "confirm")).status).toBe(404);
    expect((await decide("iva", id, "maybe")).status).toBe(422);

    // Iva confirms: the student is told once, on its own list, not on the generic inbox.
    const confirmed = await decide("iva", id.toUpperCase(), "confirm");
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toEqual({ substitutionId: id, status: "active" });
    expect((await decide("iva", id, "decline")).status).toBe(409);
    const told = await call("GET", "ana", "/notifications/mentor-substitutes");
    expect(told.status).toBe(200);
    expect(told.body.notifications).toHaveLength(1);
    expect(told.body.notifications?.[0]).toMatchObject({
      kind: "mentor_substitute",
      targetId: ms1,
      substituteName: { givenName: "Vesna", familyName: "Izmišljanić" },
      status: "active",
    });
    const generic = await call("GET", "ana", "/notifications");
    expect(generic.status).toBe(200);
    expect(
      (generic.body.notifications ?? []).filter((n) => n.kind === "mentor_substitute"),
    ).toEqual([]);

    // Each sees it in the own part; the administrator without the student; fak-b nothing.
    const parts = async (who: keyof typeof TOKEN) =>
      (await call("GET", who, "/mentor-substitutions")).body.substitutions?.map((s) => [
        s.part,
        s.status,
        s.studentId !== null,
      ]);
    expect(await parts("marko")).toEqual([["mentor", "active", true]]);
    expect(await parts("vesna")).toEqual([["substitute", "active", true]]);
    expect(await parts("ana")).toEqual([["student", "active", true]]);
    expect(await parts("iva")).toEqual([["admin", "active", false]]);
    expect(await parts("lea")).toEqual([]);

    // Only the mentor or an administrator ends it, once.
    expect((await end(null, id)).status).toBe(401);
    expect((await end("vesna", id)).status).toBe(404);
    expect((await end("ana", id)).status).toBe(404);
    expect((await end("lea", id)).status).toBe(404);
    expect((await end("marko", "nije-uuid")).status).toBe(404);
    const ended = await end("marko", id);
    expect(ended.status).toBe(200);
    expect(ended.body).toEqual({ substitutionId: id, status: "ended" });
    expect((await end("iva", id)).status).toBe(409);
    expect(await parts("vesna")).toEqual([["substitute", "ended", true]]);
    expect(
      (await call("GET", "ana", "/notifications/mentor-substitutes")).body.notifications?.[0]
        ?.status,
    ).toBe("ended");
  } finally {
    await server?.close();
    await db.close();
  }
});
