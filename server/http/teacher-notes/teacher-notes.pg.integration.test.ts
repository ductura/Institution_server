// The mentor's own notes over HTTP on PostgreSQL (ED-CIJELI-SRV-PRIVATNE-BILJESKE):
// the routes, the port and the RPCs of SRV-8B together. A teacher writes,
// lists and removes their own note; a second teacher of the same work lists
// nothing and cannot remove it; the student, another student and a person of
// another institution get the same 404 on all three routes. The rules
// themselves (and a teacher no longer of the work) are pgTAP's,
// db/main/tests/158-teacher-notes-access.sql; the places of a note (paragraph,
// comment thread) are 367-teacher-note-anchor.sql. All values are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createTeacherNotesRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institutionFixture = () =>
  readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
    /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
    "",
  );

const ORIGIN = "https://ductura.example.invalid";
const WORK = "doc-a";
// One letter per person of the shared fixture, in the order of their ids.
const TEACHER = "A".repeat(43); // Vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // Marko, teacher of K1 from the day before
const STUDENT = "D".repeat(43); // Ana, the student of doc-a
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43); // Petra, another institution
const ANCHOR = {
  nodeId: "aaaaaaaa-0000-4000-8000-000000000001",
  quote: "primjer",
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: 7,
};

it("keeps a note its author's alone, over HTTP on PostgreSQL", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institutionFixture());
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.exec(`
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
      VALUES ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000000a',
              '00000000-0000-4000-8000-000000000102', 'teacher', now() - interval '1 day')`);
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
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
      });
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createTeacherNotesRoutesFor({ withActor }),
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1`;
      const cookie = (token: string) => `__Host-ductus_session=${token}`;
      const list = (token: string) =>
        fetch(`${base}/works/${WORK}/teacher-notes`, { headers: { cookie: cookie(token) } });
      const write = (token: string, body: unknown) =>
        fetch(`${base}/works/${WORK}/teacher-notes`, {
          method: "POST",
          headers: {
            cookie: cookie(token),
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      const remove = (token: string, id: string) =>
        fetch(`${base}/teacher-notes/${id}`, {
          method: "DELETE",
          headers: { cookie: cookie(token), origin: ORIGIN, "sec-fetch-site": "same-origin" },
        });

      // The author writes two notes and reads both, oldest first.
      const first = await write(TEACHER, { text: "Izmišljena bilješka o izvoru.", anchor: ANCHOR });
      expect(first.status).toBe(201);
      const { id } = (await first.json()) as { id: string };
      expect((await write(TEACHER, { text: "Izmišljeno, cijeli rad.", anchor: null })).status).toBe(
        201,
      );
      const own = await list(TEACHER);
      expect(own.status).toBe(200);
      expect(own.headers.get("cache-control")).toBe("no-store");
      expect(
        (
          (await own.json()) as { notes: { id: string; text: string; anchor: unknown }[] }
        ).notes.map((n) => [n.text, n.anchor]),
      ).toEqual([
        ["Izmišljena bilješka o izvoru.", ANCHOR],
        ["Izmišljeno, cijeli rad.", null],
      ]);

      // The database refuses what only it knows: a blank text.
      expect((await write(TEACHER, { text: " \n ", anchor: null })).status).toBe(422);

      // A second teacher of the same work lists nothing and cannot remove the note.
      expect(await (await list(OTHER_TEACHER)).json()).toEqual({ notes: [] });
      expect((await remove(OTHER_TEACHER, id)).status).toBe(404);

      // The student and everyone else: the same 404 on every route.
      for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
        expect((await list(token)).status).toBe(404);
        expect((await write(token, { text: "Izmišljeno.", anchor: null })).status).toBe(404);
        expect((await remove(token, id)).status).toBe(404);
      }

      // A missing note is the same 404; the author removes their own once.
      expect((await remove(TEACHER, "aaaaaaaa-0000-4000-8000-0000000000ff")).status).toBe(404);
      expect((await remove(TEACHER, id)).status).toBe(204);
      expect((await remove(TEACHER, id)).status).toBe(404);
      expect(
        ((await (await list(TEACHER)).json()) as { notes: { text: string }[] }).notes.map(
          (n) => n.text,
        ),
      ).toEqual(["Izmišljeno, cijeli rad."]);

      // SRV-BILJESKE-RAD: a note on a paragraph and on a comment thread the
      // author can see; another teacher's draft is the same 422 as no thread.
      const threadOf = async (token: string, fn: string) =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<{ id: string }>(
            `SELECT collaboration.${fn}($1, $2, $3::jsonb) AS id`,
            [WORK, "Izmišljeni komentar.", JSON.stringify(ANCHOR)],
          );
          return rows[0]!.id;
        });
      const published = await threadOf(TEACHER, "create_comment");
      const othersDraft = await threadOf(OTHER_TEACHER, "create_comment_draft");
      const paragraphId = "aaaaaaaa-0000-4000-8000-000000000002";
      const onParagraph = await write(TEACHER, { text: "Uz odlomak.", anchor: null, paragraphId });
      expect(onParagraph.status).toBe(201);
      const onThread = await write(TEACHER, {
        text: "Uz komentar.",
        anchor: null,
        threadId: published,
      });
      expect(onThread.status).toBe(201);
      for (const threadId of [othersDraft, "aaaaaaaa-0000-4000-8000-0000000000fe"]) {
        expect((await write(TEACHER, { text: "Ne smije.", anchor: null, threadId })).status).toBe(
          422,
        );
      }
      expect(
        (
          await write(TEACHER, {
            text: "Dva mjesta.",
            anchor: null,
            paragraphId,
            threadId: published,
          })
        ).status,
      ).toBe(422);
      // The student cannot write on the thread they see either.
      expect(
        (await write(STUDENT, { text: "Ne smije.", anchor: null, threadId: published })).status,
      ).toBe(404);
      const placed = (await (await list(TEACHER)).json()) as {
        notes: { text: string; anchor: unknown; paragraphId: unknown; threadId: unknown }[];
      };
      expect(placed.notes.map((n) => [n.text, n.anchor, n.paragraphId, n.threadId])).toEqual([
        ["Izmišljeno, cijeli rad.", null, null, null],
        ["Uz odlomak.", null, paragraphId, null],
        ["Uz komentar.", null, null, published],
      ]);
      expect(await (await list(OTHER_TEACHER)).json()).toEqual({ notes: [] });

      // R-3: a note on one step of the replay, which only its author reads.
      const step = { eventId: `step-note/${"0a1b2c3d".repeat(8)}/42/3` };
      const onStep = { text: "Uz korak.", anchor: null, step };
      expect((await write(TEACHER, onStep)).status).toBe(201);
      expect((await write(TEACHER, { ...onStep, paragraphId })).status).toBe(422);
      expect((await write(STUDENT, onStep)).status).toBe(404);
      expect((await write(OTHER_TENANT, onStep)).status).toBe(404);
      const withStep = (await (await list(TEACHER)).json()) as {
        notes: { text: string; step?: unknown }[];
      };
      expect(withStep.notes.map((n) => [n.text, "step" in n ? n.step : "none"])).toEqual([
        ["Izmišljeno, cijeli rad.", "none"],
        ["Uz odlomak.", "none"],
        ["Uz komentar.", "none"],
        ["Uz korak.", step],
      ]);
      expect(await (await list(OTHER_TEACHER)).json()).toEqual({ notes: [] });
      expect((await list(STUDENT)).status).toBe(404);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
