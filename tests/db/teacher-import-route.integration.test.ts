import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";
import {
  createAdminActionLogRouteFor,
  createDatabases,
  createLayers,
  createTeacherImportRoutesFor,
  type Running,
  startServer,
} from "../../server/http/index.ts";

// NF-A-UVOZ-NASTAVNIKA-SRV (Ductus#2071): the teacher import end to end over real PostgreSQL with
// RLS and a ductus_app login. An administrator previews a file (nobody imported), confirms it
// (exactly the new rows become candidates), confirms again (same answer, nobody twice), reads the
// import with each candidate's binding, and sees the binding appear at the first sign-in. Another
// institution's administrator finds nothing (404), a teacher and a user without a role are 403, a
// request without a session 401, a malformed id or body 422; the database log records the
// confirmation, the published log leaves it out. Every institution, person and token is random and
// synthetic; the login exists only while this file runs.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_LOGIN = "it_teacher_import_route_app";
const ORIGIN = "https://ductura.example.invalid";
const password = randomBytes(24).toString("hex");
const suffix = randomBytes(4).toString("hex");
const inst = { a: randomUUID(), b: randomUUID() };
const user = {
  admin: randomUUID(),
  teacher: randomUUID(),
  plain: randomUUID(),
  adminB: randomUUID(),
};
type Who = keyof typeof user;
const homeOf = (who: Who) => (who === "adminB" ? inst.b : inst.a);
const ISSUER = `https://issuer-${suffix}.test`;
const idOf = (name: string) => `${name.toLowerCase()}-${suffix}@it-teacher.example`;
const token = Object.fromEntries(
  Object.keys(user).map((name) => [name, randomBytes(32).toString("base64url")]),
) as Record<Who, string>;
const LATE_ACCOUNT = randomUUID();

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
let app: pg.Pool;
let server: Running;

async function seed(): Promise<void> {
  const q = (text: string, values: unknown[] = []) => admin.query(text, values);
  for (const [name, id] of Object.entries(inst)) {
    await q("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      id,
      `it-tim-${name}-${suffix}`,
    ]);
  }
  for (const [name, id] of Object.entries(user) as [Who, string][]) {
    await q(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, homeOf(name), ISSUER, `sub-${name}`, idOf(name)],
    );
    await q(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [token[name], id, homeOf(name)],
    );
  }
  await q(
    `INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
     VALUES ($1, $2, 'Ivo', 'Izmišljeni')`,
    [user.teacher, inst.a],
  );
  await q(
    `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
     VALUES ($1, $2, 'teacher', $2, now())`,
    [inst.a, user.teacher],
  );
  // Administrators only through the operator procedure (DAN-525), on invented requests.
  await q("SELECT institution.appoint_institution_admin($1, $2)", [user.admin, "Zahtjev T/2026"]);
  await q("SELECT institution.appoint_institution_admin($1, $2)", [user.adminB, "Zahtjev T/2027"]);
}

beforeAll(async () => {
  await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [APP_LOGIN, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  await seed();
  const url = new URL(ADMIN_URL);
  url.username = APP_LOGIN;
  url.password = password;
  app = new pg.Pool({ connectionString: url.href, max: 2 });
  const main = { withActor: createWithActor(app) };
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [...createTeacherImportRoutesFor(main), createAdminActionLogRouteFor(main)],
  });
});

afterAll(async () => {
  await server?.close();
  await app?.end();
  // The audit tables and the import are append-only even for the superuser (ZD409), so this
  // file's rows go with the triggers off, in one transaction, children first.
  try {
    const insts = Object.values(inst);
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "institution.teacher_candidate",
      "institution.teacher_import_entry",
      "institution.teacher_import",
      "audit.institution_admin_event",
      "institution.institution_role",
      "identity.session",
      "identity.person_name",
      "identity.user_account",
    ]) {
      await admin.query(`DELETE FROM ${table} WHERE institution_id = ANY ($1)`, [insts]);
    }
    await admin.query("DELETE FROM identity.institution WHERE id = ANY ($1)", [insts]);
    await admin.query("COMMIT");
  } finally {
    await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
    await admin.end();
  }
});

type Answer = { status: number; body: Record<string, unknown> };
function call(
  cookie: string | null,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<Answer> {
  const text = body === undefined ? "" : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        method,
        path,
        headers: {
          ...(method === "POST"
            ? {
                origin: ORIGIN,
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(text)),
              }
            : {}),
          ...(cookie === null ? {} : { cookie: `__Host-ductus_session=${cookie}` }),
        },
      },
      (res) => {
        let got = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (got += chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: JSON.parse(got) as Record<string, unknown>,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(text);
  });
}
const PREVIEW = "/api/v1/institution/admin/teacher-imports";
const readPath = (id: string) => `${PREVIEW}/${id}`;
const confirmPath = (id: string) => `${PREVIEW}/${id}/confirm`;
const preview = (who: Who | null, csv: string) =>
  call(who === null ? null : token[who], "POST", PREVIEW, { csv });
const confirm = (who: Who | null, id: string) =>
  call(who === null ? null : token[who], "POST", confirmPath(id), {});
const read = (who: Who | null, id: string) =>
  call(who === null ? null : token[who], "GET", readPath(id));
const csv = (rows: readonly string[]) =>
  ["identifikator;ime;prezime", ...rows].join("\r\n") + "\r\n";
// New people (one who never signed in, one who will), the teacher with his own name in another
// case, the teacher's identifier with another name, a row twice and an identifier without a domain.
const FILE = csv([
  `${idOf("nova")};Nova;Nastavnica`,
  ` ${idOf("kasnija").toUpperCase()} ;Kasnija;Nastavnica`,
  `${idOf("teacher")};IVO;izmišljeni`,
  `${idOf("nova")};Nova;Nastavnica`,
  "bez-domene;Ena;Izmišljena",
]);
const candidates = async () =>
  (
    await admin.query<{ identifier: string }>(
      "SELECT identifier FROM institution.teacher_candidate WHERE institution_id = $1 ORDER BY identifier",
      [inst.a],
    )
  ).rows.map((row) => row.identifier);

describe("NF-A-UVOZ-NASTAVNIKA-SRV: teacher import end to end over real PostgreSQL", () => {
  let importId = "";

  it("a preview sorts every row and imports nobody", async () => {
    const got = await preview("admin", FILE);
    expect(got.status).toBe(200);
    expect(got.body.counts).toEqual({ new: 3, alreadyImported: 0, unsuitable: 2 });
    const rows = got.body.rows as { line: number; status: string; reason: string | null }[];
    expect(rows.map((row) => [row.line, row.status, row.reason])).toEqual([
      [2, "new", null],
      [3, "new", null],
      [4, "new", null],
      [5, "unsuitable", "duplicate"],
      [6, "unsuitable", "invalid_identifier"],
    ]);
    expect(await candidates()).toEqual([]);
    importId = got.body.importId as string;
    const wrongName = await preview("admin", csv([`${idOf("teacher")};Ana;Izmišljeni`]));
    expect((wrongName.body.rows as { reason: string }[])[0]!.reason).toBe("name_mismatch");
  });

  it("401 without a session, 403 for anybody but an administrator, 404 for another institution", async () => {
    expect((await preview(null, FILE)).status).toBe(401);
    expect((await confirm(null, importId)).status).toBe(401);
    expect((await read(null, importId)).status).toBe(401);
    for (const who of ["teacher", "plain"] as const) {
      expect((await preview(who, FILE)).status).toBe(403);
      expect((await confirm(who, importId)).status).toBe(403);
      expect((await read(who, importId)).status).toBe(403);
    }
    expect((await confirm("adminB", importId)).status).toBe(404);
    expect((await read("adminB", importId)).status).toBe(404);
    expect((await read("admin", randomUUID())).status).toBe(404);
    expect(await candidates()).toEqual([]);
  });

  it("422 for a malformed id, body, query or file", async () => {
    expect((await read("admin", "nije-uuid")).status).toBe(422);
    expect((await call(token.admin, "GET", `${readPath(importId)}?x=1`)).status).toBe(422);
    expect((await confirm("admin", "nije-uuid")).status).toBe(422);
    expect((await call(token.admin, "POST", PREVIEW, { csv: FILE, extra: 1 })).status).toBe(422);
    const noColumns = await preview("admin", "ime;prezime\r\nAna;Izmišljena\r\n");
    expect([noColumns.status, noColumns.body.code]).toEqual([422, "roster_columns_missing"]);
  });

  it("a confirmation imports exactly the new rows, and a repeat changes nothing", async () => {
    const first = await confirm("admin", importId);
    expect(first).toMatchObject({
      status: 200,
      body: { imported: 3, alreadyImported: 0, alreadyConfirmed: false },
    });
    const expected = [idOf("kasnija"), idOf("nova"), idOf("teacher")].sort();
    expect(await candidates()).toEqual(expected);
    const again = await confirm("admin", importId);
    expect(again.body).toEqual({ imported: 3, alreadyImported: 0, alreadyConfirmed: true });
    expect(await candidates()).toEqual(expected);
  });

  it("the read binds a candidate to its account, and at its first sign-in", async () => {
    const before = await read("admin", importId);
    expect(before.status).toBe(200);
    const people = before.body.candidates as { identifier: string; personId: string | null }[];
    expect(Object.fromEntries(people.map((p) => [p.identifier, p.personId]))).toEqual({
      [idOf("kasnija")]: null,
      [idOf("nova")]: null,
      [idOf("teacher")]: user.teacher,
    });
    // The first sign-in creates the account with the candidate's identifier.
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, $3, 'sub-kasnija', $4)`,
      [LATE_ACCOUNT, inst.a, ISSUER, idOf("kasnija")],
    );
    const after = await read("admin", importId);
    const late = (after.body.candidates as { identifier: string; personId: string | null }[]).find(
      (p) => p.identifier === idOf("kasnija"),
    );
    expect(late?.personId).toBe(LATE_ACCOUNT);
    expect(after.body).toMatchObject({ rowCount: 3, imported: 3, alreadyImported: 0 });
  });

  it("the same file again is all already imported", async () => {
    const second = await preview("admin", FILE);
    expect(second.body.counts).toEqual({ new: 0, alreadyImported: 3, unsuitable: 2 });
    const done = await confirm("admin", second.body.importId as string);
    expect(done.body).toEqual({ imported: 0, alreadyImported: 0, alreadyConfirmed: false });
  });

  it("the database log holds each confirmation; the published log leaves the kind out", async () => {
    const logged = await createWithActor(app)(token.admin, (tx) =>
      tx.query<{ imported: number }>(
        `SELECT enrolled_count AS "imported" FROM app.admin_action_log()
          WHERE action = 'teacher_import_confirmed' ORDER BY enrolled_count`,
      ),
    );
    expect(logged.rows.map((row) => row.imported)).toEqual([0, 3]);
    const log = await call(token.admin, "GET", "/api/v1/institution/admin-actions");
    expect(log.status).toBe(200);
    const text = JSON.stringify(log.body);
    expect(text).not.toContain("teacher_import_confirmed");
    expect(text).not.toContain("it-teacher.example");
  });

  it("round trip: the largest list with edge characters reads back and imports again unchanged", async () => {
    // RFC 4180: a cell with the separator, a quote or a line break is quoted, quotes doubled.
    const cell = (value: string) =>
      /[;"\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    const NAMES = [
      ["Ana {Mala}", "Izmišljena \\ Druga"],
      ["Ivo ~ and", "Kovač; ml."],
      ['Eva "Eki"', "Fakultet and Zavod"],
      ["Đuro", "Čačić-Šimić"],
    ] as const;
    const rows = Array.from({ length: 1000 }, (_, at) => {
      const [given, family] = NAMES[at % NAMES.length]!;
      return { identifier: idOf(`rt${at}`), givenName: `${given} ${at}`, familyName: family };
    });
    const file = (list: readonly { identifier: string; givenName: string; familyName: string }[]) =>
      csv(list.map((row) => [row.identifier, row.givenName, row.familyName].map(cell).join(";")));
    const first = await preview("admin", file(rows));
    expect(first.status).toBe(200);
    expect(first.body.counts).toEqual({ new: 1000, alreadyImported: 0, unsuitable: 0 });
    const done = await confirm("admin", first.body.importId as string);
    expect(done.body).toEqual({ imported: 1000, alreadyImported: 0, alreadyConfirmed: false });
    const back = await read("admin", first.body.importId as string);
    const people = back.body.candidates as {
      identifier: string;
      givenName: string;
      familyName: string;
    }[];
    expect(people).toHaveLength(1000);
    const byId = (list: readonly { identifier: string }[]) =>
      [...list].sort((a, b) => (a.identifier < b.identifier ? -1 : 1));
    expect(
      byId(
        people.map(({ identifier, givenName, familyName }) => ({
          identifier,
          givenName,
          familyName,
        })),
      ),
    ).toEqual(byId(rows));
    // The read, written out again, is the same list: every row already imported, nothing cut.
    const again = await preview("admin", file(people));
    expect(again.body.counts).toEqual({ new: 0, alreadyImported: 1000, unsuitable: 0 });
    const echoed = again.body.rows as {
      identifier: string;
      givenName: string;
      familyName: string;
    }[];
    expect(
      byId(
        echoed.map(({ identifier, givenName, familyName }) => ({
          identifier,
          givenName,
          familyName,
        })),
      ),
    ).toEqual(byId(rows));
    // One row more than the largest list is refused whole, never cut.
    const tooMany = await preview(
      "admin",
      file([...rows, { identifier: idOf("rt1000"), givenName: "Jedan", familyName: "Previše" }]),
    );
    expect([tooMany.status, tooMany.body.code]).toEqual([422, "roster_too_many_rows"]);
  });
});
