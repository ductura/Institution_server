// IDE-2FA-SRV-PROVEDBA: the second-factor gate over a real server and the real
// main database's state (app.my_second_factor through databases.main.totp.status).
// The proof is the session's: an administrator's session with a TOTP proof or
// a security-key proof passes, another session of the same person is refused,
// an administrator with nothing enrolled is asked to enrol, and a teacher is
// left to the handler, also on the signed_in routes of the institution's
// action record. Every person, token and key is random and synthetic.
// IDE-2FA-SRV-NASTAVNIK: while the institution's administrator keeps
// "teachers must use two-step sign-in" OFF a teacher's route runs as before;
// ON, a teacher without the proof is refused with the reason, and every change
// of the setting leaves one row in its trail.
import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  needsSecondFactorRoute,
  needsTeacherSecondFactorRoute,
  ROUTES,
} from "../../server/contracts/index.ts";
import {
  createDatabases,
  createLayers,
  createTeacherSecondFactorRoutesFor,
  type Route,
  type Running,
  startServer,
  withSecondFactorGate,
} from "../../server/http/index.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const ORIGIN = "https://ductura.example.invalid";
const ROUTE_ID = "institution.assistant-setting.get";
/**
 * signed_in routes that give an administrator more than other members: the
 * institution's action record, the network tools, the infrastructure views,
 * the institution's settings, mentor substitutions and thesis forms.
 */
const ACTION_LOG_IDS = [
  "institution.action-log.get",
  "institution.action-log-export.get",
  "support.network-tools.get",
  "support.network-tool-runs.post",
  "infrastructure.metrics.get",
  "infrastructure.permission.get",
  "settings.values.get",
  "mentorship.substitutions.get",
  "institution.thesis-forms.get",
] as const;
/** A teacher's GET route without path parameters, gated only by the teacher setting. */
const TEACHER_ROUTE = ROUTES.find(
  (route) =>
    route.method === "GET" &&
    !route.path.includes("{") &&
    needsTeacherSecondFactorRoute(route) &&
    !needsSecondFactorRoute(route),
)!;
const SETTING_PATH = "/api/v1/institution/teacher-two-step";
const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const databases = createDatabases();
let server: Running;
let handled = 0;

const token = () => randomBytes(32).toString("base64url");
const SESSION = "token_hash = sha256(convert_to($1, 'UTF8'))";

async function person(name: string): Promise<string> {
  const id = randomUUID();
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      id,
      institution,
      `https://issuer-2fa-${suffix}.test`,
      `sub-${name}-${id}`,
      `${name}-${id}@${suffix}.invalid`,
    ],
  );
  return id;
}
async function session(user: string): Promise<string> {
  const t = token();
  await admin.query(
    `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
     VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
    [t, user, institution],
  );
  return t;
}
const sessionId = async (t: string) =>
  (await admin.query<{ id: string }>(`SELECT id FROM identity.session WHERE ${SESSION}`, [t]))
    .rows[0]!.id;

/** An active TOTP credential of the user, and its proof in this session only. */
async function totpProof(user: string, t: string): Promise<void> {
  const credential = randomUUID();
  await admin.query(
    `INSERT INTO identity.totp_credential
       (id, user_id, institution_id, secret_ciphertext, secret_nonce, confirmed_at, last_step)
     VALUES ($1, $2, $3, $4, $5, now() - interval '1 minute', 1)`,
    [credential, user, institution, randomBytes(36), randomBytes(12)],
  );
  await admin.query(
    `INSERT INTO identity.session_webauthn_confirmation
       (session_id, institution_id, credential_id, confirmed_at, expires_at, factor_kind)
     SELECT s.id, s.institution_id, $2, now() - interval '1 second', s.expires_at, 'totp'
       FROM identity.session s WHERE s.id = $1`,
    [await sessionId(t), credential],
  );
}

/** An active security key of the user, and its proof in this session only. */
async function keyProof(user: string, t: string): Promise<void> {
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO identity.webauthn_credential (user_id, institution_id, credential_id, public_key)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [user, institution, randomBytes(32), randomBytes(65)],
  );
  await admin.query(
    `INSERT INTO identity.session_webauthn_confirmation
       (session_id, institution_id, credential_id, confirmed_at, expires_at, factor_kind)
     VALUES ($1, $2, $3, now() - interval '1 second', now() + interval '10 minutes', 'webauthn')`,
    [await sessionId(t), institution, rows[0]!.id],
  );
}

async function get(
  t: string,
  path = "/api/v1/institution/assistant-setting",
  method = "GET",
  body: Record<string, unknown> = { confirm: true },
) {
  const answer = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "ductus-protocol": "1",
      cookie: `__Host-ductus_session=${t}`,
      ...(method === "GET" ? {} : { "content-type": "application/json" }),
    },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  const text = await answer.text();
  return {
    status: answer.status,
    body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

const people: Record<"admin" | "bare" | "teacher", string> = { admin: "", bare: "", teacher: "" };
const tokens: Record<"totp" | "key" | "none" | "bare" | "teacher", string> = {
  totp: "",
  key: "",
  none: "",
  bare: "",
  teacher: "",
};

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-2fa-gate-${suffix}`,
  ]);
  people.admin = await person("admin");
  people.bare = await person("bare");
  people.teacher = await person("teacher");
  for (const user of [people.admin, people.bare]) {
    await admin.query("SELECT institution.appoint_institution_admin($1, $2)", [
      user,
      `Zahtjev ${suffix}`,
    ]);
  }
  for (const [user, role] of [[people.teacher, "teacher"]] as const) {
    await admin.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
       VALUES ($1, $2, $3, $4, now())`,
      [institution, user, role, people.admin],
    );
  }
  tokens.totp = await session(people.admin);
  tokens.key = await session(people.admin);
  tokens.none = await session(people.admin);
  tokens.bare = await session(people.bare);
  tokens.teacher = await session(people.teacher);
  await totpProof(people.admin, tokens.totp);
  await keyProof(people.admin, tokens.key);

  const routes: Route[] = [ROUTE_ID, ...ACTION_LOG_IDS, TEACHER_ROUTE.id].map((id) => ({
    contract: ROUTES.find((route) => route.id === id)!,
    handle: async (_request, response) => {
      handled += 1;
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
      [...routes, ...createTeacherSecondFactorRoutesFor(databases.main)],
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
    await client.query(
      `DELETE FROM identity.session_webauthn_confirmation f USING identity.session s
        WHERE s.id = f.session_id AND s.institution_id = $1`,
      [institution],
    );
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

describe("the second-factor gate over real PostgreSQL", () => {
  it("passes an administrator's session with a TOTP proof", async () => {
    const before = handled;
    expect((await get(tokens.totp)).status).toBe(200);
    expect(handled).toBe(before + 1);
  });

  it("passes an administrator's session with a security-key proof", async () => {
    const before = handled;
    expect((await get(tokens.key)).status).toBe(200);
    expect(handled).toBe(before + 1);
  });

  it("refuses another session of the same administrator: the proof is the session's", async () => {
    const before = handled;
    const answer = await get(tokens.none);
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ error: "forbidden", reason: "second_factor_required" });
    expect(handled).toBe(before);
  });

  it("asks an administrator with nothing enrolled to enrol a factor", async () => {
    const answer = await get(tokens.bare);
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ reason: "second_factor_enrolment_required" });
  });

  it("leaves a teacher to the handler, without a second factor", async () => {
    const before = handled;
    expect((await get(tokens.teacher)).status).toBe(200);
    expect(handled).toBe(before + 1);
  });

  it("asks the factor for the action record, the network tools and the infrastructure views, declared signed_in", async () => {
    for (const id of ACTION_LOG_IDS) {
      const route = ROUTES.find((r) => r.id === id)!;
      const path = route.path.replace("{tool}", "cache_clear");
      const call = (t: string) => get(t, path, route.method.toUpperCase());
      const before = handled;
      const refused = await call(tokens.none);
      expect(refused.status, id).toBe(403);
      expect(refused.body, id).toMatchObject({ reason: "second_factor_required" });
      expect((await call(tokens.bare)).body, id).toMatchObject({
        reason: "second_factor_enrolment_required",
      });
      expect(handled, id).toBe(before);
      expect((await call(tokens.totp)).status, id).toBe(200);
      expect((await call(tokens.teacher)).status, id).toBe(200);
      expect(handled, id).toBe(before + 2);
    }
  });

  it("teacher setting: OFF leaves a teacher's route to the handler, ON asks the teacher for the factor", async () => {
    const trail = async () =>
      (
        await admin.query<{ e: string }>(
          `SELECT format('%s %s', required::text, actor_id::text) AS e
             FROM identity.teacher_second_factor_event WHERE institution_id = $1
            ORDER BY occurred_at, id`,
          [institution],
        )
      ).rows.map((row) => row.e);
    const teacherPath = TEACHER_ROUTE.path;
    let before = handled;
    expect((await get(tokens.totp, SETTING_PATH)).body).toEqual({ required: false });
    expect((await get(tokens.teacher, teacherPath)).status).toBe(200);
    expect(handled).toBe(before + 1);

    // Only an administrator with the proof turns it on; a teacher cannot.
    expect((await get(tokens.teacher, SETTING_PATH, "PUT", { required: true })).status).toBe(403);
    expect((await get(tokens.bare, SETTING_PATH, "PUT", { required: true })).body).toMatchObject({
      reason: "second_factor_enrolment_required",
    });
    expect(await trail()).toEqual([]);
    const on = await get(tokens.totp, SETTING_PATH, "PUT", { required: true });
    expect(on.status).toBe(200);
    expect(on.body).toEqual({ changed: true });
    expect((await get(tokens.totp, SETTING_PATH, "PUT", { required: true })).body).toEqual({
      changed: false,
    });
    expect(await trail()).toEqual([`true ${people.admin}`]);

    before = handled;
    const refused = await get(tokens.teacher, teacherPath);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      error: "forbidden",
      reason: "second_factor_enrolment_required",
    });
    expect(handled).toBe(before);
    // An administrator's route still asks nothing of a teacher.
    expect((await get(tokens.teacher)).status).toBe(200);

    await totpProof(people.teacher, tokens.teacher);
    before = handled;
    expect((await get(tokens.teacher, teacherPath)).status).toBe(200);
    expect(handled).toBe(before + 1);

    expect((await get(tokens.totp, SETTING_PATH, "PUT", { required: false })).body).toEqual({
      changed: true,
    });
    expect(await trail()).toEqual([`true ${people.admin}`, `false ${people.admin}`]);
    const other = await session(people.teacher);
    expect((await get(other, teacherPath)).status).toBe(200);
  });

  it("answers 401 to a closed session", async () => {
    await admin.query(
      `UPDATE identity.session SET closed_at = now(), close_reason = 'logout' WHERE ${SESSION}`,
      [tokens.none],
    );
    expect((await get(tokens.none)).status).toBe(401);
  });
});
