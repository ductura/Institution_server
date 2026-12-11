import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createWritingPaceRouteFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const z1 = "00000000-0000-4000-8000-0000000000a1";
const z3 = "00000000-0000-4000-8000-0000000000a3";
const origin = "https://ductura.example.invalid";
/** An invented text of `words` words, as a saved body. */
const body = (words: number) =>
  JSON.stringify({
    nodes: [
      {
        children: [
          {
            marks: [],
            text: Array.from({ length: words }, () => "izmišljeno").join(" "),
            type: "text",
          },
        ],
        id: "00000000-0000-4000-8000-000000000000",
        type: "paragraph",
      },
    ],
    schemaVersion: 1,
  });

it("answers the caller's own pace on the assignment, with words by day of the saved text", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    await db.exec(evidence);
    // Ana's revisions 1 (40 days ago, 3 words), 2 (2 days ago, 7 words) and 3 (today, 5 words), each kept.
    for (const [revision, ago, words] of [
      [1, 40, 3],
      [2, 2, 7],
      [3, 0, 5],
    ] as const) {
      await db.query(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash, created_at)
         VALUES ('doc-a', pg_temp.id('fak_a'), $1::bigint, $1::bigint - 1, pg_temp.id('ana'), pg_temp.sha($2),
                 ((((now() AT TIME ZONE 'Europe/Zagreb')::date - $3::integer) + time '12:00') AT TIME ZONE 'Europe/Zagreb'))`,
        [revision, body(words), ago],
      );
      await db.query(
        `INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
         VALUES ('doc-a', pg_temp.id('fak_a'), $1, $2, pg_temp.sha($2), now())`,
        [revision, body(words)],
      );
    }
    await db.query(
      `UPDATE evidence.document SET current_revision = 3, current_content_hash = pg_temp.sha($1) WHERE id = 'doc-a'`,
      [body(5)],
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
      layers: createLayers({ expectedOrigin: origin }),
      databases: createDatabases(),
      routes: [createWritingPaceRouteFor({ withActor })],
    });
    const read = async (actor: string, assignment: string) => {
      const token = tokens.get(actor);
      const response = await fetch(
        `http://127.0.0.1:${server!.port}/api/v1/student/assignments/${assignment}/writing-pace`,
        {
          headers: token
            ? { cookie: `__Host-ductus_session=${token}`, "sec-fetch-site": "same-origin" }
            : {},
        },
      );
      return { status: response.status, text: await response.text() };
    };
    const { rows } = await db.query<{ today: string; due: Date }>(
      `SELECT to_char((now() AT TIME ZONE 'Europe/Zagreb')::date, 'YYYY-MM-DD') AS today,
              institution.effective_due_at($1, pg_temp.id('ana')) AS due`,
      [z1],
    );
    const today = rows[0]!.today;

    const ana = await read("ana", z1);
    expect(ana.status).toBe(200);
    const pace = JSON.parse(ana.text) as {
      scope: unknown;
      dueAt: string;
      today: string;
      wordsNow: number;
      pace: { status: string };
      history: { day: string; words: number; change: number }[];
    };
    expect(pace.scope).toEqual({ wordMin: null, wordMax: null });
    expect(pace.dueAt).toBe(rows[0]!.due.toISOString());
    expect(pace.today).toBe(today);
    expect(pace.wordsNow).toBe(5);
    expect(pace.pace).toEqual({ status: "no_scope" });
    expect(pace.history).toHaveLength(30);
    expect(pace.history[0]).toMatchObject({ words: 3, change: 0 });
    expect(pace.history.at(-3)).toMatchObject({ words: 7, change: 4 });
    expect(pace.history.at(-1)).toEqual({ day: today, words: 5, change: -2 });
    // No text of the work, no document id and no hash leave the server.
    for (const secret of ["izmišljeno", "doc-a", "paragraph"])
      expect(ana.text).not.toContain(secret);

    // Dora of the same course has no work: zero words, nothing of Ana's.
    const dora = JSON.parse((await read("dora", z1)).text) as {
      wordsNow: number;
      history: { words: number }[];
    };
    expect(dora.wordsNow).toBe(0);
    expect(dora.history.every((day) => day.words === 0)).toBe(true);
    // Tomo reads his own Z3 (revision 0 has no kept checkpoint): zero words.
    expect(JSON.parse((await read("tomo", z3)).text)).toMatchObject({ wordsNow: 0 });
    // A teacher of K1, another institution, no course, another course: the same 404.
    for (const [actor, assignment] of [
      ["vesna", z1],
      ["tomo", z1],
      ["boris", z1],
      ["ana", z3],
      ["ana", "00000000-0000-4000-8000-00000000ffff"],
    ] as const) {
      expect((await read(actor, assignment)).status, `${actor} ${assignment}`).toBe(404);
    }
    for (const actor of ["anon", "expired", "closed", "unknown"]) {
      expect((await read(actor, z1)).status).toBe(401);
    }
  } finally {
    await server?.close();
    await db.close();
  }
});
