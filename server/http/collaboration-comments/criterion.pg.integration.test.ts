// OC-22: the route over the migrated database as ductus_app. Vesna's published
// thread and her draft on Ana's doc-a get a criterion of the default rubric;
// the student owner is 403, everybody else 404. Both sides read the criterion
// in the list beside the anchor, only Vesna on her draft. Personas of
// institution.inc and evidence-acceptance.inc, all invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { TestDatabase } from "../../../test-support/database/index.ts";
import { createCommentDelay, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createCommentCriterionRouteFor } from "./criterion.ts";
import { execute } from "./store.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const ANCHOR = {
  nodeId: "0f1e2d3c-4b5a-4968-8776-655443322110",
  quote: "Sintetički",
  prefix: "",
  suffix: "",
  startHint: 0,
  endHint: 10,
};
const SOURCES = { rubricVersion: 0, criterionId: "sources" };

/** institution.inc, evidence-acceptance.inc, and a WithActor as ductus_app. */
async function open(db: TestDatabase): Promise<WithActor> {
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  return async (token, run) => {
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
}

it("links a teacher's thread and draft to a criterion only for the teacher of the work", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const token = async (name: string) =>
    (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
      .token;
  try {
    const withActor = await open(db);
    const [vesna, ana, dora, marko, tomo] = (await Promise.all(
      ["vesna", "ana", "dora", "marko", "tomo"].map(token),
    )) as [string, string, string, string, string];
    const written = async (sql: string) =>
      (
        await withActor(vesna, (tx) =>
          tx.query<{ id: string }>(sql, ["doc-a", "Koji je izvor?", JSON.stringify(ANCHOR)]),
        )
      ).rows[0]!.id;
    const thread = await written("SELECT collaboration.create_comment($1, $2, $3::jsonb) AS id");
    const draft = await written(
      "SELECT collaboration.create_comment_draft($1, $2, $3::jsonb) AS id",
    );
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [createCommentCriterionRouteFor({ withActor })],
    });
    try {
      const post = async (
        who: string,
        criterion: unknown,
        threadId = thread,
        documentId = "doc-a",
      ) =>
        (
          await fetch(`http://127.0.0.1:${server.port}/api/v1/comment-criteria`, {
            method: "POST",
            headers: {
              origin: ORIGIN,
              cookie: `__Host-ductus_session=${who}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ criterion, documentId, threadId }),
          })
        ).status;
      const listed = async (who: string) => {
        const answer = await withActor(who, (tx) => execute(tx, "list", { documentId: "doc-a" }));
        return (answer as { body: { comments: Record<string, unknown>[] } }).body.comments.map(
          (c) => [c["threadId"], c["anchor"], c["criterion"]],
        );
      };
      const drafted = async () => {
        const answer = await createCommentDelay(withActor).listDrafts(vesna, "doc-a");
        return answer.status === "ok" ? answer.drafts.map((d) => d.criterion) : answer.status;
      };

      // Who: the student owner is refused, anybody else does not see the thread.
      expect(await post(ana, SOURCES)).toBe(403);
      for (const other of [dora, marko, tomo]) expect(await post(other, SOURCES)).toBe(404);
      expect(await post(ana, SOURCES, draft)).toBe(404);
      expect(await post(vesna, SOURCES, crypto.randomUUID())).toBe(404);
      expect(await post(vesna, SOURCES, thread, "doc-b")).toBe(404);
      expect(await post(vesna, { ...SOURCES, rubricVersion: 7 })).toBe(422);
      expect(await post(vesna, { ...SOURCES, criterionId: "nema-ga" })).toBe(422);
      expect(await listed(vesna)).toEqual([[thread, ANCHOR, null]]);
      expect(await drafted()).toEqual([null]);

      // Both sides read the criterion beside the anchor; the draft is Vesna's alone.
      const linked = { ...SOURCES, title: "workingCriteria.sources" };
      expect(await post(vesna, SOURCES)).toBe(204);
      expect(await post(vesna, SOURCES, draft)).toBe(204);
      for (const who of [ana, vesna]) expect(await listed(who)).toEqual([[thread, ANCHOR, linked]]);
      expect(await drafted()).toEqual([linked]);

      // Null removes the link; a resolved thread takes none.
      expect(await post(vesna, null)).toBe(204);
      expect(await listed(ana)).toEqual([[thread, ANCHOR, null]]);
      expect(await withActor(vesna, (tx) => execute(tx, "resolve", { threadId: thread }))).toEqual({
        status: 204,
      });
      expect(await post(vesna, SOURCES)).toBe(409);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
