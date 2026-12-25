// FAK-10-SRV acceptance over HTTP on the real functions in PostgreSQL (migration 20261227550000):
// (1) a teacher is 403 everywhere; (2) the administrator reads the units, none with a record; (3)
// publishes for one, the other stays without; (4) a stale version is 409 and a changed text the next
// version; (5) a check moves the day and not the version; (6) a unit of another institution, a
// document of tomorrow and an invisible character are 422. Everything is made up; the people and the
// courses are those of the shared pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createAiRecordRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of fak-a
const IVA = "C"; // administrator of fak-a
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const RECORDS = "/api/v1/institution/admin/ai-records";
const DOCUMENT = {
  name: "Smjernice Fakulteta Alfa (test)",
  body: null as string | null,
  dated: null as string | null,
  url: "https://alfa.example.invalid/smjernice.pdf",
};
const ITEM = {
  topic: "declaration",
  applies: "all",
  force: "required",
  quote: false,
  level: null,
  heading: null,
  text: "Student navodi alat i svrhu.",
  document: 0,
  place: "t. 4",
};
type Got = { unitId: string; record: { version: number; checkedAt: string } | null };

it("the administrator publishes what one faculty writes about AI", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(`
      INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
        ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
        ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
        ('gama-test', 'Fakultet Gama (test)', 'jedna.example', false);
      UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = '${FAK_A}';
      INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
        VALUES (pg_temp.id('iva'), '${FAK_A}', 'Iva', 'Primjer');`);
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
      routes: createAiRecordRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${server.port}`;
    const call = (actor: string, method: string, path: string, body?: object) =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const publish = (actor: string, expectedVersion: number, change: object = {}) =>
      call(actor, "PUT", RECORDS, {
        unitId: "alfa-test",
        expectedVersion,
        documents: [DOCUMENT],
        items: [ITEM],
        ...change,
      });
    const check = (actor: string, version: number) =>
      call(actor, "POST", `${RECORDS}/check`, { unitId: "alfa-test", version });
    const list = async () => {
      const got = await call(IVA, "GET", RECORDS);
      expect(got.status).toBe(200);
      return ((await got.json()) as { units: Got[] }).units;
    };

    // (1)
    expect((await call(VESNA, "GET", RECORDS)).status).toBe(403);
    expect((await publish(VESNA, 0)).status).toBe(403);
    expect((await check(VESNA, 1)).status).toBe(403);

    // (2)
    const none = [
      { unitId: "alfa-test", name: "Fakultet Alfa (test)", record: null },
      { unitId: "beta-test", name: "Fakultet Beta (test)", record: null },
    ];
    expect(await list()).toEqual(none);
    expect((await check(IVA, 1)).status).toBe(409);

    // (3)
    const first = await publish(IVA, 0);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ unitId: "alfa-test", version: 1 });
    const [alfa, beta] = await list();
    expect(alfa).toMatchObject({
      record: {
        version: 1,
        documents: [DOCUMENT],
        items: [ITEM],
        publishedByName: "Iva Primjer",
        checkedByName: "Iva Primjer",
      },
    });
    expect(beta).toEqual(none[1]);

    // (4)
    const changed = { items: [{ ...ITEM, text: "Student navodi alat, svrhu i mjesto." }] };
    expect((await publish(IVA, 0, changed)).status).toBe(409);
    expect(await (await publish(IVA, 1, changed)).json()).toMatchObject({ version: 2 });

    // (5)
    const before = (await list())[0]!.record!;
    const done = await check(IVA, 2);
    expect(done.status).toBe(200);
    const { checkedAt } = (await done.json()) as { checkedAt: string };
    expect((await list())[0]!.record).toMatchObject({ version: 2, checkedAt });
    expect(checkedAt >= before.checkedAt).toBe(true);
    expect((await check(IVA, 1)).status).toBe(409);

    // (6)
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    for (const change of [
      { unitId: "gama-test", expectedVersion: 0 },
      { documents: [{ ...DOCUMENT, dated: tomorrow }] },
      { documents: [{ ...DOCUMENT, dated: "2026-02-30" }] },
      { items: [{ ...ITEM, text: "Student\u200Bnavodi alat." }] },
      { items: [{ ...ITEM, level: 3 }] },
    ]) {
      expect((await publish(IVA, 2, change)).status, JSON.stringify(change)).toBe(422);
    }
    expect((await list())[0]!.record).toMatchObject({ version: 2 });
  } finally {
    await server?.close();
    await db.close();
  }
});
