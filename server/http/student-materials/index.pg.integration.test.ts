import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createStudentMaterialsRouteFor } from "./index.ts";

// SRV-STU-GRADIVO-SVE (Ductus#2071): through HTTP and ductus_app on the real functions
// (institution.student_enrollments and institution.course_weekly_plan), the student lists the
// materials of their own courses only: not a course they left, not another course of the
// institution, not another institution's, and a teacher of the course gets nothing. Every person,
// course and material is invented (db/main/tests/fixtures/institution.inc).
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K2 = "00000000-0000-4000-8000-0000000000c2";
const K3 = "00000000-0000-4000-8000-0000000000c3";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const FAK_B = "00000000-0000-4000-8000-00000000000b";
const W1 = "00000000-0000-4000-8000-0000000d0001";
const W2 = "00000000-0000-4000-8000-0000000d0002";
const W_K2 = "00000000-0000-4000-8000-0000000d0003";
const W_K3 = "00000000-0000-4000-8000-0000000d0004";
const FILE = "00000000-0000-4000-8000-0000000f0001";
const LINK = "00000000-0000-4000-8000-0000000f0002";
const REMOVED = "00000000-0000-4000-8000-0000000f0003";
const OF_K2 = "00000000-0000-4000-8000-0000000f0004";
const OF_K3 = "00000000-0000-4000-8000-0000000f0005";
const SHA = "a".repeat(64);

it("lists the materials of the caller's own courses only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    await db.query(
      `INSERT INTO institution.course_week (id, institution_id, course_id, week_number)
       VALUES ($1, $3, $4, 2), ($2, $3, $4, 5), ($5, $3, $6, 1), ($7, $8, $9, 1)`,
      [W1, W2, FAK_A, K1, W_K2, K2, W_K3, FAK_B, K3],
    );
    // Week 5 of K1 holds a link added first; week 2 a file and a removed file. Then K2 and K3.
    await db.query(
      `INSERT INTO institution.course_week_material
         (id, institution_id, course_id, week_id, kind, title, file_name, media_type, byte_size,
          sha256, storage_ref, link_url, added_by, added_at, removed_by, removed_at)
       VALUES
         ($1, $6, $7, $9, 'literature', 'Izmišljeni članak', NULL, NULL, NULL, NULL, NULL,
          'https://izvori.example.invalid/clanak', pg_temp.id('vesna'), now() - interval '2 days', NULL, NULL),
         ($2, $6, $7, $8, 'presentation', 'Izmišljena predavanja', 'uvod.pdf', 'application/pdf', 20,
          $14, 'izmisljeno/uvod', NULL, pg_temp.id('vesna'), now() - interval '1 day', NULL, NULL),
         ($3, $6, $7, $8, 'presentation', 'Uklonjeno', 'staro.pdf', 'application/pdf', 20,
          $14, 'izmisljeno/staro', NULL, pg_temp.id('vesna'), now() - interval '1 day',
          pg_temp.id('vesna'), now()),
         ($4, $6, $10, $11, 'literature', 'Tuđi kolegij', NULL, NULL, NULL, NULL, NULL,
          'https://izvori.example.invalid/k2', pg_temp.id('marko'), now(), NULL, NULL),
         ($5, $12, $13, $15, 'literature', 'Druga ustanova', NULL, NULL, NULL, NULL, NULL,
          'https://izvori.example.invalid/k3', pg_temp.id('petra'), now(), NULL, NULL)`,
      [LINK, FILE, REMOVED, OF_K2, OF_K3, FAK_A, K1, W1, W2, K2, W_K2, FAK_B, K3, SHA, W_K3],
    );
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
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      databases: createDatabases(),
      routes: [createStudentMaterialsRouteFor({ withActor })],
    });
    const read = (actor: string) =>
      fetch(`http://127.0.0.1:${server!.port}/api/v1/student/materials`, {
        headers: tokens.get(actor)
          ? {
              cookie: `__Host-ductus_session=${tokens.get(actor)}`,
              "sec-fetch-site": "same-origin",
            }
          : {},
      });
    const list = async (actor: string) => {
      const response = await read(actor);
      expect(response.status, actor).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return ((await response.json()) as { courses: unknown[] }).courses;
    };

    const k1 = [
      {
        courseId: K1,
        materials: [
          {
            materialId: FILE,
            kind: "presentation",
            title: "Izmišljena predavanja",
            url: `/api/v1/courses/${K1}/weekly-plan/materials/${FILE}`,
          },
          {
            materialId: LINK,
            kind: "literature",
            title: "Izmišljeni članak",
            url: "https://izvori.example.invalid/clanak",
          },
        ],
      },
    ];
    // Week 2 before week 5, the removed file left out, nothing of K2 or K3.
    expect(await list("ana")).toEqual(k1);
    expect(await list("dora")).toEqual(k1);
    // Another institution: K3 only.
    expect(await list("tomo")).toEqual([
      {
        courseId: K3,
        materials: [
          {
            materialId: OF_K3,
            kind: "literature",
            title: "Druga ustanova",
            url: "https://izvori.example.invalid/k3",
          },
        ],
      },
    ]);
    // The course's teachers, an administrator and a student in no course: an empty list.
    for (const actor of ["vesna", "marko", "petra", "iva", "boris"]) {
      expect(await list(actor), actor).toEqual([]);
    }
    // Dora leaves K1: its materials leave her list.
    await db.query(
      `UPDATE institution.course_member SET member_to = now(), removed_by = pg_temp.id('vesna')
        WHERE course_id = $1 AND user_id = pg_temp.id('dora') AND role = 'student'`,
      [K1],
    );
    expect(await list("dora")).toEqual([]);
    expect(await list("ana")).toEqual(k1);
    // No session, an expired and an unknown one: 401.
    for (const actor of ["anon", "expired", "unknown"]) {
      expect((await read(actor)).status, actor).toBe(401);
    }
  } finally {
    await server?.close();
    await db.close();
  }
});
