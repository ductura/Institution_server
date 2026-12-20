// NAS-KOLEGIJ-SRV acceptance over HTTP on the real functions in PostgreSQL (migration
// 20261221280000): (1) a teacher opens a course in their institution and gets its enrolment code
// once; (2) the same name and year, in another case, is offered to another teacher instead of a
// second course; (3) a student and an administrator without the teacher role are 403; (4) the
// administrator of the institution sees the opening, another institution's does not; (5) the
// administrator merges it into an existing course of the same year, the members move, and a
// second, different resolution is 409; another institution's administrator gets 404. Every
// person, course and text is invented; the people and K1 to K3 are those of the shared pgTAP
// fixture. AI-RAZINE-KOLEGIJ-SRV adds the level a teacher may choose when opening.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseOpeningRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of K1
const MARKO = "B"; // teacher of K2
const IVA = "C"; // administrator of fak-a, no teacher role
const ANA = "D"; // student in K1
const LEA = "H"; // administrator of fak-b
const MARKO_ID = "00000000-0000-4000-8000-000000000102";
const K2 = "00000000-0000-4000-8000-0000000000c2";
const K3 = "00000000-0000-4000-8000-0000000000c3";
const BODY = { name: "Izmišljeni seminar", academicYear: "2026/2027", aiPolicy: "encouraged" };

it("a teacher opens a course as a fallback and the administrator merges it", async () => {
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
      routes: createCourseOpeningRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const headers = (actor: string) => ({
      cookie: `__Host-ductus_session=${actor.repeat(43)}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });
    const open = (actor: string, body: Record<string, unknown>) =>
      fetch(`${base}/teacher/course-openings`, {
        method: "POST",
        headers: headers(actor),
        body: JSON.stringify(body),
      });
    const list = async (actor: string) => {
      const got = await fetch(`${base}/institution/admin/course-openings`, {
        headers: headers(actor),
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const resolve = (actor: string, courseId: string, body: Record<string, unknown>) =>
      fetch(`${base}/institution/admin/course-openings/${courseId}/resolution`, {
        method: "POST",
        headers: headers(actor),
        body: JSON.stringify(body),
      });
    const courses = async () =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM institution.course")).rows[0]!
        .n;
    const before = await courses();

    // (3) a student and an administrator without the teacher role.
    for (const actor of [ANA, IVA]) {
      const got = await open(actor, BODY);
      expect(got.status, actor).toBe(403);
    }
    expect(await courses()).toBe(before);

    // (1) Marko opens the course and gets its code once.
    const made = await open(MARKO, BODY);
    expect(made.status).toBe(201);
    expect(made.headers.get("cache-control")).toBe("no-store");
    const created = (await made.json()) as Record<string, string>;
    expect(created).toMatchObject({
      outcome: "created",
      name: BODY.name,
      academicYear: BODY.academicYear,
    });
    expect(created.enrollmentCode).toMatch(/^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/u);
    const courseId = created.courseId!;
    const members = await db.query<{ userId: string; role: string }>(
      'SELECT user_id AS "userId", role FROM institution.course_member WHERE course_id = $1 AND member_to IS NULL',
      [courseId],
    );
    expect(members.rows).toEqual([{ userId: MARKO_ID, role: "teacher" }]);

    // (2) Vesna asks for the same course in another case: offered, nothing written.
    const offered = await open(VESNA, { ...BODY, name: "IZMIŠLJENI  seminar" });
    expect(offered.status).toBe(200);
    expect(await offered.json()).toEqual({
      outcome: "existing",
      courseId,
      name: BODY.name,
      academicYear: BODY.academicYear,
      isMember: false,
    });
    expect(await courses()).toBe(before + 1);

    // (4) the administrators.
    expect((await list(MARKO)).status).toBe(403);
    expect(await list(LEA)).toEqual({ status: 200, body: { courses: [], truncated: false } });
    const listed = await list(IVA);
    expect(listed.status).toBe(200);
    expect(listed.body.courses).toEqual([
      expect.objectContaining({ courseId, openedBy: MARKO_ID, state: "pending", mergedInto: null }),
    ]);

    // (5) Lea finds nothing; Iva cannot merge into another institution's course; then she
    // merges it into K2 and Marko stays its teacher there.
    expect(
      (await resolve(LEA, courseId, { resolution: "kept", targetCourseId: null })).status,
    ).toBe(404);
    expect(
      (await resolve(IVA, courseId, { resolution: "merged", targetCourseId: K3 })).status,
    ).toBe(422);
    const merged = await resolve(IVA, courseId, { resolution: "merged", targetCourseId: K2 });
    expect(merged.status).toBe(200);
    expect(await merged.json()).toEqual({ courseId, resolution: "merged" });
    const openMembers = await db.query(
      "SELECT count(*)::int AS n FROM institution.course_member WHERE course_id = $1 AND member_to IS NULL",
      [courseId],
    );
    expect(openMembers.rows).toEqual([{ n: 0 }]);
    expect(
      (await resolve(IVA, courseId, { resolution: "kept", targetCourseId: null })).status,
    ).toBe(409);
    const after = await list(IVA);
    expect(after.body.courses).toEqual([
      expect.objectContaining({ courseId, state: "merged", mergedInto: K2 }),
    ]);

    // AI-RAZINE-KOLEGIJ-SRV: an unknown level and another policy are 422 with nothing written; a
    // template key of the policy is stored with the course; the existing outcome ignores levels.
    const level = { ...BODY, name: "Izmišljeni seminar s razinom" };
    for (const wrong of [{ aiLevelKey: "nepoznata-razina" }, { aiLevelKey: "prohibited" }]) {
      expect((await open(VESNA, { ...level, ...wrong })).status, wrong.aiLevelKey).toBe(422);
    }
    expect(await courses()).toBe(before + 1); // the merged course stays
    const withLevel = await open(VESNA, { ...level, aiLevelKey: "encouraged" });
    expect(withLevel.status).toBe(201);
    const stored = await db.query<{ key: string }>(
      "SELECT ai_level_key AS key FROM institution.course WHERE id = $1",
      [((await withLevel.json()) as { courseId: string }).courseId],
    );
    expect(stored.rows).toEqual([{ key: "encouraged" }]);
    const again = await open(MARKO, { ...level, aiPolicy: "prohibited", aiLevelKey: "prohibited" });
    expect([again.status, ((await again.json()) as { outcome: string }).outcome]).toEqual([
      200,
      "existing",
    ]);
    expect(await courses()).toBe(before + 2);
  } finally {
    await server?.close();
    await db.close();
  }
});
