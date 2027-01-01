// R-152 on a real database: the withheld-item routes over their RPCs. Iva and
// Boris are administrators of fak-a, Lea of fak-b (fixtures/institution.inc;
// Boris is appointed here), Vesna a teacher. All persons and cases are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer } from "../index.ts";
import { createLegalHoldRoutesFor } from "../legal-hold/index.ts";
import { createWithheldItemRoutesFor } from "./index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const ORIGIN = "https://ductura.example.invalid";
const BASE = "/api/v1/institution/legal-holds";

it("records withheld items under a standing hold and keeps them listed after its release", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institution);
    await db.exec(
      "SELECT institution.appoint_institution_admin(pg_temp.id('boris'), 'Zahtjev boris/2026')",
    );
    const { rows } = await db.query<{ name: string; val: string }>("SELECT name, val FROM ref");
    const ids = new Map(rows.map(({ name, val }) => [name, val]));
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
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [
        ...createLegalHoldRoutesFor({ withActor }),
        ...createWithheldItemRoutesFor({ withActor }),
      ],
    });
    try {
      const IVA = "C";
      const BORIS = "F";
      const VESNA = "A";
      const LEA = "H";
      const call = async (actor: string, method: string, path: string, body?: unknown) => {
        const got = await fetch(`http://127.0.0.1:${server.port}${path}`, {
          method,
          headers: {
            cookie: `__Host-ductus_session=${actor.repeat(43)}`,
            ...(method === "POST"
              ? {
                  origin: ORIGIN,
                  "sec-fetch-site": "same-origin",
                  "content-type": "application/json",
                }
              : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: got.status, body: (await got.json()) as Record<string, unknown> };
      };
      const placed = await call(IVA, "POST", BASE, {
        subjectType: "student",
        subjectId: ids.get("ana")!,
        caseReference: "IZMISLJENI-SLUCAJ-2026-01",
      });
      expect(placed.status).toBe(201);
      const holdId = placed.body.holdId as string;
      const items = `${BASE}/${holdId}/withheld-items`;
      const note = { itemType: "private_note", basis: "student_privacy", itemDate: "2026-11-20" };
      expect(await call(BORIS, "GET", items)).toEqual({ status: 200, body: { items: [] } });

      // Not an administrator: 403. Another institution's administrator: 404.
      for (const [actor, status] of [
        [VESNA, 403],
        [LEA, 404],
      ] as const) {
        expect((await call(actor, "GET", items)).status).toBe(status);
        expect((await call(actor, "POST", items, note)).status).toBe(status);
      }
      // A day that does not exist is no valid input for anyone; a day to come is 422 only
      // after the role was asked.
      expect((await call(IVA, "POST", items, { ...note, itemDate: "2026-02-30" })).status).toBe(
        422,
      );
      expect((await call(IVA, "POST", items, { ...note, itemDate: "2099-01-01" })).status).toBe(
        422,
      );
      expect((await call(VESNA, "POST", items, { ...note, itemDate: "2099-01-01" })).status).toBe(
        403,
      );

      const requestKey = "0f0f0f0f-0000-4000-8000-0000000000ab";
      const made = await call(IVA, "POST", items, { ...note, requestKey });
      expect(made).toEqual({ status: 201, body: { itemId: expect.any(String) } });
      expect(await call(IVA, "POST", items, { ...note, requestKey })).toEqual(made);
      const other = { ...note, itemDate: "2026-11-19", requestKey };
      expect((await call(IVA, "POST", items, other)).status).toBe(409);

      const release = { reason: "Izmišljeni razlog: slučaj je zaključen." };
      expect((await call(BORIS, "POST", `${BASE}/${holdId}/release`, release)).status).toBe(200);
      expect((await call(IVA, "POST", items, note)).status).toBe(409);
      expect(await call(BORIS, "GET", items)).toEqual({
        status: 200,
        body: {
          items: [
            {
              itemId: made.body.itemId,
              ...note,
              recordedBy: ids.get("iva"),
              recordedAt: expect.any(String),
            },
          ],
        },
      });
    } finally {
      await server.close();
      // A touch still running would meet the rollback of close().
      await settled(db);
    }
  } finally {
    await db.close();
  }
});
