// UVOZ-VECI-PROJEKTNI-SRV: the slug and the work type a size limit depends on,
// read on the real tables under RLS as ductus_app. Every person, document and
// faculty is invented; the rows are those of the shared pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import { createImportSizeContextReader } from "./size-context.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ANA = "D".repeat(43); // owner of doc-a, faculty fak-a, assignment z1 (an essay)
const DORA = "E".repeat(43); // in the same course, not the owner of doc-a

it("reads the slug and the work type for the owner only, never another's", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    const ids = await db.query<{ z1: string; z3: string }>(
      "SELECT pg_temp.id('z1')::text AS z1, pg_temp.id('z3')::text AS z3",
    );
    const { z1, z3 } = ids.rows[0]!;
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
    const reader = createImportSizeContextReader(withActor);

    expect(await reader.byDocument(ANA, "doc-a")).toEqual({
      status: "read",
      slug: "fak-a",
      workType: "essay",
    });
    // Another's work and a work of another faculty: no work type, the same answer as none.
    const none = { status: "read", slug: "fak-a", workType: null };
    expect(await reader.byDocument(DORA, "doc-a")).toEqual(none);
    expect(await reader.byDocument(ANA, "doc-b")).toEqual(none);
    expect(await reader.byDocument(ANA, "doc-unknown")).toEqual(none);

    expect(await reader.byAssignment(ANA, z1)).toEqual({
      status: "read",
      slug: "fak-a",
      workType: "essay",
    });
    expect(await reader.byAssignment(ANA, z3)).toEqual(none);
  } finally {
    await db.close();
  }
});
