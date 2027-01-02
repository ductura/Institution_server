// ED-OGL-18-MJESTO-SRV: the route over the migrated database as ductus_app.
// Vesna comments on the title and on a whole node of Ana's doc-a; everybody
// but the teacher of the work is 403, a title or a node that reads otherwise
// is 409, and the list of comments shows the place to both sides. Personas of institution.inc and evidence-acceptance.inc, all invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createPlacedCommentRouteFor } from "./placed.ts";
import { execute } from "./store.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const NODE = "0f1e2d3c-4b5a-4968-8776-655443322110";
const SNAPSHOT = `{"nodes":[{"children":[{"marks":[],"text":"Sintetički tekst i drugi primjer","type":"text"}],"id":"${NODE}","type":"paragraph"}],"schemaVersion":1}`;
const WORK = { documentId: "doc-a" };
const COMMIT_REVISION_1 =
  "SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), $1, repeat('b',64)) AS answer";
const TEXT = "Sintetički tekst i drugi primjer";
const WHOLE = { type: "node", nodeId: NODE, quote: TEXT };

/**
 * institution.inc, evidence-acceptance.inc, and a WithActor as ductus_app. The
 * harness wraps every call in a savepoint of its own, so a step here is not
 * rolled back as a whole; that the route throws on a refused node (and the
 * real withActor rolls the thread back) is in placed.integration.test.ts.
 */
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

it("comments on the title and on a whole node only for the teacher of the work, checked against the work", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const token = async (name: string) =>
    (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
      .token;
  try {
    const withActor = await open(db);
    const [vesna, ana, dora, marko, tomo] = await Promise.all(
      ["vesna", "ana", "dora", "marko", "tomo"].map(token),
    );
    await withActor(ana!, (tx) =>
      tx.query("SELECT * FROM collaboration.publish_live_state($1, NULL, $2)", [
        WORK.documentId,
        SNAPSHOT,
      ]),
    );
    expect(
      (await db.query<{ answer: unknown }>(COMMIT_REVISION_1, [SNAPSHOT])).rows[0]?.answer,
    ).toBe("reserved");
    const privateDraft = await withActor(vesna!, (tx) =>
      tx.query("SELECT outcome, content_hash, body FROM collaboration.read_live_state($1, NULL)", [
        WORK.documentId,
      ]),
    );
    expect(privateDraft.rows).toEqual([{ outcome: "empty", content_hash: null, body: null }]);
    const { title } = (
      await db.query<{ title: string }>(
        `SELECT v.title FROM institution.assignment a
           JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
           JOIN collaboration.document_scope($1) s ON s.assignment_id = a.id`,
        [WORK.documentId],
      )
    ).rows[0]!;
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [createPlacedCommentRouteFor({ withActor })],
    });
    try {
      const post = async (who: string, place: unknown, more: Record<string, unknown> = {}) => {
        const answer = await fetch(`http://127.0.0.1:${server.port}/api/v1/placed-comments`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            cookie: `__Host-ductus_session=${who}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            ...WORK,
            body: "Izmišljeni komentar.",
            place,
            revision: 1,
            ...more,
          }),
        });
        return {
          status: answer.status,
          id: ((await answer.json()) as { id?: string }).id,
        };
      };
      const threads = async () =>
        Number(
          (await db.query<{ n: string }>("SELECT count(*) AS n FROM collaboration.comment_thread"))
            .rows[0]!.n,
        );
      const before = await threads();

      // Who: only the teacher of the work, on either place.
      for (const other of [ana!, dora!, marko!, tomo!]) {
        for (const place of [WHOLE, { type: "title", quote: title }]) {
          expect((await post(other, place)).status).toBe(403);
        }
      }
      expect((await post(vesna!, WHOLE, { documentId: "doc-nema" })).status).toBe(403);
      // What: the title and the revision are the database's to refuse.
      expect((await post(vesna!, { type: "title", quote: "Tuđi naslov" })).status).toBe(409);
      expect((await post(vesna!, WHOLE, { revision: 9 })).status).toBe(422);
      expect((await post(vesna!, WHOLE)).status).toBe(422);
      expect((await post(vesna!, { type: "title", quote: title })).status).toBe(422);
      expect(await threads()).toBe(before);

      const requested = await withActor(ana!, (tx) =>
        tx.query<{ id: string }>(
          "SELECT outcome, submission_request_id AS id FROM app.request_submission($1, 1)",
          [WORK.documentId],
        ),
      );
      expect(requested.rows).toEqual([{ outcome: "requested", id: expect.any(String) }]);
      const recorded = await withActor(ana!, (tx) =>
        tx.query("SELECT outcome FROM app.record_requested_submission($1)", [
          requested.rows[0]!.id,
        ]),
      );
      expect(recorded.rows).toEqual([{ outcome: "recorded" }]);
      const named = await post(vesna!, { type: "title", quote: title });
      expect(named.status).toBe(200);
      const node = await post(vesna!, WHOLE, { kind: "must" });
      expect(node.status).toBe(200);
      expect(await threads()).toBe(before + 2);
      for (const who of [ana!, vesna!]) {
        const answer = await withActor(who, (tx) => execute(tx, "list", WORK));
        const { comments } = (answer as { body: { comments: Record<string, unknown>[] } }).body;
        const seen = (id?: string) =>
          comments
            .filter((c) => c["threadId"] === id)
            .map(({ anchor, kind, mandatory, place }) => ({ anchor, kind, mandatory, place }));
        expect(seen(node.id)).toEqual([
          { anchor: null, kind: "must", mandatory: true, place: WHOLE },
        ]);
        expect(seen(named.id)).toEqual([
          { anchor: null, kind: null, mandatory: false, place: { type: "title", quote: title } },
        ]);
      }
      // The node is checked against the text as it reads now.
      expect((await post(vesna!, { ...WHOLE, quote: "Sintetički" })).status).toBe(409);
      expect((await post(vesna!, { ...WHOLE, nodeId: crypto.randomUUID() })).status).toBe(409);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
