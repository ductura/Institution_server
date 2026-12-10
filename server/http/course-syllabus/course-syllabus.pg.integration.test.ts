// KOL-SILABUS-SRV acceptance over HTTP on the real functions in PostgreSQL (migration 20261221880000):
// (1) a member of the teaching team enters the syllabus and a student of the course reads exactly it;
// (2) the same syllabus again changes nothing, not even when it was entered; (3) the holder changes
// it and is recorded as holder; (4) what the database refuses is 422 and changes nothing; (5) a
// student, a teacher of another course and an administrator get 403 on the teacher routes, another
// institution and an unknown course 404, no session 401; a teacher and another student read 404 on
// the student route; (6) an empty syllabus removes it. Every person, course and text is invented;
// the people and K1 to K3 are those of the shared pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseSyllabusRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of K1
const MARKO = "B"; // teacher of K2
const IVA = "C"; // administrator of fak-a
const ANA = "D"; // student in K1
const PETRA = "I"; // teacher of K3 of fak-b
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K3 = "00000000-0000-4000-8000-0000000000c3";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const MARKO_ID = "00000000-0000-4000-8000-000000000102";
const IVA_ID = "00000000-0000-4000-8000-000000000103";

const EMPTY = { summary: null, outcomes: [], units: [], gradingNote: null };
const SYLLABUS = {
  summary: "Izmišljeni sažetak.",
  outcomes: ["Razlikovati vrste tekstova.", "Pravilno navoditi izvore."],
  units: [
    { title: "Uvod", week: 1, hours: 4, description: "Izmišljeni opis." },
    { title: "Izvori", week: null, hours: 1.5, description: null },
  ],
  gradingNote: "Vidi „Kako se polaže”.",
};

it("only the holder and the team of a course enter its syllabus, and the student reads it", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    const withActor: WithActor = async (token, run) => {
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
    };
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createCourseSyllabusRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const cookie = (actor: string | null): Record<string, string> =>
      actor === null ? {} : { cookie: `__Host-ductus_session=${actor.repeat(43)}` };
    const get = async (who: "student" | "teacher", actor: string | null, course: string) => {
      const got = await fetch(`${base}/${who}/courses/${course}/syllabus`, {
        headers: { "sec-fetch-site": "same-origin", ...cookie(actor) },
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const put = async (actor: string | null, course: string, syllabus: unknown) => {
      const got = await fetch(`${base}/teacher/courses/${course}/syllabus`, {
        method: "PUT",
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          ...cookie(actor),
        },
        body: JSON.stringify(syllabus),
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };

    // (1) None yet; Vesna, of the team of K1, enters it; Ana reads exactly it.
    expect(await get("teacher", VESNA, K1)).toEqual({
      status: 200,
      body: { courseId: K1, syllabus: null },
    });
    expect((await get("student", ANA, K1)).body).toEqual({ courseId: K1, syllabus: null });
    const first = await put(VESNA, K1, SYLLABUS);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      courseId: K1,
      syllabus: {
        ...SYLLABUS,
        source: "teacher",
        enteredByRole: "teacher",
        enteredAt: expect.any(String),
      },
    });
    expect((await get("teacher", VESNA, K1)).body).toEqual(first.body);
    expect((await get("student", ANA, K1)).body).toEqual(first.body);

    // (2) The same syllabus again: nothing changes, not even when it was entered.
    await db.exec(
      `UPDATE institution.course_syllabus SET entered_at = '2026-12-01 09:30:00+00' WHERE course_id = '${K1}'`,
    );
    const again = await put(VESNA, K1, SYLLABUS);
    expect(again.body.syllabus).toMatchObject({
      enteredByRole: "teacher",
      enteredAt: "2026-12-01T09:30:00.000Z",
    });

    // (3) Marko becomes the holder of K1 and changes the summary.
    await db.exec(`INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
      VALUES ('${K1}', '${FAK_A}', '${MARKO_ID}', '${IVA_ID}')`);
    const changed = await put(MARKO, K1, { ...SYLLABUS, summary: "Drugi sažetak." });
    expect(changed.body.syllabus).toMatchObject({
      summary: "Drugi sažetak.",
      enteredByRole: "holder",
    });

    // (4) What the contract or the database refuses is 422 and changes nothing: an invisible
    // character is the database's refusal, 251 characters outside the BMP the contract's.
    expect((await put(VESNA, K1, { ...SYLLABUS, summary: "a​b" })).status).toBe(422);
    expect((await put(VESNA, K1, { ...SYLLABUS, outcomes: ["😀".repeat(251)] })).status).toBe(422);
    expect((await get("teacher", VESNA, K1)).body.syllabus).toMatchObject({
      summary: "Drugi sažetak.",
    });

    // (5) Who else: student 403, administrator 403, another
    // institution and an unknown course 404, no session 401; on the student route a teacher and a
    // student of no membership read 404.
    for (const actor of [ANA, IVA]) {
      expect((await get("teacher", actor, K1)).status).toBe(403);
      expect((await put(actor, K1, SYLLABUS)).status).toBe(403);
    }
    expect((await get("teacher", PETRA, K1)).status).toBe(404);
    expect((await put(PETRA, K1, SYLLABUS)).status).toBe(404);
    expect((await get("teacher", VESNA, K3)).status).toBe(404);
    expect((await get("teacher", VESNA, "00000000-0000-4000-8000-00000000ffff")).status).toBe(404);
    expect((await get("teacher", null, K1)).status).toBe(401);
    expect((await put(null, K1, SYLLABUS)).status).toBe(401);
    expect((await get("student", VESNA, K1)).status).toBe(404);
    expect((await get("student", PETRA, K1)).status).toBe(404);
    expect((await get("student", ANA, K3)).status).toBe(404);
    expect((await get("student", null, K1)).status).toBe(401);

    // (6) An empty syllabus removes it.
    expect((await put(MARKO, K1, EMPTY)).body).toEqual({ courseId: K1, syllabus: null });
    expect((await get("student", ANA, K1)).body).toEqual({ courseId: K1, syllabus: null });
  } finally {
    await server?.close();
    await db.close();
  }
}, 60_000);
