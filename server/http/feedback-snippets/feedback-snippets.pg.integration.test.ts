import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createFeedbackSnippetRoutesFor } from "./index.ts";

// POST-SRV-PREDLOSCI-KOMENTARA over the live database roles. Tokens (fixtures/institution.inc):
// A Vesna (teacher of K1), B Marko (teacher of K2, made a co-teacher of K1 here), D Ana
// (student of K1), I Petra (teacher at another institution), G Nina (unconfirmed teacher).
// Every person, course and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";

type Snippet = { id: string; text: string; sharedCourseId: string | null; mine: boolean };

it("a teacher keeps snippets, a co-teacher of the course reads the shared one, nobody else", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher')",
    );
    const id = async (name: string) =>
      (await db.query<{ id: string }>("SELECT pg_temp.id($1)::text AS id", [name])).rows[0]!.id;
    const k1 = await id("k1");
    const k2 = await id("k2");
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
      routes: createFeedbackSnippetRoutesFor({ withActor }),
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1/teacher/feedback-snippets`;
      const cookie = (actor: string) => `__Host-ductus_session=${actor.repeat(43)}`;
      const write = (actor: string) => ({
        cookie: cookie(actor),
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      });
      const list = async (actor: string) => {
        const r = await fetch(base, { headers: { cookie: cookie(actor) } });
        return { status: r.status, body: (await r.json()) as { snippets?: Snippet[] } };
      };
      const add = async (actor: string, body: unknown) => {
        const r = await fetch(base, {
          method: "POST",
          headers: write(actor),
          body: JSON.stringify(body),
        });
        return { status: r.status, body: (await r.json()) as Snippet };
      };
      const change = async (actor: string, snippet: string, body: unknown) =>
        (
          await fetch(`${base}/${snippet}`, {
            method: "PUT",
            headers: write(actor),
            body: JSON.stringify(body),
          })
        ).status;
      const remove = async (actor: string, snippet: string) =>
        (
          await fetch(`${base}/${snippet}`, {
            method: "DELETE",
            headers: { cookie: cookie(actor), origin: ORIGIN, "sec-fetch-site": "same-origin" },
          })
        ).status;

      expect(await list("A")).toEqual({ status: 200, body: { snippets: [] } });
      const own = await add("A", { text: "Dobra struktura rada." });
      expect(own.status).toBe(201);
      expect(own.body).toMatchObject({
        text: "Dobra struktura rada.",
        sharedCourseId: null,
        mine: true,
      });
      const shared = await add("A", { text: "Navedi izvore.\nHvala.", sharedCourseId: k1 });
      expect(shared.body.sharedCourseId).toBe(k1);

      // The co-teacher of K1 reads only the shared one, and cannot change or remove it.
      expect((await list("B")).body.snippets?.map((s) => [s.text, s.mine])).toEqual([
        ["Navedi izvore.\nHvala.", false],
      ]);
      expect(await change("B", shared.body.id, { text: "Tuđe." })).toBe(404);
      expect(await remove("B", shared.body.id)).toBe(404);
      // A teacher of another institution reads none; a student and an unconfirmed teacher are refused.
      expect((await list("I")).body.snippets).toEqual([]);
      expect((await list("D")).status).toBe(403);
      expect((await list("G")).status).toBe(403);
      expect((await add("D", { text: "Studentov tekst." })).status).toBe(403);
      expect(await change("D", own.body.id, { text: "Tuđe." })).toBe(404);
      expect(await remove("I", own.body.id)).toBe(404);

      // A course the owner does not teach is refused; the owner changes and removes.
      expect((await add("A", { text: "Tekst.", sharedCourseId: k2 })).status).toBe(422);
      expect(await change("A", own.body.id, { text: "Tekst.", sharedCourseId: k2 })).toBe(422);
      expect(
        await change("A", own.body.id, { text: "Jasna struktura rada.", sharedCourseId: k1 }),
      ).toBe(200);
      expect((await list("B")).body.snippets).toHaveLength(2);
      expect(await remove("A", shared.body.id)).toBe(204);
      expect(await remove("A", shared.body.id)).toBe(404);
      expect((await list("B")).body.snippets?.map((s) => s.text)).toEqual([
        "Jasna struktura rada.",
      ]);

      // At most 200 per teacher.
      await db.exec(
        "INSERT INTO institution.feedback_snippet (institution_id, owner_id, body) SELECT pg_temp.id('fak_a'), pg_temp.id('vesna'), 'Predložak ' || n FROM generate_series(1, 199) n",
      );
      expect((await add("A", { text: "Previše." })).status).toBe(409);
      expect((await add("B", { text: "Moj predložak." })).status).toBe(201);
      expect((await fetch(base)).status).toBe(401);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
}, 60_000);
