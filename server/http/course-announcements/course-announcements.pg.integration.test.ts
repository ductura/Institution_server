import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createNotificationsRoutesFor } from "../notifications/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createCourseAnnouncementsRoutesFor } from "./index.ts";

// NF-N-OBJAVA-SRV over the live database roles (migration 20261222000000): the teacher posts to the
// whole course or to one group; the students of the audience read it and are told, nobody else.
// Fixture tokens of institution.inc: A Vesna (teacher of K1), B Marko (teacher of K2), C Iva
// (administrator), D Ana and E Dora (students of K1), F Boris (no course), J Tomo (fak-b). Ana is
// in the invented group G1 of K1, Dora is not. Every person and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K2 = "00000000-0000-4000-8000-0000000000c2";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const VESNA = "00000000-0000-4000-8000-000000000101";
const ANA = "00000000-0000-4000-8000-000000000104";
const G1 = "00000000-0000-4000-8000-0000000d0001";

type Announcement = { announcementId: string; groupId: string | null; title: string; body: string };

it("a teacher's announcement reaches exactly its audience, and tells them once", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.query(
      `INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
       VALUES ($1, $2, $3, 'Grupa G1', $4)`,
      [G1, K1, FAK_A, VESNA],
    );
    await db.query(
      `INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [G1, K1, FAK_A, ANA, VESNA],
    );

    let queue: Promise<unknown> = Promise.resolve();
    const withOneActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<R>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<R>(sql, [...(args ?? [])]);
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
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createCourseAnnouncementsRoutesFor({ withActor }),
        ...createNotificationsRoutesFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const headers = (actor: string) => ({
      cookie: `__Host-ductus_session=${actor.repeat(43)}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });
    const send = (actor: string, course: string, body: unknown) =>
      fetch(`${base}/teacher/courses/${course}/announcements`, {
        method: "POST",
        headers: headers(actor),
        body: JSON.stringify(body),
      });
    const read = async (side: "teacher" | "student", actor: string, course = K1, query = "") => {
      const response = await fetch(`${base}/${side}/courses/${course}/announcements${query}`, {
        headers: headers(actor),
      });
      const json =
        response.status === 200 ? ((await response.json()) as Record<string, unknown>) : {};
      return {
        status: response.status,
        announcements: (json.announcements ?? []) as Announcement[],
        nextBefore: json.nextBefore as string | null | undefined,
      };
    };
    const notices = async (actor: string, path = "/notifications/course-announcements") => {
      const response = await fetch(`${base}${path}`, { headers: headers(actor) });
      expect(response.status).toBe(200);
      return (
        (await response.json()) as {
          notifications: { kind: string; targetId: string; courseId?: string }[];
        }
      ).notifications;
    };
    try {
      // 1. Vesna posts to the whole course: 201 with the row read back.
      const whole = await send("A", K1, {
        title: "Promjena termina",
        body: "Novi termin je u srijedu.",
      });
      expect(whole.status).toBe(201);
      const first = ((await whole.json()) as { announcement: Announcement }).announcement;
      expect(first).toMatchObject({ groupId: null, title: "Promjena termina", authorId: VESNA });

      // 2. She posts to G1 only, correcting nothing, then corrects the first one.
      const toGroup = await send("A", K1, {
        title: "Samo grupa G1",
        body: "Donesite izmišljeni rad.",
        groupId: G1,
      });
      expect(toGroup.status).toBe(201);
      const second = ((await toGroup.json()) as { announcement: Announcement }).announcement;
      expect(second.groupId).toBe(G1);
      const fix = await send("A", K1, {
        title: "Ispravak termina",
        body: "Termin je ipak u četvrtak.",
        correctsId: first.announcementId,
      });
      expect(fix.status).toBe(201);
      const third = ((await fix.json()) as { announcement: Announcement }).announcement;

      // 3. Reads: the team sees all three; Ana (in G1) all three; Dora only the two to the course.
      expect((await read("teacher", "A")).announcements.map((a) => a.announcementId)).toEqual([
        third.announcementId,
        second.announcementId,
        first.announcementId,
      ]);
      expect((await read("student", "D")).announcements).toHaveLength(3);
      expect((await read("student", "E")).announcements.map((a) => a.announcementId)).toEqual([
        third.announcementId,
        first.announcementId,
      ]);

      // 4. Sides and relations: a student on the teacher side, a teacher on the student side, a
      // teacher and a student of another course, the administrator and an outsider read 404.
      for (const [side, actor, course] of [
        ["teacher", "D", K1],
        ["student", "A", K1],
        ["teacher", "B", K1],
        ["student", "F", K1],
        ["teacher", "C", K1],
        ["student", "C", K1],
        ["teacher", "J", K1],
        ["teacher", "A", K2],
      ] as const)
        expect([side, actor, (await read(side, actor, course)).status]).toEqual([side, actor, 404]);

      // 5. Paging: a cursor continues; a cursor the student may not read (to G1, for Dora) is 404.
      const paged = await read("teacher", "A", K1, `?before=${third.announcementId}`);
      expect(paged.announcements.map((a) => a.announcementId)).toEqual([
        second.announcementId,
        first.announcementId,
      ]);
      expect((await read("student", "E", K1, `?before=${second.announcementId}`)).status).toBe(404);

      // 6. Posting: a student of the course has a relation without the right (403); another
      // course's teacher, the administrator, an outsider and a foreign group have none and read
      // 404 (another's is the same as none). Nothing is written; bad input is 422.
      expect((await send("D", K1, { title: "T", body: "x" })).status).toBe(403);
      expect((await send("B", K1, { title: "T", body: "x" })).status).toBe(404);
      expect((await send("C", K1, { title: "T", body: "x" })).status).toBe(404);
      expect((await send("F", K1, { title: "T", body: "x" })).status).toBe(404);
      expect((await send("A", K2, { title: "T", body: "x" })).status).toBe(404);
      expect(
        (
          await send("A", K1, {
            title: "T",
            body: "x",
            groupId: "00000000-0000-4000-8000-0000000d0099",
          })
        ).status,
      ).toBe(404);
      expect(
        (await send("A", K1, { title: "T", body: "x", correctsId: second.announcementId })).status,
      ).toBe(422);
      expect((await send("A", K1, { title: "a".repeat(121), body: "x" })).status).toBe(422);
      expect((await read("teacher", "A")).announcements).toHaveLength(3);

      // 7. The students are told once per announcement, the author never; the list gives
      // identifiers only, and the general inbox leaves the new kind out.
      const ana = await notices("D");
      const dora = await notices("E");
      expect(ana.map((n) => n.targetId).sort()).toEqual(
        [first.announcementId, second.announcementId, third.announcementId].sort(),
      );
      expect(dora.map((n) => n.targetId).sort()).toEqual(
        [first.announcementId, third.announcementId].sort(),
      );
      expect(ana.every((n) => n.kind === "course_announcement" && n.courseId === K1)).toBe(true);
      expect(await notices("A")).toEqual([]);
      expect(await notices("F")).toEqual([]);
      const inbox = await notices("D", "/notifications");
      expect(inbox.map((n) => n.kind)).not.toContain("course_announcement");
      const stored = await db.query<{ n: string }>(
        "SELECT count(*) AS n FROM institution.notification WHERE kind = 'course_announcement' AND institution_id = $1",
        [FAK_A],
      );
      expect(Number(stored.rows[0]?.n)).toBe(5);

      // A cursor that is another account's notification is 404 (the database's ZD403).
      const foreign = await fetch(
        `${base}/notifications/course-announcements?before=${ana[0]!.targetId}`,
        {
          headers: headers("D"),
        },
      );
      expect(foreign.status).toBe(404);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
}, 60_000);
