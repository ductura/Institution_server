import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";
import {
  createDatabases,
  createLayers,
  createNotificationsRoutesFor,
  createPersonalSettingsRoutesFor,
  type Running,
  startServer,
} from "../../server/http/index.ts";

// POST-SRV-SAZETAK (Daniel 12. 12. 2026., settings and sounds): GET
// /api/v1/notifications/digest on real PostgreSQL with RLS, a ductus_app login
// and the real withActor transaction. A person sets notifications.digest and
// notifications.digest_hour with PATCH /api/v1/settings/personal; the digest
// list reads them with the person's rights and makes one digest of the period
// with the unread count of each group, once. Nothing unread makes none, and
// nobody reads another's digest. Every institution, person and token is random
// and synthetic; the login exists only while this file runs.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_LOGIN = "it_notification_digest_route_app";
const ORIGIN = "https://ductura.example.invalid";
const password = randomBytes(24).toString("hex");
const suffix = randomBytes(4).toString("hex");
const inst = { a: randomUUID(), b: randomUUID() };
const user = { ana: randomUUID(), dora: randomUUID(), tomo: randomUUID() };
type Person = keyof typeof user;
const token = Object.fromEntries(
  Object.keys(user).map((name) => [name, randomBytes(32).toString("base64url")]),
) as Record<Person, string>;

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
let app: pg.Pool;
let server: Running;

async function seed(): Promise<void> {
  const q = (text: string, values: unknown[] = []) => admin.query(text, values);
  for (const [id, name] of [
    [inst.a, "a"],
    [inst.b, "b"],
  ] as const)
    await q("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      id,
      `it-digest-${name}-${suffix}`,
    ]);
  for (const [name, id] of Object.entries(user)) {
    const institution = name === "tomo" ? inst.b : inst.a;
    await q(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        id,
        institution,
        `https://issuer-${suffix}.test`,
        `sub-${name}`,
        `${name}@it-digest.example`,
      ],
    );
    await q(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [token[name as Person], id, institution],
    );
  }
  // Ana's unread notifications: two comments and one message; one read comment counts as none.
  for (const [kind, read] of [
    ["comment_posted", false],
    ["comment_posted", false],
    ["conversation_message", false],
    ["comment_posted", true],
  ] as const) {
    const target = randomUUID();
    await q(
      `INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id, read_at)
       VALUES ($1, $2, $3, $3 || ':' || $4, $4::uuid, CASE WHEN $5 THEN now() END)`,
      [inst.a, user.ana, kind, target, read],
    );
  }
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
    routes: [...createPersonalSettingsRoutesFor(main), ...createNotificationsRoutesFor(main)],
  });
});

afterAll(async () => {
  await server?.close();
  await app?.end();
  try {
    const ids = Object.values(user);
    const institutions = Object.values(inst);
    // Nothing cascades (033): the digests go before their notifications.
    await admin.query("DELETE FROM institution.notification_digest WHERE recipient_id = ANY ($1)", [
      ids,
    ]);
    await admin.query("DELETE FROM institution.notification WHERE recipient_id = ANY ($1)", [ids]);
    await admin.query("DELETE FROM settings.value WHERE institution_id = ANY ($1)", [institutions]);
    await admin.query("DELETE FROM settings.change WHERE changed_by = ANY ($1)", [ids]);
    await admin.query("DELETE FROM identity.session WHERE user_id = ANY ($1)", [ids]);
    await admin.query("DELETE FROM identity.user_account WHERE id = ANY ($1)", [ids]);
    await admin.query("DELETE FROM identity.institution WHERE id = ANY ($1)", [institutions]);
  } finally {
    await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
    await admin.end();
  }
});

const base = () => `http://127.0.0.1:${server.port}/api/v1`;
const cookie = (person: Person) => `__Host-ductus_session=${token[person]}`;
type Page = {
  notifications: { id: string; kind: string; frequency: string; unread: Record<string, number> }[];
  nextBefore: string | null;
};
const digests = async (person: Person, query = "") => {
  const response = await fetch(`${base()}/notifications/digest${query}`, {
    headers: { cookie: cookie(person) },
  });
  return { status: response.status, body: (await response.json()) as Page };
};
const choose = async (person: Person, digest: string) => {
  const response = await fetch(`${base()}/settings/personal`, {
    method: "PATCH",
    headers: {
      cookie: cookie(person),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      values: [
        { key: "notifications.digest", value: digest },
        // Midnight in UTC: the daily period has always started today.
        { key: "notifications.digest_hour", value: 0 },
        { key: "locale.time_zone", value: "UTC" },
      ],
    }),
  });
  expect(response.status).toBe(200);
};
const stored = async (person: Person) =>
  (
    await admin.query<{ count: string }>(
      "SELECT count(*) FROM institution.notification_digest WHERE recipient_id = $1",
      [user[person]],
    )
  ).rows[0]?.count;

it("makes no digest while the digest is off, the default", async () => {
  expect(await digests("ana")).toEqual({
    status: 200,
    body: { notifications: [], nextBefore: null },
  });
  expect(await stored("ana")).toBe("0");
});

it("makes one daily digest with the unread count of each group, once", async () => {
  await choose("ana", "daily");
  const first = await digests("ana");
  expect(first.status).toBe(200);
  expect(first.body.notifications).toEqual([
    expect.objectContaining({
      kind: "notification_digest",
      frequency: "daily",
      unread: {
        rokovi: 0,
        komentari: 2,
        predaje: 0,
        poruke: 1,
        mentorstvo: 0,
        ustanova: 0,
        sustav: 0,
      },
      readAt: null,
      archivedAt: null,
      snoozedUntil: null,
    }),
  ]);
  const again = await digests("ana");
  expect(again.body.notifications.map((n) => n.id)).toEqual([first.body.notifications[0]?.id]);
  expect(await stored("ana")).toBe("1");
});

it("makes no digest of nothing unread, and shows nobody another's digest", async () => {
  await choose("dora", "weekly");
  await choose("tomo", "daily");
  expect((await digests("dora")).body.notifications).toEqual([]);
  expect((await digests("tomo")).body.notifications).toEqual([]);
  expect([await stored("dora"), await stored("tomo")]).toEqual(["0", "0"]);
  const [own] = (await digests("ana")).body.notifications;
  expect((await digests("dora", `?before=${own?.id}`)).status).toBe(404);
});
