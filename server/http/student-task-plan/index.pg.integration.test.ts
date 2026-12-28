import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createStudentTaskPlanRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const mentorship = readFileSync(new URL("mentorship.inc", FIXTURES), "utf8");
const z1 = "00000000-0000-4000-8000-0000000000a1";
const z2 = "00000000-0000-4000-8000-0000000000a2";
const zm1 = "00000000-0000-4000-8000-0000000000b1";
const zm2 = "00000000-0000-4000-8000-0000000000b2";
const origin = "https://ductura.example.invalid";
const STEPS = [
  { id: "s1", text: "Izmišljeni korak", done: false, day: "2027-01-05" },
  { id: "s2", text: "Drugi korak", done: true },
];

it("keeps each student's own plan of steps, at its version, and works a plan back from the deadline", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    await db.exec(mentorship);
    const { rows: actors } = await db.query<{ name: string; token: string }>(
      "SELECT name, token FROM tok",
    );
    const tokens = new Map(actors.map(({ name, token }) => [name, token]));
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              const { rows } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
        }
      });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: origin }),
      databases: createDatabases(),
      routes: createStudentTaskPlanRoutesFor({ withActor }),
    });
    const call = async (
      actor: string,
      assignment: string,
      method: "GET" | "PUT",
      tail = "",
      body?: unknown,
    ) => {
      const token = tokens.get(actor);
      const response = await fetch(
        `http://127.0.0.1:${server!.port}/api/v1/student/assignments/${assignment}/plan${tail}`,
        {
          method,
          headers: {
            ...(token ? { cookie: `__Host-ductus_session=${token}` } : {}),
            "sec-fetch-site": "same-origin",
            ...(method === "PUT" ? { origin, "content-type": "application/json" } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      return { status: response.status, json: (await response.json()) as unknown };
    };

    // Never written: no steps, version "0".
    expect(await call("ana", z1, "GET")).toEqual({
      status: 200,
      json: { steps: [], stateVersion: "0" },
    });
    // The first write is at "0"; a second write at "0" is a conflict that wrote nothing.
    expect(await call("ana", z1, "PUT", "", { expectedStateVersion: "0", steps: STEPS })).toEqual({
      status: 200,
      json: { steps: STEPS, stateVersion: "1" },
    });
    expect(
      (await call("ana", z1, "PUT", "", { expectedStateVersion: "0", steps: [] })).status,
    ).toBe(409);
    expect(await call("ana", z1, "GET")).toEqual({
      status: 200,
      json: { steps: STEPS, stateVersion: "1" },
    });
    // Emptying keeps the version going up.
    expect(await call("ana", z1, "PUT", "", { expectedStateVersion: "1", steps: [] })).toEqual({
      status: 200,
      json: { steps: [], stateVersion: "2" },
    });
    // Dora of the same course has her own plan, never Ana's.
    expect(await call("dora", z1, "GET")).toEqual({
      status: 200,
      json: { steps: [], stateVersion: "0" },
    });
    expect(
      (await call("dora", z1, "PUT", "", { expectedStateVersion: "0", steps: [STEPS[1]] })).status,
    ).toBe(200);
    expect(((await call("ana", z1, "GET")).json as { stateVersion: string }).stateVersion).toBe(
      "2",
    );
    // The database refuses a text the contract pattern cannot: a control character is 422.
    expect(
      (
        await call("ana", z1, "PUT", "", {
          expectedStateVersion: "2",
          steps: [{ id: "a", text: "T\u0007", done: false }],
        })
      ).status,
    ).toBe(422);
    // A teacher of K1, another institution, no course, another course, an unknown id: the same 404.
    for (const [actor, assignment] of [
      ["vesna", z1],
      ["tomo", z1],
      ["boris", z1],
      ["ana", z2],
      ["ana", "00000000-0000-4000-8000-00000000ffff"],
    ] as const) {
      expect(await call(actor, assignment, "GET"), `${actor} ${assignment} GET`).toMatchObject({
        status: 404,
      });
      expect(
        (await call(actor, assignment, "PUT", "", { expectedStateVersion: "0", steps: [] })).status,
        `${actor} ${assignment} PUT`,
      ).toBe(404);
      expect(
        (await call(actor, assignment, "GET", "/suggestion?wordGoal=100")).status,
        `${actor} ${assignment} suggestion`,
      ).toBe(404);
    }
    // Ana's mentored thesis, which has no course: a plan of its own, and none for anyone else.
    expect(await call("ana", zm1, "PUT", "", { expectedStateVersion: "0", steps: STEPS })).toEqual({
      status: 200,
      json: { steps: STEPS, stateVersion: "1" },
    });
    expect(await call("ana", zm1, "GET")).toEqual({
      status: 200,
      json: { steps: STEPS, stateVersion: "1" },
    });
    expect((await call("ana", zm1, "GET", "/suggestion?wordGoal=100")).json).toMatchObject({
      status: "planned",
      wordGoal: 100,
    });
    // Her mentor, another student and, for zm2, the student of a mentorship that ended.
    for (const [actor, assignment] of [
      ["marko", zm1],
      ["dora", zm1],
      ["dora", zm2],
    ] as const) {
      for (const [method, tail, body] of [
        ["GET", "", undefined],
        ["PUT", "", { expectedStateVersion: "0", steps: [] }],
        ["GET", "/suggestion?wordGoal=100", undefined],
      ] as const)
        expect(
          (await call(actor, assignment, method, tail, body)).status,
          `${actor} ${assignment} ${method} ${tail}`,
        ).toBe(404);
    }
    // No session: 401.
    expect((await call("nobody", z1, "GET")).status).toBe(401);
    expect(
      (await call("nobody", z1, "PUT", "", { expectedStateVersion: "0", steps: [] })).status,
    ).toBe(401);

    // The automatic plan: from today to Ana's deadline day, the last step on it and at the goal.
    const { rows } = await db.query<{ today: string; deadline: string }>(
      `SELECT to_char((now() AT TIME ZONE 'Europe/Zagreb')::date, 'YYYY-MM-DD') AS today,
              to_char(institution.effective_due_at($1, pg_temp.id('ana')) AT TIME ZONE 'Europe/Zagreb', 'YYYY-MM-DD') AS deadline`,
      [z1],
    );
    const { today, deadline } = rows[0]!;
    const suggestion = await call("ana", z1, "GET", "/suggestion?wordGoal=1000");
    expect(suggestion.status).toBe(200);
    const body = suggestion.json as {
      status: string;
      today: string;
      deadlineDay: string;
      steps?: { day: string; words: number }[];
    };
    expect(body.today).toBe(today);
    expect(body.deadlineDay).toBe(deadline);
    if (deadline < today) {
      expect(body.status).toBe("deadline_passed");
    } else {
      expect(body.status).toBe("planned");
      expect(body.steps?.at(-1)).toEqual({ day: deadline, words: 1000 });
      expect((body.steps?.[0]?.day ?? "") >= today).toBe(true);
    }
    // Without a goal in the query or in the assignment: no_goal.
    expect((await call("ana", z1, "GET", "/suggestion")).json).toMatchObject({ status: "no_goal" });
  } finally {
    await server?.close();
    await db.close();
  }
});
