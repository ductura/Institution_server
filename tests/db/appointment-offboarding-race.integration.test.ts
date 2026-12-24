import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// Who has left is not appointed (migration 20261227460000, pgTAP 445). pgTAP runs in one
// transaction and cannot hold two open, so here two real connections race an offboarding against
// each of the two appointments. (a) The offboarding runs first and stays uncommitted: the
// appointment must wait for it and is then refused, leaving no office and no event. (b) The
// appointment runs first and stays uncommitted: the offboarding must wait and then revokes the
// new office too. Either way nobody who has left holds an office.
// Loopback only; random synthetic rows, removed afterwards. Every person and faculty is invented.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The appointment race test runs only against a loopback database (DATABASE_URL).",
);
const applicationName = `it_appointment_race_${randomBytes(5).toString("hex")}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 3,
  application_name: applicationName,
});
const withActor = createWithActor(app);
const faculty = randomUUID();
const APPOINTMENTS = {
  admin: "institution.admin_appoint_admin",
  engineer: "identity.appoint_network_engineer",
} as const;
type Office = keyof typeof APPOINTMENTS;
const OFFICES = Object.keys(APPOINTMENTS) as Office[];
// Two administrators race each other over a teacher; each race has a teacher of its own.
const roles = {
  adminA: "admin",
  adminB: "admin",
  adminLeavesFirst: "teacher",
  engineerLeavesFirst: "teacher",
  adminAppointedFirst: "teacher",
  engineerAppointedFirst: "teacher",
} as const;
type Name = keyof typeof roles;
const names = Object.keys(roles) as Name[];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
const ids = Object.values(people).map((person) => person.id);

async function waitForBlocked(pattern: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [applicationName, pattern],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`No ${pattern} call reached PostgreSQL and waited on the open transaction.`);
}

// Runs one call in its own transaction and keeps it open until release().
function held<T>(session: string, sql: string, values: unknown[]) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ran!: () => void;
  const started = new Promise<void>((resolve) => {
    ran = resolve;
  });
  const done = withActor(session, async (tx) => {
    const rows = (await tx.query<T & pg.QueryResultRow>(sql, values)).rows;
    ran();
    await gate;
    return rows;
  });
  return { started, done, release };
}

/** The person's open offices, the events of an appointment and whether the departure is written. */
const state = async (id: string) =>
  (
    await admin.query<{ open: number; appointed: number; revoked: number; left: number }>(
      `SELECT (SELECT count(*)::int FROM institution.institution_role
                WHERE user_id = $1 AND revoked_at IS NULL)
              + (SELECT count(*)::int FROM identity.network_engineer_appointment
                  WHERE user_id = $1 AND revoked_at IS NULL) AS open,
              (SELECT count(*)::int FROM audit.institution_admin_event
                WHERE admin_id = $1 AND kind = 'appointed')
              + (SELECT count(*)::int FROM audit.network_engineer_event
                  WHERE engineer_id = $1 AND kind = 'appointed') AS appointed,
              (SELECT count(*)::int FROM audit.institution_admin_event
                WHERE admin_id = $1 AND kind = 'revoked')
              + (SELECT count(*)::int FROM audit.network_engineer_event
                  WHERE engineer_id = $1 AND kind = 'revoked') AS revoked,
              (SELECT count(*)::int FROM institution.person_offboarding WHERE user_id = $1) AS left`,
      [id],
    )
  ).rows[0]!;

const OFFBOARD =
  "SELECT revoked_roles AS \"revokedRoles\" FROM app.offboard_person($1, 'Izmisljeni odlazak')";

beforeAll(async () => {
  const suffix = randomBytes(6).toString("hex");
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `appointment-race-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet imenovanja')",
    [faculty],
  );
  for (const name of names) {
    const person = people[name];
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
      [person.id, faculty, `${suffix}-${name}`, `${suffix}-${name}@appointment-race.example`],
    );
    await admin.query(
      "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
      [person.token, person.id, faculty],
    );
    // An active administrator comes only from the operator procedure (DAN-525), on an invented request.
    if (roles[name] === "admin")
      await admin.query("SELECT institution.appoint_institution_admin($1, $2)", [
        person.id,
        `Zahtjev ${name}/2026`,
      ]);
    else
      await admin.query(
        "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
        [faculty, person.id],
      );
  }
});

afterAll(async () => {
  await app.end();
  // The audit rows are append-only; only a replica session removes this file's own.
  const cleaner = await admin.connect();
  try {
    await cleaner.query("BEGIN");
    await cleaner.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "audit.teacher_role_event",
      "audit.institution_admin_event",
      "audit.network_engineer_event",
      "institution.person_offboarding",
      "identity.network_engineer_appointment",
      "institution.institution_role",
    ])
      await cleaner.query(`DELETE FROM ${table} WHERE institution_id = $1`, [faculty]);
    await cleaner.query("COMMIT");
  } finally {
    cleaner.release();
  }
  await admin.query("DELETE FROM institution.institution_settings WHERE institution_id = $1", [
    faculty,
  ]);
  await admin.query("DELETE FROM identity.session WHERE user_id = ANY($1)", [ids]);
  await admin.query("DELETE FROM identity.user_account WHERE id = ANY($1)", [ids]);
  await admin.query("DELETE FROM identity.institution WHERE id = $1", [faculty]);
  expect(
    Number(
      (await admin.query("SELECT count(*) FROM identity.institution WHERE id = $1", [faculty]))
        .rows[0].count,
    ),
  ).toBe(0);
  await admin.end();
});

describe.each(OFFICES)(
  "the appointment of an %s racing an offboarding, two connections",
  (office) => {
    const call = `SELECT ${APPOINTMENTS[office]}($1) AS appointed`;

    it("waits for an uncommitted offboarding and then refuses the person, writing nothing", async () => {
      const person = people[`${office}LeavesFirst`].id;
      const leaving = held<{ revokedRoles: number }>(people.adminB.token, OFFBOARD, [person]);
      await leaving.started;
      const outcome = withActor(people.adminA.token, (tx) => tx.query(call, [person])).then(
        () => "committed",
        (error: { code?: string; message?: string }) => `${error.code} ${error.message}`,
      );
      try {
        await waitForBlocked(`%${APPOINTMENTS[office]}%`);
      } finally {
        leaving.release();
      }
      expect((await leaving.done)[0]!.revokedRoles).toBe(1);
      expect(await outcome).toBe("ZD403 forbidden");
      expect(await state(person)).toEqual({ open: 0, appointed: 0, revoked: 0, left: 1 });
    });

    it("makes an offboarding wait for an uncommitted appointment, and the offboarding revokes it", async () => {
      const person = people[`${office}AppointedFirst`].id;
      const appointing = held<{ appointed: boolean }>(people.adminA.token, call, [person]);
      await appointing.started;
      const outcome = withActor(people.adminB.token, (tx) =>
        tx.query<{ revokedRoles: number }>(OFFBOARD, [person]),
      ).then(
        (result) => result.rows[0]!.revokedRoles,
        (error: { code?: string; message?: string }) => `${error.code} ${error.message}`,
      );
      try {
        await waitForBlocked("%offboard_person%");
      } finally {
        appointing.release();
      }
      expect((await appointing.done)[0]!.appointed).toBe(true);
      // The teacher role and the new office.
      expect(await outcome).toBe(2);
      expect(await state(person)).toEqual({ open: 0, appointed: 1, revoked: 1, left: 1 });
    });
  },
);
