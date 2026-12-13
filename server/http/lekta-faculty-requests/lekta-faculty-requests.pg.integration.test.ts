import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createLektaFacultyRequestRoutesFor } from "./index.ts";

// SRV-LEKTA-ZAHTJEV-USTANOVE over the live database roles. Tokens (fixtures/institution.inc):
// D Ana (student), A Vesna (teacher), J Tomo (student of another institution), C Iva
// (institution administrator), G Nina (made the application administrator here). Every person,
// faculty and study is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
// The list is global (a request names no account), and other tests of the same database
// commit requests too, so this test asks for a faculty only it names and reads only that.
const FACULTY = `Izmišljeni fakultet ${randomUUID().slice(0, 8)}`;

it("any account asks for a faculty, three a day, and only the application administrator reads the list", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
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
      routes: createLektaFacultyRequestRoutesFor({ withActor }),
    });
    try {
      const root = `http://127.0.0.1:${server.port}/api/v1`;
      const cookie = (actor: string) => `__Host-ductus_session=${actor.repeat(43)}`;
      const ask = async (actor: string, body: unknown) =>
        (
          await fetch(`${root}/lekta/faculty-requests`, {
            method: "POST",
            headers: {
              cookie: cookie(actor),
              origin: ORIGIN,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          })
        ).status;
      const list = async (actor: string) => {
        const r = await fetch(`${root}/app-admin/lekta-faculty-requests`, {
          headers: { cookie: cookie(actor) },
        });
        const body = (await r.json()) as { requests?: { facultyName: string }[] };
        return {
          status: r.status,
          body: body.requests
            ? {
                requests: body.requests.filter(
                  (g) => g.facultyName.toLowerCase() === FACULTY.toLowerCase(),
                ),
              }
            : body,
        };
      };

      expect(await ask("D", { facultyName: FACULTY, studyName: "Izmišljeni studij" })).toBe(204);
      expect(
        await ask("A", {
          facultyName: `  ${FACULTY.replace("Izmišljeni fakultet", "izmišljeni   FAKULTET")} `,
        }),
      ).toBe(204);
      expect(await ask("J", { facultyName: FACULTY })).toBe(204);
      expect(await ask("D", { facultyName: FACULTY })).toBe(204);
      expect(await ask("D", { facultyName: FACULTY })).toBe(204);
      expect(await ask("D", { facultyName: FACULTY })).toBe(429);
      expect(await ask("Z", { facultyName: FACULTY })).toBe(401);

      // Nothing kept points at who asked.
      const columns = await db.query<{ name: string }>(
        "SELECT column_name::text AS name FROM information_schema.columns WHERE table_schema = 'institution' AND table_name = 'lekta_faculty_request' ORDER BY ordinal_position",
      );
      expect(columns.rows.map((r) => r.name)).toEqual([
        "id",
        "faculty_name",
        "study_name",
        "requested_on",
      ]);

      for (const actor of ["D", "A", "C", "G"]) expect((await list(actor)).status).toBe(403);
      await db.exec(
        "INSERT INTO identity.app_admin (user_id, institution_id) VALUES (pg_temp.id('nina'), pg_temp.id('fak_a'))",
      );
      const day = new Date().toISOString().slice(0, 10);
      const read = await list("G");
      expect(read.status).toBe(200);
      expect(read.body).toEqual({
        requests: [
          {
            facultyName: FACULTY,
            studyName: null,
            requestCount: 4,
            firstRequestedOn: day,
            lastRequestedOn: day,
          },
          {
            facultyName: FACULTY,
            studyName: "Izmišljeni studij",
            requestCount: 1,
            firstRequestedOn: day,
            lastRequestedOn: day,
          },
        ],
      });
      expect((await list("C")).status).toBe(403);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
}, 60_000);
