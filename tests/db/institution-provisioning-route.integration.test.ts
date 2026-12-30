import { createHash, randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createInstitutionProvisioning,
  createOpenSession,
  createWithActor,
} from "../../server/database/index.ts";
import {
  createDatabases,
  createInternalInstitutionRoutes,
  createLayers,
  createMeRoute,
  createMeStandingReader,
  type Running,
  startServer,
} from "../../server/http/index.ts";
import {
  createAppAdminReader,
  createMentorshipEligibilityReader,
  createJournalKeyReader,
  createMyAccountReader,
  createOperatorSessionReader,
} from "../../server/database/index.ts";

// Contract Ductus#2028 c.6993786629 §2 and §3.3 on real PostgreSQL: POST and
// GET /internal/v1/institutions over identity.aps_create_institution and a
// ductus_auth login, every answer of §2, then a login of the new home
// organisation through open_session with no restart, and GET /api/v1/me over
// a ductus_app login. Every institution, person and token is random and
// synthetic; the logins exist only while this file runs.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const AUTH_LOGIN = "it_provisioning_auth";
const APP_LOGIN = "it_provisioning_app";
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = randomBytes(32).toString("base64url");
const password = randomBytes(24).toString("hex");
const suffix = randomBytes(4).toString("hex");
const ISSUER = `http://idp-${suffix}.example.invalid:8090`;
const OPERATOR = randomUUID();
const OPERATOR_HOME = randomUUID();
const BODY = {
  operatorSubject: OPERATOR,
  slug: `it-prov-${suffix}`,
  displayName: "Fakultet za provjeru (test)",
  aaiHomeOrg: `prov-${suffix}.example`,
  oidcIssuer: ISSUER,
  seats: { student: 200, teacher: 50, network_engineer: 3, institution_admin: 1 },
  requestRef: "SINTETICKI-ZAHTJEV-1",
};
const STORED = (({ operatorSubject: _o, requestRef: _r, ...rest }) => rest)(BODY);
const SESSION = randomBytes(32).toString("base64url");

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const pools: pg.Pool[] = [];
let server: Running;
let auth: pg.Pool;

function loginPool(login: string): pg.Pool {
  const url = new URL(ADMIN_URL);
  url.username = login;
  url.password = password;
  const pool = new pg.Pool({ connectionString: url.href, max: 2 });
  pools.push(pool);
  return pool;
}

async function makeLogin(login: string, group: string): Promise<void> {
  await admin.query(`DROP ROLE IF EXISTS ${login}`);
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE %I', $1::text, $2::text, $3::text) AS ddl",
    [login, password, group],
  );
  await admin.query(ddl.rows[0]!.ddl);
}

beforeAll(async () => {
  // A synthetic infrastructure operator in force, in its own home institution.
  await admin.query("INSERT INTO identity.institution (id,slug,aai_home_org) VALUES ($1,$2,$3)", [
    OPERATOR_HOME,
    `it-prov-ops-${suffix}`,
    `prov-ops-${suffix}.example`,
  ]);
  await admin.query(
    "INSERT INTO identity.user_account (id,institution_id,oidc_issuer,oidc_subject,hr_edu_person_unique_id) VALUES ($1,$2,$3,$4,$5)",
    [OPERATOR, OPERATOR_HOME, `${ISSUER}/ops`, `ops-${suffix}`, `ops@prov-ops-${suffix}.example`],
  );
  await admin.query(
    "INSERT INTO identity.platform_operator (user_id,institution_id) VALUES ($1,$2)",
    [OPERATOR, OPERATOR_HOME],
  );
  await makeLogin(AUTH_LOGIN, "ductus_auth");
  await makeLogin(APP_LOGIN, "ductus_app");
  auth = loginPool(AUTH_LOGIN);
  const app = loginPool(APP_LOGIN);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      ...createInternalInstitutionRoutes({
        env: { DUCTURA_PROVISIONING_TOKEN: TOKEN },
        provisioning: createInstitutionProvisioning(auth),
      }),
      createMeRoute(
        createMyAccountReader(createWithActor(app)),
        createMentorshipEligibilityReader(createWithActor(app)),
        createMeStandingReader(
          createOperatorSessionReader(createWithActor(app)),
          createAppAdminReader(createWithActor(app)),
        ),
        createJournalKeyReader(createWithActor(app)),
      ),
    ],
  });
});

afterAll(async () => {
  await server?.close();
  for (const pool of pools) await pool.end();
  const cleaner = await admin.connect();
  try {
    await cleaner.query("BEGIN");
    // The trail and the operator registry refuse deletes; replica skips those triggers.
    await cleaner.query("SET LOCAL session_replication_role=replica");
    const slugs = [BODY.slug, `${BODY.slug}-b`, `${BODY.slug}-c`, `it-prov-ops-${suffix}`];
    const ids = (
      await cleaner.query<{ id: string }>(
        "SELECT id FROM identity.institution WHERE slug = ANY ($1)",
        [slugs],
      )
    ).rows.map((row) => row.id);
    await cleaner.query(
      "DELETE FROM audit.institution_onboarding_event WHERE institution_id = ANY ($1)",
      [ids],
    );
    await cleaner.query("DELETE FROM identity.platform_operator WHERE user_id = $1", [OPERATOR]);
    await cleaner.query("DELETE FROM identity.app_admin WHERE user_id = $1", [OPERATOR]);
    for (const table of [
      "identity.session",
      "identity.person_name",
      "identity.user_account",
      "identity.institution_seat",
      "identity.institution_issuer",
      "institution.institution_settings",
    ]) {
      await cleaner.query(`DELETE FROM ${table} WHERE institution_id = ANY ($1)`, [ids]);
    }
    await cleaner.query("DELETE FROM identity.institution WHERE id = ANY ($1)", [ids]);
    await cleaner.query("COMMIT");
  } finally {
    cleaner.release();
    await admin.query(`DROP ROLE IF EXISTS ${AUTH_LOGIN}`);
    await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
    await admin.end();
  }
});

type Answer = { status: number; body: string };
function send(method: string, path: string, headers: Record<string, string>, body?: string) {
  return new Promise<Answer>((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: server.port, method, path, headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
const bearer = { authorization: `Bearer ${TOKEN}` };
const provision = (body: unknown) =>
  send(
    "POST",
    "/internal/v1/institutions",
    { ...bearer, "content-type": "application/json" },
    JSON.stringify(body),
  );
const json = (answer: Answer) => JSON.parse(answer.body) as Record<string, unknown>;

/** Runs the requests and proves that they made no institution on the slug and no trail row. */
async function expectNothingWritten(slug: string, requests: () => Promise<void>): Promise<void> {
  const read = async () => {
    const found = await admin.query<{ institutions: number; events: number }>(
      `SELECT (SELECT count(*)::int FROM identity.institution WHERE slug = $1) AS institutions,
              (SELECT count(*)::int FROM audit.institution_onboarding_event
                WHERE operator_id = $2) AS events`,
      [slug, OPERATOR],
    );
    return found.rows[0]!;
  };
  const before = await read();
  await requests();
  expect(await read()).toEqual({ institutions: 0, events: before.events });
}

describe("provisioning of an institution instance on PostgreSQL", () => {
  let institutionId: string;

  it("201 creates every row of the institution", async () => {
    const answer = await provision(BODY);
    expect(answer.status).toBe(201);
    const body = json(answer);
    expect(body).toMatchObject({ slug: BODY.slug, status: "aktivna" });
    institutionId = body.institutionId as string;
    const seats = await admin.query(
      "SELECT role, seats FROM identity.institution_seat WHERE institution_id = $1 ORDER BY role",
      [institutionId],
    );
    expect(
      Object.fromEntries(seats.rows.map((r: { role: string; seats: number }) => [r.role, r.seats])),
    ).toEqual(BODY.seats);
  });

  it("one trail row names the operator, the request and source aps (ARH-B5)", async () => {
    const trail = await admin.query(
      `SELECT kind, operator_id AS "operatorId", request_ref AS "requestRef", source FROM audit.institution_onboarding_event WHERE institution_id = $1`,
      [institutionId],
    );
    expect(trail.rows).toEqual([
      { kind: "created", operatorId: OPERATOR, requestRef: BODY.requestRef, source: "aps" },
    ]);
  });

  it("200 with the same id for the same data, also when sent at the same time", async () => {
    const answers = await Promise.all([provision(BODY), provision(BODY), provision(BODY)]);
    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect(json(answer)).toEqual({ institutionId, slug: BODY.slug, status: "aktivna" });
    }
  });

  it("one 201, one institution and one trail row when a new slug is sent at the same time", async () => {
    const body = {
      ...BODY,
      slug: `${BODY.slug}-c`,
      aaiHomeOrg: `c-${BODY.aaiHomeOrg}`,
      requestRef: `${BODY.requestRef}-C`,
    };
    const answers = await Promise.all([provision(body), provision(body), provision(body)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 200, 201]);
    const ids = new Set(answers.map((answer) => json(answer).institutionId));
    expect(ids.size).toBe(1);
    const trail = await admin.query(
      `SELECT e.kind, e.source, e.institution_id AS id
         FROM audit.institution_onboarding_event e
         JOIN identity.institution i ON i.id = e.institution_id WHERE i.slug = $1`,
      [body.slug],
    );
    expect(trail.rows).toEqual([{ kind: "created", source: "aps", id: [...ids][0] }]);
  });

  it("503 for a version 1 body, with nothing written", async () => {
    const slug = `${BODY.slug}-b`;
    await expectNothingWritten(slug, async () => {
      const answer = await provision({ ...STORED, slug, aaiHomeOrg: `b-${BODY.aaiHomeOrg}` });
      expect([answer.status, answer.body]).toEqual([503, ""]);
    });
  });

  it("409 slug_zauzet for other data on the slug, domena_zauzeta for a taken home organisation", async () => {
    await expectNothingWritten(`${BODY.slug}-b`, async () => {
      let answer = await provision({ ...BODY, seats: { ...BODY.seats, student: 201 } });
      expect([answer.status, json(answer)]).toEqual([409, { greska: "slug_zauzet" }]);
      answer = await provision({ ...BODY, slug: `${BODY.slug}-b` });
      expect([answer.status, json(answer)]).toEqual([409, { greska: "domena_zauzeta" }]);
    });
  });

  it("403 nije_operater for a subject that is no operator in force, with nothing written and the cause only in the record", async () => {
    const other = { ...BODY, slug: `${BODY.slug}-b`, aaiHomeOrg: `b-${BODY.aaiHomeOrg}` };
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const expectRefused = async (body: typeof BODY, cause: string) => {
      stderr.mockClear();
      const answer = await provision(body);
      expect([answer.status, json(answer)]).toEqual([403, { greska: "nije_operater" }]);
      expect(stderr.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown)).toEqual([
        expect.objectContaining({ event: "internal_refusal", status: 403, cause }),
      ]);
    };
    await expectNothingWritten(other.slug, async () => {
      await expectRefused({ ...other, operatorSubject: randomUUID() }, "no_account");
      await admin.query(
        "UPDATE identity.platform_operator SET revoked_at = clock_timestamp() WHERE user_id = $1",
        [OPERATOR],
      );
      try {
        await expectRefused(other, "not_operator");
      } finally {
        await admin.query(
          "UPDATE identity.platform_operator SET revoked_at = NULL WHERE user_id = $1",
          [OPERATOR],
        );
      }
      await admin.query(
        `INSERT INTO identity.app_admin (user_id, institution_id)
         SELECT id, institution_id FROM identity.user_account WHERE id = $1`,
        [OPERATOR],
      );
      try {
        await expectRefused(other, "application_admin");
      } finally {
        await admin.query(
          "UPDATE identity.app_admin SET revoked_at = clock_timestamp() WHERE user_id = $1",
          [OPERATOR],
        );
        stderr.mockRestore();
      }
    });
  });

  it.each([
    ["request reference", "requestRef", "ZAHTJEV\u202e1"],
    ["request reference with U+0000", "requestRef", "ZAHTJEV\u00001"],
    ["display name", "displayName", "a\u202eb"],
  ])(
    "400 for a %s the database refuses (is_plain_label), with nothing written",
    async (_, polje, value) => {
      const slug = `${BODY.slug}-b`;
      await expectNothingWritten(slug, async () => {
        const answer = await provision({
          ...BODY,
          slug,
          aaiHomeOrg: `b-${BODY.aaiHomeOrg}`,
          [polje]: value,
        });
        expect([answer.status, json(answer)]).toEqual([400, { greska: "neispravan_unos", polje }]);
      });
    },
  );

  it("GET returns the instance, 404 for an unknown slug, 401 without the token", async () => {
    let answer = await send("GET", `/internal/v1/institutions/${BODY.slug}`, bearer);
    expect([answer.status, json(answer)]).toEqual([
      200,
      { institutionId, ...STORED, status: "aktivna" },
    ]);
    answer = await send("GET", `/internal/v1/institutions/${BODY.slug}-nema`, bearer);
    expect(answer.status).toBe(404);
    answer = await send("GET", `/internal/v1/institutions/${BODY.slug}`, {});
    expect(answer.status).toBe(401);
  });

  it("an account of the new home organisation signs in at once and reads itself on /api/v1/me", async () => {
    const opened = await createOpenSession(auth)({
      issuer: ISSUER,
      subject: `sub-${suffix}`,
      uniqueId: `ana@${BODY.aaiHomeOrg}`,
      homeOrg: BODY.aaiHomeOrg,
      givenName: "Ana",
      familyName: "Primjer",
      teacherEligible: false,
      tokenHash: createHash("sha256").update(SESSION, "utf8").digest(),
    });
    expect(opened.ok).toBe(true);
    const answer = await send("GET", "/api/v1/me", { cookie: `__Host-ductus_session=${SESSION}` });
    expect([answer.status, json(answer)]).toEqual([
      200,
      {
        institution: { slug: BODY.slug, displayName: BODY.displayName },
        // ARH-B1b (owner's decision O5): no role yet, so an empty list.
        roles: [],
        displayName: "Ana Primjer",
        // SRV-PRAVILA-FAKULTETA: a new institution has set no Lekta profile, so no unit.
        unit: null,
        journalScope: expect.stringMatching(/^[0-9a-f]{64}$/),
        sessionTag: expect.stringMatching(/^[0-9a-f]{64}$/),
        // SRV-MENTOR-PRAVO: no study data from either source, so not eligible.
        mentorshipEligible: false,
        // ARH-B1b: neither on the operator list nor the application administrator.
        operator: false,
        appAdmin: false,
      },
    ]);

    // SRV-JS: the same person in a second session has the same journal scope,
    // another person of the same institution a different one.
    const meIn = async (subject: string, uniqueId: string, givenName: string) => {
      const token = randomBytes(32).toString("base64url");
      const session = await createOpenSession(auth)({
        issuer: ISSUER,
        subject,
        uniqueId,
        homeOrg: BODY.aaiHomeOrg,
        givenName,
        familyName: "Primjer",
        teacherEligible: false,
        tokenHash: createHash("sha256").update(token, "utf8").digest(),
      });
      expect(session.ok).toBe(true);
      const me = await send("GET", "/api/v1/me", { cookie: `__Host-ductus_session=${token}` });
      expect(me.status).toBe(200);
      return { scope: json(me).journalScope, tag: json(me).sessionTag };
    };
    const scope = json(answer).journalScope;
    const tag = json(answer).sessionTag;
    // SRV-ST: the same session keeps its tag; a new login of the same person
    // and another person each get another one.
    const again = await send("GET", "/api/v1/me", { cookie: `__Host-ductus_session=${SESSION}` });
    expect(json(again).sessionTag).toBe(tag);
    const relogin = await meIn(`sub-${suffix}`, `ana@${BODY.aaiHomeOrg}`, "Ana");
    expect(relogin.scope).toBe(scope);
    expect(relogin.tag).not.toBe(tag);
    const other = await meIn(`sub-${suffix}-b`, `iva@${BODY.aaiHomeOrg}`, "Iva");
    expect(other.scope).not.toBe(scope);
    expect(new Set([tag, relogin.tag, other.tag]).size).toBe(3);
    const anonymous = await send("GET", "/api/v1/me", {
      cookie: `__Host-ductus_session=${randomBytes(32).toString("base64url")}`,
    });
    expect(anonymous.status).toBe(401);
  });

  it("the web process login cannot provision", async () => {
    await expect(
      createInstitutionProvisioning(pools[1]!).provision({ ...BODY, slug: `${BODY.slug}-b` }),
    ).rejects.toThrow();
  });
});
