import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createWorkRetentionRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
let db: TestDatabase;
let server: Running;

// One rolled-back transaction and only the application role for the route.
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

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createWorkRetentionRoutesFor({ withActor }),
  });
});
afterEach(async () => {
  await server?.close();
  await db.close();
});

async function value(sql: string, args: string[] = []) {
  return (await db.query<{ result: string }>("SELECT " + sql + " AS result", args)).rows[0]!.result;
}
const ask = (who: string, sql: string) => value("pg_temp.ask($1, $2)", [who, sql]);

async function get(who: string, id = "doc-a", status = 200) {
  const token = await value("(SELECT token FROM tok WHERE name = $1)", [who]);
  const response = await fetch(
    "http://127.0.0.1:" + server.port + "/api/v1/works/" + encodeURIComponent(id) + "/retention",
    { headers: token ? { cookie: "__Host-ductus_session=" + token } : {} },
  );
  expect(response.status, who).toBe(status);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const body = await response.json();
  if (status !== 200)
    expect(body).toMatchObject({ status, code: status === 401 ? "unauthorized" : "not_found" });
  return body;
}

const empty = { deletionByRule: false, retention: { state: "not_submitted" } };
async function submit() {
  expect(
    await value(
      "pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), repeat('d',64), repeat('b',64))",
    ),
  ).toBe("reserved");
  expect(await ask("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
    "requested",
  );
}

it("returns only the frozen rule to the student, teacher and local administrator", async () => {
  expect(await get("ana")).toEqual(empty);
  expect(
    await ask(
      "iva",
      "SELECT institution.admin_set_retention_rule(NULL, 'essay', 'years', 5, 'not_stated', 'Ogledni popis', '8.1')::text",
    ),
  ).toBe("");
  await submit();
  expect(
    await ask(
      "iva",
      "SELECT institution.admin_set_retention_rule(NULL, 'essay', 'permanent', NULL, NULL, 'Novi popis', NULL)::text",
    ),
  ).toBe("");
  for (const actor of ["ana", "vesna", "iva"]) {
    expect(await get(actor)).toEqual({
      deletionByRule: false,
      retention: {
        state: "bound",
        kind: "years",
        years: 5,
        starts: "not_stated",
        listName: "Ogledni popis",
        listMark: "8.1",
      },
    });
  }
  for (const actor of ["dora", "marko", "lea", "tomo"]) await get(actor, "doc-a", 404);
  for (const id of ["missing", " doc-a", "doc-b"]) await get("iva", id, 404);
  for (const actor of ["anon", "closed", "expired"]) await get(actor, "doc-a", 401);
});

it("resolves only the teacher's current label and distinguishes an unset rule from no submission", async () => {
  expect(await ask("vesna", "SELECT collaboration.set_anonymous_grading({z1}, true)::text")).toBe(
    "true",
  );
  const label = await ask(
    "vesna",
    "SELECT shown_id FROM collaboration.shown_work_refs(ARRAY['doc-a'])",
  );
  expect(label).not.toBe("doc-a");
  expect(await get("vesna", label)).toEqual(empty);
  await submit();
  const unset = { deletionByRule: false, retention: { state: "not_set" } };
  expect(await get("ana")).toEqual(unset);
  expect(await get("vesna", label)).toEqual(unset);
  await get("vesna", "doc-a", 404);
  await get("iva", "doc-a", 404);
  for (const actor of ["marko", "dora", "ana", "iva"]) await get(actor, label, 404);
});

it("allows only the actual mentor to read the student's thesis rule as a teacher", async () => {
  await db.exec("SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED");
  await db.exec(readFileSync(new URL("mentorship.inc", FIXTURES), "utf8"));
  const doc = await ask("ana", "SELECT document_id FROM app.open_student_work({zm1})");
  expect(await get("marko", doc)).toEqual(empty);
  await get("vesna", doc, 404);
});

it("returns a list and mark at both database character limits, including supplementary characters", async () => {
  const listName = "A".repeat(199) + "📚";
  const listMark = "B".repeat(49) + "📚";
  expect(
    await value(
      "pg_temp.ask('iva', format('SELECT institution.admin_set_retention_rule(NULL, ''essay'', ''permanent'', NULL, NULL, %L, %L)::text', $1::text, $2::text))",
      [listName, listMark],
    ),
  ).toBe("");
  await submit();
  for (const actor of ["ana", "vesna", "iva"]) {
    expect(await get(actor)).toEqual({
      deletionByRule: false,
      retention: { state: "bound", kind: "permanent", listName, listMark },
    });
  }
});
