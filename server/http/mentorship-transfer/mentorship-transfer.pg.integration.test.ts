// NF-A-MENTOR-PRIJENOS-SRV (Ductus#2071): the transfer routes over the live database roles
// (ductus_app with the caller's session token), through the real HTTP pipeline. Proves what the
// fake store of index.integration.test.ts cannot: only an administrator of the institution
// previews and transfers, another institution's administrator finds nobody, the student is told
// once on the notice list of its own (and not on the generic inbox), a repeat moves nothing, and
// the role revocation names what the person still holds. Fixture tokens of institution.inc: A
// Vesna and B Marko (teachers of fak-a), C Iva (administrator of fak-a), D Ana (Marko mentors her
// master thesis), H Lea (administrator of fak-b). Every person and name is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createMentorshipTransferStore, type WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  createNotificationsRoutesFor,
  startServer,
} from "../index.ts";
import { createTeacherRoleRoutes } from "../teacher-roles/index.ts";

import { createMentorshipTransferRoutes } from "./index.ts";

type Body = {
  revoked?: boolean;
  pendingTransfer?: { mentorships: unknown[] };
  mentorships?: unknown;
  committees?: unknown;
  transferId?: unknown;
  notifications?: { kind: string }[];
  nextBefore?: unknown;
};

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = { vesna: "A", marko: "B", iva: "C", ana: "D", lea: "H" } as const;
const ID = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const VESNA = ID(1);
const MARKO = ID(2);
const MISSING = "00000000-0000-4000-8000-00000000dead";

it("previews and transfers a leaving mentor's work only for the institution's administrator, once", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    // mentorship.inc writes an assignment before its version, as the migration's own test does.
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      "SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED",
    );
    await db.exec(readFileSync(new URL("mentorship.inc", FIXTURES), "utf8"));
    await db.exec(
      "SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE",
    );
    await db.exec(`INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      VALUES (pg_temp.id('marko'), pg_temp.id('fak_a'), 'Marko', 'Izmišljenić'),
             (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Izmišljanić')`);
    const ms1 = (await db.query<{ id: string }>("SELECT pg_temp.id('ms1')::text AS id")).rows[0]!
      .id;

    // One connection: calls, the routes' fire-and-forget activity write included, run one at a time.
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
        ...createMentorshipTransferRoutes({
          store: createMentorshipTransferStore(withActor),
          recordActivity: async () => undefined,
        }),
        ...createTeacherRoleRoutes({ withActor, recordActivity: async () => undefined }),
        ...createNotificationsRoutesFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const cookie = (who: keyof typeof TOKEN | null) =>
      who === null ? {} : { cookie: `__Host-ductus_session=${TOKEN[who].repeat(43)}` };
    const call = async (
      method: "GET" | "POST",
      who: keyof typeof TOKEN | null,
      path: string,
      body?: unknown,
    ) => {
      const answer = await fetch(base + path, {
        method,
        headers: {
          ...cookie(who),
          ...(method === "POST"
            ? {
                origin: ORIGIN,
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
              }
            : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: answer.status, body: (await answer.json()) as Body };
    };
    const path = (id: string) => `/institution/teachers/${id}/mentorship-transfer`;
    const preview = (who: keyof typeof TOKEN | null, id: string) => call("GET", who, path(id));
    const transfer = (who: keyof typeof TOKEN | null, id: string, to: unknown) =>
      call("POST", who, path(id), { toTeacherId: to });

    // Who may not.
    expect((await preview(null, MARKO)).status).toBe(401);
    expect((await transfer(null, MARKO, VESNA)).status).toBe(401);
    expect((await preview("vesna", MARKO)).status).toBe(403);
    expect((await transfer("vesna", MARKO, VESNA)).status).toBe(403);
    expect((await preview("ana", MARKO)).status).toBe(403);
    expect((await preview("lea", MARKO)).status).toBe(404);
    expect((await transfer("lea", MARKO, VESNA)).status).toBe(404);
    expect((await preview("iva", MISSING)).status).toBe(404);
    expect((await preview("iva", "not-a-uuid")).status).toBe(422);
    expect((await transfer("iva", "not-a-uuid", VESNA)).status).toBe(422);
    expect((await transfer("iva", MARKO, "x")).status).toBe(422);
    expect((await transfer("iva", MARKO, MARKO)).status).toBe(422);

    // The revocation names what the person still holds; another institution's person has none.
    const stillMentors = await call(
      "POST",
      "iva",
      `/institution/teachers/${MARKO}/role-revocation`,
      {},
    );
    expect(stillMentors.status).toBe(200);
    expect(stillMentors.body.revoked).toBe(true);
    expect(stillMentors.body.pendingTransfer?.mentorships).toEqual([
      { mentorshipId: ms1, workType: "master_thesis", startedAt: expect.any(String) },
    ]);
    const foreign = await call("POST", "lea", `/institution/teachers/${MARKO}/role-revocation`, {});
    expect(foreign.status).toBe(200);
    expect(foreign.body).toEqual({ revoked: false });
    expect(foreign.body).not.toHaveProperty("pendingTransfer");

    // The preview of Marko, in any case of the id.
    const seen = await preview("iva", MARKO.toUpperCase());
    expect(seen.status).toBe(200);
    expect(seen.body.mentorships).toEqual([
      { mentorshipId: ms1, workType: "master_thesis", startedAt: expect.any(String) },
    ]);

    // Nobody is told before the transfer.
    expect((await call("GET", "ana", "/notifications/mentor-changes")).body.notifications).toEqual(
      [],
    );

    // The transfer moves the mentorship; the student is told once, on the list of its own.
    const moved = await transfer("iva", MARKO, VESNA.toUpperCase());
    expect(moved.status).toBe(200);
    expect(moved.body.mentorships).toBe(1);
    expect(moved.body.committees).toBe(0);
    expect(moved.body.transferId).toEqual(expect.any(String));
    expect((await preview("iva", MARKO)).body.mentorships).toEqual([]);
    const told = await call("GET", "ana", "/notifications/mentor-changes");
    expect(told.status).toBe(200);
    expect(told.body.notifications).toHaveLength(1);
    expect(told.body.notifications?.[0]).toMatchObject({
      kind: "mentor_changed",
      targetId: ms1,
      workType: "master_thesis",
      mentorName: { givenName: "Vesna", familyName: "Izmišljanić" },
    });
    expect(told.body.nextBefore).toBeNull();
    const generic = await call("GET", "ana", "/notifications");
    expect(generic.status).toBe(200);
    expect((generic.body.notifications ?? []).filter((n) => n.kind === "mentor_changed")).toEqual(
      [],
    );
    // Another student is told nothing.
    expect((await call("GET", "lea", "/notifications/mentor-changes")).body.notifications).toEqual(
      [],
    );

    // A repeat moves nothing and tells nobody again.
    expect((await transfer("iva", MARKO, VESNA)).body).toEqual({
      transferId: null,
      mentorships: 0,
      committees: 0,
    });
    expect(
      (await call("GET", "ana", "/notifications/mentor-changes")).body.notifications,
    ).toHaveLength(1);
    expect((await call("GET", null, "/notifications/mentor-changes")).status).toBe(401);
  } finally {
    await server?.close();
    await db.close();
  }
});
