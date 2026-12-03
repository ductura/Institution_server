import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import { createStudentWorkRoutesFor } from "../student-work/index.ts";

import { createFacultyExamTermRoutesFor } from "./index.ts";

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
