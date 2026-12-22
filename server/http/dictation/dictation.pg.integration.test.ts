// Who may dictate into a work, asked of the real database (main migrations): the
// same RPC as a new change of the work. Every sound here is an invented tone.
import { readFileSync } from "node:fs";

import { expect, it, vi } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import { wavOf } from "../../../test-support/speech-wav/index.ts";
import { createActorReader, type WithActor } from "../../database/index.ts";
import { createDatabases, createDictationRouteFor, createLayers, startServer } from "../index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const WORK = "doc-a";
// The SHA-256 of the empty text a v1 work starts from; the fixture has an invented one.
const REVISION_ZERO = "a102ced8a59b446a86c135c8d87d3ddf9f889e4ac93bcbc1857cd7c2c73ad14b";
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43);

it("lets only the student of the work dictate, and only while the work takes changes", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ text: "izmisljeni tekst" }));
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
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8")
        .replace(/^\\ir institution\.inc\r?\n/mu, "")
        .replaceAll("pg_temp.h('a')", `'${REVISION_ZERO}'`),
    );
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [
        createDictationRouteFor(
          { withActor, actorReader: createActorReader(withActor) },
          { DUCTURA_DICTATION_ENABLED: "1", DUCTURA_DICTATION_ORIGIN: "http://127.0.0.1:9" },
          fetcher,
        ),
      ],
    });
    const { port } = server;
    const dictate = async (token: string, work = WORK) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/works/${work}/dictation`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          cookie: `__Host-ductus_session=${token}`,
        },
        body: JSON.stringify({ audioBase64: wavOf(200).toString("base64") }),
      });
      return [response.status, (await response.json()) as unknown] as const;
    };

    // The teacher reads the work and may not write in it; the rest have no relation.
    for (const token of [TEACHER, OTHER_STUDENT, OTHER_TENANT])
      expect((await dictate(token))[0]).toBe(404);
    expect((await dictate(STUDENT, "doc-nepostojeci"))[0]).toBe(404);
    expect((await dictate("Z".repeat(43)))[0]).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();

    expect(await dictate(STUDENT)).toEqual([200, { text: "izmisljeni tekst" }]);
    expect(fetcher).toHaveBeenCalledOnce();

    // A work that takes no more changes takes no dictation either.
    await db.exec(
      "UPDATE evidence.package SET accepts_evidence = false WHERE document_id = 'doc-a'",
    );
    expect((await dictate(STUDENT))[0]).toBe(409);
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    await server?.close();
    await db.close();
  }
});
