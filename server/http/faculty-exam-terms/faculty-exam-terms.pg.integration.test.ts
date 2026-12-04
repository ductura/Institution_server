import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import { createStudentWorkRoutesFor } from "../student-work/index.ts";

import { createFacultyExamTermRoutesFor, createFacultyExamTermV2RoutesFor } from "./index.ts";

// SRV-ED-ROK-FAKULTETA acceptance over the live database roles. Fixture
// (institution.inc): Iva (C) administrator and Ana (D) student in K1 of fak-a,
// Vesna (A) teacher of K1; Lea (H) administrator and Tomo (J) student of fak-b.
// Only fak-a has an evidence domain, so Ana starts a work of Z1. Every term,
// name and link is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

it("the administrator enters and withdraws terms; the student reads the nearest one", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(`INSERT INTO evidence.domain (id, institution_id, region)
      VALUES ('00000000-0000-4000-8000-0000000e70d1', pg_temp.id('fak_a'), 'eu-central-1')`);
    const days = (
      await db.query<{ in10: string; in40: string; past: string; z1: string }>(
        `SELECT to_char((now() AT TIME ZONE 'Europe/Zagreb')::date + 10, 'YYYY-MM-DD') AS in10,
                to_char((now() AT TIME ZONE 'Europe/Zagreb')::date + 40, 'YYYY-MM-DD') AS in40,
                to_char((now() AT TIME ZONE 'Europe/Zagreb')::date - 1, 'YYYY-MM-DD') AS past,
                pg_temp.id('z1')::text AS z1`,
      )
    ).rows[0]!;

    const withActor: WithActor = async (token, run) => {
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
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createFacultyExamTermRoutesFor({ withActor }),
        ...createStudentWorkRoutesFor({ withActor }),
      ],
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1`;
      const cookie = (actor: string) => `__Host-ductus_session=${actor.repeat(43)}`;
      const writing = (actor: string) => ({
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        cookie: cookie(actor),
      });
      const add = async (actor: string, body: Record<string, string>) => {
        const response = await fetch(`${base}/institution/faculty-exam-terms`, {
          method: "POST",
          headers: { ...writing(actor), "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return {
          status: response.status,
          body: (await response.json()) as Record<string, unknown>,
        };
      };
      const list = async (actor: string) => {
        const response = await fetch(`${base}/institution/faculty-exam-terms`, {
          headers: { cookie: cookie(actor) },
        });
        return {
          status: response.status,
          body: (await response.json()) as Record<string, unknown>,
        };
      };
      const withdraw = async (actor: string, termId: string) =>
        (
          await fetch(`${base}/institution/faculty-exam-terms/${termId}`, {
            method: "DELETE",
            headers: writing(actor),
          })
        ).status;
      const nearest = async (actor: string) => {
        const response = await fetch(`${base}/student/works`, {
          headers: { cookie: cookie(actor) },
        });
        const works = ((await response.json()) as { works: Record<string, unknown>[] }).works;
        return works.map((work) => work.facultyExamTerm);
      };
      const SOURCE = "https://fakultet-a.example.invalid/studij/ispitni-rokovi";

      // Ana starts her work; nothing is entered yet.
      const started = await fetch(`${base}/assignments/${days.z1}/start`, {
        method: "POST",
        headers: writing("D"),
      });
      expect(started.status).toBe(200);
      expect(await nearest("D")).toEqual([null]);

      // Only the administrator enters; a retry answers the same id.
      const autumn = await add("C", {
        name: "Jesenski ispitni rok",
        startsOn: days.in10,
        sourceUrl: SOURCE,
      });
      expect(autumn).toEqual({
        status: 201,
        body: { termId: expect.stringMatching(/^[0-9a-f-]{36}$/u) },
      });
      expect(
        await add("C", { name: "Jesenski ispitni rok", startsOn: days.in10, sourceUrl: SOURCE }),
      ).toEqual(autumn);
      expect(
        (
          await add("C", {
            name: "Jesenski ispitni rok",
            startsOn: days.in10,
            sourceUrl: `${SOURCE}#drugo`,
          })
        ).status,
      ).toBe(409);
      expect(
        (await add("C", { name: "Ljetni ispitni rok", startsOn: days.in40, sourceUrl: SOURCE }))
          .status,
      ).toBe(201);
      expect(
        (await add("C", { name: "Prošli rok", startsOn: days.past, sourceUrl: SOURCE })).status,
      ).toBe(201);
      for (const actor of ["A", "D", "J"]) {
        expect(
          (await add(actor, { name: "Rok", startsOn: days.in10, sourceUrl: SOURCE })).status,
        ).toBe(403);
        expect((await list(actor)).status).toBe(403);
      }
      expect(
        (await add("C", { name: "Rok", startsOn: "2027-02-30", sourceUrl: SOURCE })).status,
      ).toBe(422);

      const listed = await list("C");
      expect(listed.status).toBe(200);
      expect(
        (listed.body.terms as { name: string; startsOn: string }[]).map((t) => t.name),
      ).toEqual(["Prošli rok", "Jesenski ispitni rok", "Ljetni ispitni rok"]);
      expect(await list("H")).toEqual({ status: 200, body: { terms: [] } });

      // Ana reads the nearest term that has not passed, with its source.
      expect(await nearest("D")).toEqual([
        { name: "Jesenski ispitni rok", startsOn: days.in10, sourceUrl: SOURCE },
      ]);
      expect(days.in10).toMatch(DAY);

      // Another institution's administrator finds no such term; Iva withdraws it once.
      const termId = autumn.body.termId as string;
      expect(await withdraw("H", termId)).toBe(404);
      expect(await withdraw("D", termId)).toBe(403);
      expect(await withdraw("C", "not-a-term")).toBe(404);
      expect(await withdraw("C", termId)).toBe(204);
      expect(await withdraw("C", termId)).toBe(404);
      expect(await nearest("D")).toEqual([
        { name: "Ljetni ispitni rok", startsOn: days.in40, sourceUrl: SOURCE },
      ]);
      expect((await list("C")).body.terms).toHaveLength(2);
      expect(await withdraw("X", termId)).toBe(401);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});

// SRV-ROK-V2 acceptance over the live database roles, through HTTP. Days are
// relative to today in Zagreb, so the period is current whenever this runs.
it("v2: periods and written windows are entered, read by the student and withdrawn together", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(`INSERT INTO evidence.domain (id, institution_id, region)
      VALUES ('00000000-0000-4000-8000-0000000e70d1', pg_temp.id('fak_a'), 'eu-central-1')`);
    const d = (
      await db.query<Record<"m1" | "p5" | "p2" | "p10" | "p12" | "p20" | "p25" | "z1", string>>(
        `WITH t AS (SELECT (now() AT TIME ZONE 'Europe/Zagreb')::date AS today)
         SELECT to_char(today - 1, 'YYYY-MM-DD') AS m1, to_char(today + 5, 'YYYY-MM-DD') AS p5,
                to_char(today + 2, 'YYYY-MM-DD') AS p2, to_char(today + 10, 'YYYY-MM-DD') AS p10,
                to_char(today + 12, 'YYYY-MM-DD') AS p12, to_char(today + 20, 'YYYY-MM-DD') AS p20,
                to_char(today + 25, 'YYYY-MM-DD') AS p25, pg_temp.id('z1')::text AS z1
           FROM t`,
      )
    ).rows[0]!;

    const withActor: WithActor = async (token, run) => {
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
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createFacultyExamTermRoutesFor({ withActor }),
        ...createFacultyExamTermV2RoutesFor({ withActor }),
        ...createStudentWorkRoutesFor({ withActor }),
      ],
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1/institution/faculty-exam-terms`;
      const cookie = (actor: string) => `__Host-ductus_session=${actor.repeat(43)}`;
      const writing = (actor: string) => ({
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        cookie: cookie(actor),
      });
      type Answer = { status: number; body: Record<string, unknown> };
      const answer = async (response: Response): Promise<Answer> => ({
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      });
      const post = async (path: string, actor: string, body: Record<string, unknown>) =>
        answer(
          await fetch(`${base}${path}`, {
            method: "POST",
            headers: { ...writing(actor), "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        );
      const get = async (path: string, actor: string) =>
        answer(await fetch(`${base}${path}`, { headers: { cookie: cookie(actor) } }));
      const withdraw = async (actor: string, termId: string) =>
        (await fetch(`${base}/${termId}`, { method: "DELETE", headers: writing(actor) })).status;
      const nearest = async (actor: string) => {
        const response = await fetch(`http://127.0.0.1:${server.port}/api/v1/student/works`, {
          headers: { cookie: cookie(actor) },
        });
        const works = ((await response.json()) as { works: Record<string, unknown>[] }).works;
        return works.map((work) => work.facultyExamTerm);
      };
      const SOURCE = "https://fakultet-a.example.invalid/studij/ispitni-rokovi";
      const NOTE = "Kolegiji zimskog semestra; svi studiji.";
      const UUID = expect.stringMatching(/^[0-9a-f-]{36}$/u);

      expect(
        (
          await fetch(`http://127.0.0.1:${server.port}/api/v1/assignments/${d.z1}/start`, {
            method: "POST",
            headers: writing("D"),
          })
        ).status,
      ).toBe(200);

      // Iva enters a period that is current, and two written windows.
      const periodBody = {
        name: "Zimski ispitni rok",
        startsOn: d.m1,
        endsOn: d.p20,
        kind: "regular",
        scopeNote: NOTE,
        sourceUrl: SOURCE,
      };
      const period = await post("-v2", "C", periodBody);
      expect(period).toEqual({ status: 201, body: { termId: UUID } });
      const periodId = period.body.termId as string;
      const first = {
        name: "Pisani dio, 1. termin",
        startsOn: d.m1, // the day the period starts
        endsOn: d.p2,
        kind: "regular",
        granularity: "written_window",
        parentTermId: periodId,
        sourceUrl: SOURCE,
      };
      const second = {
        ...first,
        name: "Pisani dio, 2. termin",
        startsOn: d.p10,
        endsOn: d.p12,
        scopeNote: "Samo pisani dio.",
      };
      const firstAdded = await post("-v2", "C", first);
      expect(firstAdded).toEqual({ status: 201, body: { termId: UUID } });
      const secondAdded = await post("-v2", "C", second);
      expect(secondAdded.status).toBe(201);

      // A retry answers the same id; a changed end is a conflict.
      expect(await post("-v2", "C", periodBody)).toEqual(period);
      expect(await post("-v2", "C", first)).toEqual(firstAdded);
      expect((await post("-v2", "C", { ...periodBody, endsOn: d.p25 })).status).toBe(409);
      // A window outside its period is invalid; a parent of another institution is not found.
      expect(
        (await post("-v2", "C", { ...second, name: "Izvan roka", startsOn: d.p20, endsOn: d.p25 }))
          .status,
      ).toBe(422);
      const leas = await post("-v2", "H", {
        name: "Zimski ispitni rok",
        startsOn: d.p10,
        endsOn: d.p20,
        kind: "regular",
        sourceUrl: "https://fakultet-b.example.invalid/ispiti",
      });
      expect(leas.status).toBe(201);
      expect(
        (
          await post("-v2", "C", {
            ...second,
            name: "Tuđi roditelj",
            parentTermId: leas.body.termId,
          })
        ).status,
      ).toBe(404);

      // Who may: Vesna (teacher), Ana and Tomo (students) are no administrators.
      for (const actor of ["A", "D", "J"]) {
        expect((await post("-v2", actor, periodBody)).status).toBe(403);
        expect((await get("-v2", actor)).status).toBe(403);
      }
      expect((await get("-v2", "X")).status).toBe(401);
      expect((await get("-v2/student", "X")).status).toBe(401);

      const listed = await get("-v2", "C");
      expect(listed.status).toBe(200);
      expect(listed.body.terms).toEqual([
        // By day, then name: the window "Pisani dio …" before its period "Zimski …" of the same day.
        expect.objectContaining({
          termId: firstAdded.body.termId,
          parentTermId: periodId,
          granularity: "written_window",
          startsOn: d.m1,
          endsOn: d.p2,
        }),
        expect.objectContaining({
          termId: periodId,
          parentTermId: null,
          granularity: "period",
          endsOn: d.p20,
          kind: "regular",
          scopeNote: NOTE,
        }),
        expect.objectContaining({
          termId: secondAdded.body.termId,
          parentTermId: periodId,
          startsOn: d.p10,
          scopeNote: "Samo pisani dio.",
        }),
      ]);

      // v1 sees the v2 period start-only; the same day, name and source in v1 is a conflict.
      const v1 = await get("", "C");
      expect(v1.body.terms).toContainEqual({
        termId: periodId,
        name: "Zimski ispitni rok",
        startsOn: d.m1,
        sourceUrl: SOURCE,
        addedAt: expect.stringMatching(/Z$/u),
      });
      expect(
        (await post("", "C", { name: "Zimski ispitni rok", startsOn: d.m1, sourceUrl: SOURCE }))
          .status,
      ).toBe(409);
      // A v1 term still works, and the student's work shows it unchanged in shape.
      const legacy = await post("", "C", {
        name: "Ljetni ispitni rok",
        startsOn: d.p5,
        sourceUrl: SOURCE,
      });
      expect(legacy.status).toBe(201);
      expect(await nearest("D")).toEqual([
        { name: "Ljetni ispitni rok", startsOn: d.p5, sourceUrl: SOURCE },
      ]);

      // Ana: the current period is primary, with both windows in order; the legacy term is upcoming
      // and never listed beside a current one.
      const student = await get("-v2/student", "D");
      expect(student.status).toBe(200);
      expect(student.body).toEqual({
        primary: {
          name: "Zimski ispitni rok",
          startsOn: d.m1,
          endsOn: d.p20,
          kind: "regular",
          state: "current",
          sourceUrl: SOURCE,
          scopeNote: NOTE,
          writtenWindows: [
            {
              name: "Pisani dio, 1. termin",
              startsOn: d.m1,
              endsOn: d.p2,
              state: "current",
              sourceUrl: SOURCE,
              scopeNote: null,
            },
            {
              name: "Pisani dio, 2. termin",
              startsOn: d.p10,
              endsOn: d.p12,
              state: "upcoming",
              sourceUrl: SOURCE,
              scopeNote: "Samo pisani dio.",
            },
          ],
        },
        alsoCurrent: [],
      });
      // Tomo sees only his own institution's period; a teacher and an administrator are no students.
      expect((await get("-v2/student", "J")).body.primary).toMatchObject({
        name: "Zimski ispitni rok",
        startsOn: d.p10,
        state: "upcoming",
        writtenWindows: [],
      });
      for (const actor of ["A", "C"]) {
        expect((await get("-v2/student", actor)).status).toBe(404);
      }

      // Withdrawing the period withdraws its windows with it.
      expect(await withdraw("H", periodId)).toBe(404);
      expect(await withdraw("C", periodId)).toBe(204);
      expect(await withdraw("C", periodId)).toBe(404);
      expect(await withdraw("C", firstAdded.body.termId as string)).toBe(404);
      expect(await withdraw("C", secondAdded.body.termId as string)).toBe(404);
      expect((await get("-v2", "C")).body.terms).toEqual([
        expect.objectContaining({ termId: legacy.body.termId, endsOn: null, kind: null }),
      ]);
      const after = await get("-v2/student", "D");
      expect(after.body.primary).toMatchObject({
        name: "Ljetni ispitni rok",
        endsOn: null,
        kind: null,
        state: "upcoming",
        writtenWindows: [],
      });
      expect(after.body.alsoCurrent).toEqual([]);
      expect(JSON.stringify(after.body)).not.toContain("Pisani dio");
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
