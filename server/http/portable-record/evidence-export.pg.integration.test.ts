// NF-S-EVID-IZVOZ-SRV over the real tables and their RLS: the owner of the
// work gets a checked export; a segment whose receipt still waits for its
// signature is not in it (the last confirmed revision); the teacher of the
// course, another student and another institution get the same 404 as an
// unknown work (C-23); no session is 401. Invented data only
// (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { verifyEvidenceExport } from "../../evidence/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createEvidenceExportRouteFor } from "./evidence-export.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const DOCUMENT = "doc-a";
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43);

it("gives the owner the confirmed record only, and everyone else the 404 of a missing work", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let close: (() => Promise<void>) | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    // One segment accepted (reserved) for the owner; its receipt waits for its signature.
    const committed = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'request-izvoz-1', pg_temp.descriptor(),
         0, repeat('a',64), repeat('d',64), repeat('b',64)) AS outcome`,
    );
    expect(committed.rows[0]?.outcome).toBe("reserved");
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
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
    const pending = await withActor(STUDENT, async (tx) =>
      tx.query<{ status: string }>(
        "SELECT r.status FROM evidence.receipt r JOIN evidence.segment s ON s.id = r.segment_id WHERE s.document_id = $1",
        [DOCUMENT],
      ),
    );
    expect(pending.rows).toEqual([{ status: "pending_signature" }]);
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        createEvidenceExportRouteFor(
          { withActor },
          // Nothing is read from storage: the only segment is not confirmed yet.
          { payloads: { readImmutable: async () => ({ status: "not_found" }) } },
        ),
      ],
    });
    close = () => running.close();
    const get = (token: string | null, work = DOCUMENT) =>
      fetch(`http://127.0.0.1:${running.port}/api/v1/student/works/${work}/evidence-export`, {
        headers: token === null ? {} : { cookie: `__Host-ductus_session=${token}` },
      });

    const own = await get(STUDENT);
    expect(own.status).toBe(200);
    const files = unzipStored(new Uint8Array(await own.arrayBuffer()));
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: true,
      documentId: DOCUMENT,
      head: null,
      segments: 0,
    });

    for (const token of [TEACHER, OTHER_STUDENT, OTHER_TENANT]) {
      const answer = await get(token);
      expect(answer.status).toBe(404);
      expect(await answer.json()).toMatchObject({ code: "not_found" });
    }
    expect((await get(STUDENT, "doc-nema")).status).toBe(404);
    expect((await get(null)).status).toBe(401);
  } finally {
    await close?.();
    await db.close();
  }
});
