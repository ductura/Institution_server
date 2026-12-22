// NF-A-DNEVNIK-IMENA-SRV on a real database: the page route of the
// administrators' action log (institution.admin-actions.page.get) over
// app.admin_action_log() of migration 20261221830000, with who acted, the
// filter and the pages. Persons of fixtures/institution.inc: Iva
// administrator of fak-a, Vesna teacher of K1, Marko teacher of K2, Boris
// appointed network engineer here, Lea administrator of fak-b. All names are
// invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer } from "../index.ts";
import {
  createAdminActionLogPageRouteFor,
  createAdminActionLogRouteFor,
  createAdminActionLogSecondPageRouteFor,
} from "./index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
// Session tokens of the fixture: one letter per person, in the order of their ids.
const VESNA = "A";
const IVA = "C";
const LEA = "H";

// Generous for a busy machine: 20 000 entries take a fraction of it.
const LARGE_LOG_MS = 5000;

type Entry = {
  action: string;
  actorRole: string;
  subjectRole: string | null;
  actorName: string | null;
};
type Page = { entries: Entry[]; page: number; pageSize: number; total: number };

it("pages and filters the log and names who acted, never whom", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institution);
    await db.exec(`INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      SELECT p.id, p.institution_id, n.given_name, n.family_name
        FROM (VALUES ('iva', 'Iva', 'Izmišljena'), ('boris', 'Boris', 'Mrežić'), ('marko', 'Marko', 'Nastavnić'))
             AS n (name, given_name, family_name)
        JOIN person p USING (name)`);
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              const { rows: found } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows: found, rowCount: found.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
        }
      });
    // Iva's actions, through their own RPCs.
    const asIva = (sql: string) =>
      withActor(IVA.repeat(43), (tx) =>
        tx.query(
          sql
            .replaceAll("{boris}", "(SELECT id FROM person WHERE name = 'boris')")
            .replaceAll("{marko}", "(SELECT id FROM person WHERE name = 'marko')"),
        ),
      );
    await asIva("SELECT identity.appoint_network_engineer({boris})");
    await asIva("SELECT institution.revoke_teacher_role({marko})");
    await asIva(
      "SELECT institution.publish_faculty_rule_version('essay', 0, 'prohibited', '{}', 'basic', false)",
    );

    // ARH-S9d: a kind only the second version of the page publishes.
    await asIva(
      "SELECT app.set_role_expiry((SELECT id FROM person WHERE name = 'vesna'), 'teacher', now() + interval '30 days', 'Ugovor na određeno')",
    );

    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      databases: createDatabases(),
      routes: [
        createAdminActionLogRouteFor({ withActor }),
        createAdminActionLogPageRouteFor({ withActor }),
        createAdminActionLogSecondPageRouteFor({ withActor }),
      ],
    });
    try {
      const get = async (actor: string, path: string) => {
        const got = await fetch(`http://127.0.0.1:${server.port}${path}`, {
          headers: { cookie: `__Host-ductus_session=${actor.repeat(43)}` },
        });
        return { status: got.status, body: (await got.json()) as Page };
      };
      const PATH = "/api/v1/institution/admin-actions/page";

      const first = await get(IVA, PATH);
      expect(first.status).toBe(200);
      expect([first.body.page, first.body.pageSize]).toEqual([1, 50]);
      const named = first.body.entries
        .map(
          (e) =>
            `${e.actorRole} ${e.action}${e.subjectRole === null ? "" : ` ${e.subjectRole}`} by ${e.actorName ?? "-"}`,
        )
        .sort();
      expect(named).toEqual([
        "institution_admin role_confirmed network_engineer by Iva Izmišljena",
        // The operator's appointment of Iva, kept in audit.teacher_role_event
        // without an acting account (an open item of the log, not of names).
        "institution_admin role_confirmed teacher by -",
        "institution_admin role_revoked teacher by Iva Izmišljena",
        "institution_admin rule_published by Iva Izmišljena",
        "operator role_confirmed institution_admin by -",
      ]);
      expect(first.body.total).toBe(5);
      // Boris and Marko are what the actions are about; neither is named.
      expect(JSON.stringify(first.body)).not.toMatch(/Boris|Mrežić|Marko|Nastavnić/u);

      const revoked = await get(IVA, `${PATH}?action=role_revoked`);
      expect(revoked.body.entries.map((e) => e.action)).toEqual(["role_revoked"]);
      expect(revoked.body.total).toBe(1);
      const future = await get(IVA, `${PATH}?since=2999-01-01T00:00:00.000Z`);
      expect([future.status, future.body.total, future.body.entries.length]).toEqual([200, 0, 0]);
      const past = await get(IVA, `${PATH}?until=2000-01-01T00:00:00.000Z`);
      expect(past.body.total).toBe(0);
      expect((await get(IVA, `${PATH}?page=2`)).status).toBe(404);

      // The second version: the same log and the kind the first leaves out.
      const SECOND = "/api/v1/institution/admin-actions-v2/page";
      const all = await get(IVA, SECOND);
      expect([all.status, all.body.total]).toEqual([200, 6]);
      expect((await get(IVA, `${PATH}?action=role_expiry_set`)).status).toBe(422);
      const expiry = await get(IVA, `${SECOND}?action=role_expiry_set`);
      expect(expiry.body.entries).toMatchObject([
        {
          actorRole: "institution_admin",
          action: "role_expiry_set",
          subjectRole: "teacher",
          actorName: "Iva Izmišljena",
        },
      ]);
      expect(JSON.stringify(all.body)).not.toMatch(/Boris|Mrežić|Marko|Nastavnić|određeno/u);
      expect((await get(LEA, SECOND)).body.total).toBe(2);
      expect((await get(VESNA, SECOND)).status).toBe(403);

      // Who acted: a part of the shown name, in any case and without marks.
      const byName = (name: string, more = "", who = IVA) =>
        get(who, `${SECOND}?${new URLSearchParams({ actorName: name })}${more}`);
      for (const part of ["Izmišljena", "izmisljena", "IZMIŠ", "a izm", "s\u030cljena"]) {
        const found = await byName(part);
        expect([found.status, found.body.total], part).toEqual([200, 4]);
        expect(new Set(found.body.entries.map((e) => e.actorName))).toEqual(
          new Set(["Iva Izmišljena"]),
        );
      }
      expect((await byName("izmis", "&action=role_expiry_set")).body.total).toBe(1);
      expect((await byName("izmis", "&page=2")).status).toBe(404);
      // Literal text: no character of a pattern matches anything else.
      for (const part of ["%%", "__", "I%a", "Iv_", "\\\\", ".*", "Iva\\"])
        expect((await byName(part)).body.total, part).toBe(0);
      // Nobody the list does not name: subjects, the operator, another institution.
      for (const part of ["Boris", "Mrežić", "Marko", "Nastavnić", "operator", "null"])
        expect((await byName(part)).body.total, part).toBe(0);
      expect((await byName("Izmišljena", "", LEA)).body.total).toBe(0);
      expect((await byName("Izmišljena", "", VESNA)).status).toBe(403);
      const operators = await get(IVA, `${SECOND}?actorRole=operator`);
      expect(operators.body.total).toBe(1);
      expect(operators.body.entries.map((e) => e.actorRole)).toEqual(["operator"]);
      expect((await get(IVA, `${SECOND}?actorRole=institution_admin`)).body.total).toBe(5);
      expect((await get(IVA, `${SECOND}?actorRole=registry_clerk`)).body.total).toBe(0);
      expect((await byName("izmis", "&actorRole=operator")).body.total).toBe(0);

      // The first route carries the same names.
      const list = await fetch(`http://127.0.0.1:${server.port}/api/v1/institution/admin-actions`, {
        headers: { cookie: `__Host-ductus_session=${IVA.repeat(43)}` },
      });
      const listed = (await list.json()) as { entries: Entry[] };
      expect(listed.entries.filter((e) => e.actorName === "Iva Izmišljena")).toHaveLength(3);

      // Another institution reads only its own, and a teacher reads nothing.
      const lea = await get(LEA, PATH);
      expect(lea.status).toBe(200);
      expect(lea.body.entries.every((e) => e.actorName === null)).toBe(true);
      expect(lea.body.total).toBe(2);
      expect((await get(VESNA, PATH)).status).toBe(403);

      // A large log: the filter and the total stay well inside a request.
      await db.exec(`INSERT INTO audit.shared_admin_action (institution_id, actor_id, action)
        SELECT p.institution_id, p.id, 'mentor_substitution_ended'
          FROM person p, generate_series(1, 20000) WHERE p.name = 'iva'`);
      const began = performance.now();
      const large = await byName("izmisljena", "&actorRole=institution_admin&page=400");
      const took = performance.now() - began;
      expect([large.status, large.body.total, large.body.entries.length]).toEqual([
        200, 20_004, 50,
      ]);
      expect(took).toBeLessThan(LARGE_LOG_MS);
      expect((await byName("nitko")).body.total).toBe(0);
    } finally {
      await server.close();
      await settled(db);
    }
  } finally {
    await db.close();
  }
});
