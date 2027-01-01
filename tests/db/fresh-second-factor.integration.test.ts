// OC-85 and IDN-6-SRV: a confirmation at most 15 minutes old before a sensitive
// action, over a real server and the real main database
// (app.fresh_second_factor_refusal). Each route of
// FRESH_SECOND_FACTOR_ROUTE_IDS runs behind the second-factor gate, as in
// server.ts, with an old confirmation, a fresh one and no factor; the grade is
// in server/http/work-rubric/work-grade.pg.integration.test.ts. Every person,
// token and key is random and synthetic.
import { randomBytes, randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FRESH_SECOND_FACTOR_ROUTE_IDS, ROUTES } from "../../server/contracts/index.ts";
import {
  createDatabases,
  createFreshSecondFactorReader,
  createLayers,
  type Running,
  startServer,
  withFreshSecondFactor,
  withSecondFactorGate,
} from "../../server/http/index.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const ORIGIN = "https://ductura.example.invalid";
const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const databases = createDatabases();
let server: Running;
let handled: string[] = [];

type Factor = "totp" | "webauthn";
type Person = { readonly id: string; readonly token: string; readonly factor: Factor | null };

async function person(role: "admin" | "teacher" | null, factor: Factor | null): Promise<Person> {
  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      id,
      institution,
      `https://issuer-fresh-${suffix}.test`,
      `sub-${id}`,
      `${id}@${suffix}.invalid`,
    ],
  );
  await admin.query(
    `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
     VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
    [token, id, institution],
  );
  if (role === "admin") {
    await admin.query("SELECT institution.appoint_institution_admin($1, $2)", [
      id,
      `Zahtjev ${suffix}`,
    ]);
  } else if (role === "teacher") {
    await admin.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
       VALUES ($1, $2, 'teacher', $3, now())`,
      [institution, id, people.admin.id],
    );
  }
  if (factor === "totp") {
    await admin.query(
      `INSERT INTO identity.totp_credential
         (id, user_id, institution_id, secret_ciphertext, secret_nonce, confirmed_at, last_step)
       VALUES ($1, $2, $3, $4, $5, now(), 1)`,
      [randomUUID(), id, institution, randomBytes(36), randomBytes(12)],
    );
  } else if (factor === "webauthn") {
    await admin.query(
      `INSERT INTO identity.webauthn_credential (user_id, institution_id, credential_id, public_key)
       VALUES ($1, $2, $3, $4)`,
      [id, institution, randomBytes(32), randomBytes(65)],
    );
  }
  return { id, token, factor };
}

/** The proof of the person's session, given `minutes` ago, as the confirmation routes store it. */
async function confirmed({ id, factor }: Person, minutes: number): Promise<void> {
  const credential =
    factor === "totp" ? "identity.totp_credential" : "identity.webauthn_credential";
  await admin.query(
    `INSERT INTO identity.session_webauthn_confirmation
       (session_id, institution_id, credential_id, confirmed_at, expires_at, factor_kind)
     SELECT s.id, s.institution_id, c.id, now() - make_interval(mins => $2),
            CASE $3 WHEN 'totp' THEN s.expires_at
                    ELSE now() - make_interval(mins => $2) + interval '15 minutes' END, $3
       FROM identity.session s JOIN ${credential} c ON c.user_id = s.user_id
      WHERE s.user_id = $1
     ON CONFLICT (session_id, factor_kind) DO UPDATE
       SET confirmed_at = excluded.confirmed_at, expires_at = excluded.expires_at`,
    [id, minutes, factor],
  );
}

async function call(id: string, token: string | null) {
  const route = ROUTES.find((r) => r.id === id)!;
  const write = route.method.toUpperCase() !== "GET";
  const answer = await fetch(
    `http://127.0.0.1:${server.port}${route.path.replace(/\{[^}]+\}/gu, randomUUID())}`,
    {
      method: route.method.toUpperCase(),
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "ductus-protocol": "1",
        ...(token === null ? {} : { cookie: `__Host-ductus_session=${token}` }),
        ...(write ? { "content-type": "application/json" } : {}),
      },
      ...(write ? { body: "{}" } : {}),
    },
  );
  const text = await answer.text();
  return {
    status: answer.status,
    body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

const people = {} as Record<
  "admin" | "student" | "teacher" | "bareStudent" | "bareTeacher" | "bareAdmin",
  Person
>;
const EXPORT = "student.evidence-export.get";
const CONCLUSION = "teacher.work-conclusion-export.get";
const DELETION = "institution.deletion-request-approve.post";
/** Who the action belongs to, with a factor. */
const ACTOR = { [EXPORT]: "student", [CONCLUSION]: "teacher", [DELETION]: "admin" } as const;

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-fresh-${suffix}`,
  ]);
  people.admin = await person("admin", "totp");
  people.bareAdmin = await person("admin", null);
  people.student = await person(null, "webauthn");
  people.bareStudent = await person(null, null);
  people.teacher = await person("teacher", "totp");
  people.bareTeacher = await person("teacher", null);
  const routes = [...FRESH_SECOND_FACTOR_ROUTE_IDS].map((id) => ({
    contract: ROUTES.find((route) => route.id === id)!,
    handle: async (_request: unknown, response: ServerResponse) => {
      handled.push(id);
      response.statusCode = 200;
      response.end("{}");
    },
  }));
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases,
    routes: withSecondFactorGate(
      withFreshSecondFactor(routes, createFreshSecondFactorReader(databases.main.withActor)),
      databases.main.totp.status,
    ),
  });
});

afterAll(async () => {
  await server?.close();
  await databases.close();
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    const tables = await client.query<{ t: string }>(
      `SELECT format('%I.%I', c.table_schema, c.table_name) AS t FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.column_name = 'institution_id' AND t.table_type = 'BASE TABLE'
          AND c.table_schema NOT IN ('pg_catalog', 'information_schema', 'public', 'pgboss')`,
    );
    for (const { t } of tables.rows) {
      await client.query(`DELETE FROM ${t} WHERE institution_id = $1`, [institution]);
    }
    await client.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await admin.end();
  }
});

describe("a fresh second factor before a sensitive action, over real PostgreSQL", () => {
  it("covers every sensitive route", () => {
    expect(Object.keys(ACTOR).toSorted()).toEqual([...FRESH_SECOND_FACTOR_ROUTE_IDS].toSorted());
  });

  it.each([EXPORT, CONCLUSION, DELETION] as const)(
    "%s: an old confirmation is refused, a fresh one goes on",
    async (id) => {
      const actor = people[ACTOR[id]];
      handled = [];
      const required = {
        status: 403,
        body: { error: "forbidden", reason: "second_factor_required" },
      };
      expect(await call(id, actor.token), "never confirmed").toMatchObject(required);
      await confirmed(actor, 16);
      expect(await call(id, actor.token), "16 minutes ago").toMatchObject(required);
      expect(handled).toEqual([]);
      await confirmed(actor, 14);
      expect((await call(id, actor.token)).status, "14 minutes ago").toBe(200);
      expect(handled).toEqual([id]);
    },
  );

  it("a person with no factor goes on as before; an administrator is asked to enrol one", async () => {
    handled = [];
    expect((await call(EXPORT, people.bareStudent.token)).status).toBe(200);
    expect((await call(EXPORT, people.bareTeacher.token)).status).toBe(200);
    expect((await call(CONCLUSION, people.bareTeacher.token)).status).toBe(200);
    expect(handled).toEqual([EXPORT, EXPORT, CONCLUSION]);
    expect(await call(DELETION, people.bareAdmin.token)).toMatchObject({
      status: 403,
      body: { reason: "second_factor_enrolment_required" },
    });
    expect(handled).toHaveLength(3);
  });

  it("a teacher with no factor is asked to enrol one while the institution requires it", async () => {
    await admin.query(
      `INSERT INTO identity.teacher_second_factor_setting (institution_id, required, updated_by)
       VALUES ($1, true, $2)`,
      [institution, people.admin.id],
    );
    handled = [];
    for (const id of [EXPORT, CONCLUSION]) {
      expect(await call(id, people.bareTeacher.token), id).toMatchObject({
        status: 403,
        body: { reason: "second_factor_enrolment_required" },
      });
    }
    expect((await call(EXPORT, people.bareStudent.token)).status).toBe(200);
    expect(handled).toEqual([EXPORT]);
  });

  it("another session of the same person has no confirmation", async () => {
    const token = randomBytes(32).toString("base64url");
    await admin.query(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [token, people.student.id, institution],
    );
    expect((await call(EXPORT, people.student.token)).status).toBe(200);
    expect(await call(EXPORT, token)).toMatchObject({
      status: 403,
      body: { reason: "second_factor_required" },
    });
  });

  it("a session that is not live is a 401, never a reason", async () => {
    handled = [];
    for (const id of FRESH_SECOND_FACTOR_ROUTE_IDS) {
      const answer = await call(id, "X".repeat(43));
      expect(answer.status, id).toBe(401);
      expect(answer.body, id).not.toHaveProperty("reason");
    }
    expect(handled).toEqual([]);
  });
});
