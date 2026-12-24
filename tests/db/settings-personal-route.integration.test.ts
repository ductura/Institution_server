import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";
import {
  createDatabases,
  createLayers,
  createPersonalSettingsRoutesFor,
  type Running,
  startServer,
} from "../../server/http/index.ts";

// POST-SRV-OSOBNO-TEMELJ (Daniel 12. 12. 2026., settings and sounds): GET and
// PATCH /api/v1/settings/personal over settings.read_values and
// settings.set_value on real PostgreSQL with RLS, a ductus_app login and the
// real withActor transaction. A student, a teacher, an institution
// administrator and a network engineer each read and write only their own
// personal rows; a set with one key the database refuses changes none of them.
// Every institution, person and token is random and synthetic; the login exists
// only while this file runs.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_LOGIN = "it_settings_personal_route_app";
const ORIGIN = "https://ductura.example.invalid";
const password = randomBytes(24).toString("hex");
const suffix = randomBytes(4).toString("hex");
const inst = { a: randomUUID(), b: randomUUID() };
const user = {
  student: randomUUID(),
  teacher: randomUUID(),
  admin: randomUUID(),
  engineer: randomUUID(),
  otherStudent: randomUUID(),
};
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
  ] as const) {
    await q("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      id,
      `it-personal-${name}-${suffix}`,
    ]);
  }
  for (const [name, id] of Object.entries(user)) {
    const institution = name === "otherStudent" ? inst.b : inst.a;
    await q(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        id,
        institution,
        `https://issuer-${suffix}.test`,
        `sub-${name}`,
        `${name}@it-personal.example`,
      ],
    );
    await q(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [token[name as Person], id, institution],
    );
  }
  await q(
    `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
     VALUES ($1, $2, 'teacher', $2, now())`,
    [inst.a, user.teacher],
  );
  await q(
    `INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by, appointed_at)
     VALUES ($1, $2, $2, now() - interval '1 day')`,
    [inst.a, user.engineer],
  );
  // The operator procedure, the only way an administrator comes into office.
  await q("SELECT institution.appoint_institution_admin($1, $2)", [user.admin, "Zahtjev P/2026"]);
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
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [...createPersonalSettingsRoutesFor({ withActor: createWithActor(app) })],
  });
});

afterAll(async () => {
  await server?.close();
  await app?.end();
  // As the superuser: the history refuses DELETE to every other role.
  try {
    const ids = Object.values(user);
    await admin.query("DELETE FROM settings.value WHERE institution_id = ANY ($1)", [
      Object.values(inst),
    ]);
    await admin.query("DELETE FROM settings.change WHERE changed_by = ANY ($1)", [ids]);
    await admin.query("DELETE FROM identity.session WHERE user_id = ANY ($1)", [ids]);
    await admin.query(
      "DELETE FROM identity.network_engineer_appointment WHERE institution_id = $1",
      [inst.a],
    );
    // The appointment trail is append-only: removed with its triggers off.
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    await admin.query("DELETE FROM audit.teacher_role_event WHERE institution_id = ANY ($1)", [
      Object.values(inst),
    ]);
    await admin.query("DELETE FROM institution.institution_role WHERE user_id = ANY ($1)", [ids]);
    await admin.query("COMMIT");
    await admin.query("DELETE FROM identity.user_account WHERE id = ANY ($1)", [ids]);
    await admin.query("DELETE FROM identity.institution WHERE id = ANY ($1)", [
      Object.values(inst),
    ]);
  } finally {
    await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
    await admin.end();
  }
});

const url = () => `http://127.0.0.1:${server.port}/api/v1/settings/personal`;
const cookie = (person: Person) => `__Host-ductus_session=${token[person]}`;
const get = (person: Person) => fetch(url(), { headers: { cookie: cookie(person) } });
const patch = (person: Person, values: unknown) =>
  fetch(url(), {
    method: "PATCH",
    headers: {
      cookie: cookie(person),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({ values }),
  });
type State = { values: { key: string; value: unknown; source: string }[]; changed?: string[] };
// The two keys these cases write; every other key must stay at its default.
const WRITTEN = new Set(["notifications.email", "display.reduced_motion"]);
const untouched = (state: State) =>
  state.values.filter(({ key }) => !WRITTEN.has(key)).every(({ source }) => source === "default");
const shown = (state: State) =>
  state.values.map(({ key, value, source }) => `${key}=${String(value)} ${source}`);
// POST-SRV-ZADANI-PRIKAZI-KLJUCEVI: the view keys stay at their defaults here.
const VIEW = [
  "view.start_page=pocetna default",
  "view.page_size=25 default",
  "view.works_sort=rok default",
  "view.calendar=tjedan default",
  "view.show_completed=true default",
  "shortcuts.enabled=true default",
  "shortcuts.single_key=true default",
  "shortcuts.preset=standardni default",
];
// POST-SRV-OBAVIJESTI-KANALI: channels per group and the reminder days, at their defaults.
const GROUPS = ["rokovi", "komentari", "predaje", "poruke", "mentorstvo", "ustanova", "sustav"];
const CHANNELS = [
  ...GROUPS.map((group) => `notifications.email.${group}=true default`),
  ...GROUPS.map((group) => `notifications.push.${group}=false default`),
  "notifications.reminder_offsets=1_3 default",
  "notifications.quiet.enabled=false default",
  "notifications.quiet.start_minute=1320 default",
  "notifications.quiet.end_minute=420 default",
  "notifications.quiet.weekend=false default",
  "notifications.digest=off default",
  "notifications.digest_hour=8 default",
];
// The region keys (POST-SRV-REGIJA-KLJUCEVI) are never written here, so they stay default.
const REGION = [
  "locale.time_zone=Europe/Zagreb default",
  "locale.date_format=dd.mm.yyyy default",
  "locale.time_format=24h default",
  "locale.week_start=monday default",
];
// The privacy keys (POST-SRV-PRIVATNOST-KLJUCEVI) come after the region keys.
const PRIVACY = [
  "privacy.show_presence=true default",
  "privacy.photo_visibility=institution default",
  "editor.spellcheck=true default",
  "editor.line_width=uobicajeno default",
  "editor.focus_default=false default",
  "editor.word_count=true default",
  "editor.reading_rate=1 default",
  "sound.enabled=false default",
  "sound.volume=60 default",
  "sound.set=meko default",
  "sound.respect_quiet=true default",
  "sound.event.message=true default",
  "sound.event.notification=true default",
  "sound.event.mention=true default",
  "sound.event.submit_success=true default",
  "sound.event.error=true default",
  "sound.event.deadline_reminder=true default",
  "sound.event.operator_alarm=true default",
  // POST-SRV-PORUKE-POSTAVKE: the personal keys of messages.
  "messages.allow_from=courses_and_mentors default",
  "messages.read_receipts=false default",
  "messages.notify=svaka default",
  "messages.enter_sends=true default",
  // POST-SRV-NASTAVNIK-ZADANO: the teacher's defaults.
  "teacher.default_deadline_days=7 default",
  "teacher.default_deadline_hour=23 default",
  "teacher.default_late=ne_prima default",
  "teacher.review_start=prvi_neprocitani default",
  "teacher.submission_notify=svaka default",
  // POST-SRV-OPERATER-OSOBNO: the network engineer's own keys come last.
  "operator.alert_levels=sve default",
  "operator.refresh_seconds=15 default",
  "operator.default_view=stanje default",
];
// The display and accessibility keys (POST-SRV-PRIKAZ-KLJUCEVI) are never written here either.
const DISPLAY = [
  "display.theme=system default",
  "display.text_size=100 default",
  "display.contrast=standard default",
  "display.spacing=standard default",
  "display.density=standard default",
  "a11y.underline_links=false default",
  "a11y.focus_strong=false default",
  "a11y.announce=important default",
  "a11y.font=standard default",
];
const DEFAULTS = [
  "notifications.email=true default",
  ...CHANNELS,
  "display.reduced_motion=false default",
  ...DISPLAY,
  ...VIEW,
  ...REGION,
  ...PRIVACY,
];
const OWN: Record<Exclude<Person, "otherStudent">, [boolean, boolean]> = {
  student: [false, true],
  teacher: [false, false],
  admin: [true, true],
  engineer: [false, true],
};
const own = (email: boolean, motion: boolean) => [
  `notifications.email=${email} personal`,
  ...CHANNELS,
  `display.reduced_motion=${motion} personal`,
  ...DISPLAY,
  ...VIEW,
  ...REGION,
  ...PRIVACY,
];

it("lets a student, teacher, administrator and network engineer write only their own rows", async () => {
  for (const [person, [email, motion]] of Object.entries(OWN) as [Person, [boolean, boolean]][]) {
    const before = (await (await get(person)).json()) as State;
    expect(shown(before), person).toEqual(DEFAULTS);
    expect(untouched(before), person).toBe(true);
    const saved = await patch(person, [
      { key: "notifications.email", value: email },
      { key: "display.reduced_motion", value: motion },
    ]);
    expect(saved.status, person).toBe(200);
    const body = (await saved.json()) as State;
    // A value equal to the default is still the person's own row.
    expect(body.changed).toEqual(["notifications.email", "display.reduced_motion"]);
    expect(shown(body)).toEqual(own(email, motion));
    expect(untouched(body), person).toBe(true);
  }
  // Each still reads exactly their own, and the other institution's student nothing.
  for (const [person, [email, motion]] of Object.entries(OWN) as [Person, [boolean, boolean]][])
    expect(shown((await (await get(person)).json()) as State), person).toEqual(own(email, motion));
  expect(shown((await (await get("otherStudent")).json()) as State)).toEqual(DEFAULTS);
  const { rows } = await admin.query<{ user_id: string; count: string }>(
    `SELECT user_id, count(*) FROM settings.value
      WHERE level = 'personal' AND institution_id = ANY ($1) GROUP BY user_id`,
    [Object.values(inst)],
  );
  expect(new Map(rows.map((row) => [row.user_id, row.count]))).toEqual(
    new Map(Object.keys(OWN).map((person) => [user[person as Person], "2"])),
  );
});

it("removes a row so the default holds again, and repeating it changes nothing", async () => {
  const removed = (await (
    await patch("student", [{ key: "display.reduced_motion", value: null }])
  ).json()) as State;
  expect(removed.changed).toEqual(["display.reduced_motion"]);
  expect(shown(removed)).toEqual([
    "notifications.email=false personal",
    ...CHANNELS,
    "display.reduced_motion=false default",
    ...DISPLAY,
    ...VIEW,
    ...REGION,
    ...PRIVACY,
  ]);
  const again = (await (
    await patch("student", [{ key: "display.reduced_motion", value: null }])
  ).json()) as State;
  expect(again.changed).toEqual([]);
});

it("refuses a whole set the database refuses one key of, and changes none of it", async () => {
  // An institution lock on notifications.email: the second write crosses it.
  await admin.query(
    `INSERT INTO settings.value (level, institution_id, key, value, bound)
     VALUES ('institution', $1, 'notifications.email', 'true', '{"locked": true}')`,
    [inst.a],
  );
  const crossed = await patch("engineer", [
    { key: "display.reduced_motion", value: false },
    { key: "notifications.email", value: true },
  ]);
  expect(crossed.status).toBe(409);
  expect(shown((await (await get("engineer")).json()) as State)).toEqual(own(false, true));
  // The other institution is outside that lock.
  expect((await patch("otherStudent", [{ key: "notifications.email", value: false }])).status).toBe(
    200,
  );
});

it("refuses a wrong set before the database, and without a live session", async () => {
  for (const values of [
    [
      { key: "display.reduced_motion", value: false },
      { key: "network.session_idle_minutes", value: 30 },
    ],
    [
      { key: "display.reduced_motion", value: false },
      { key: "display.reduced_motion", value: true },
    ],
    [{ key: "display.reduced_motion", value: 1 }],
    [{ key: "sounds.unknown", value: true }],
    [],
  ])
    expect((await patch("admin", values)).status, JSON.stringify(values)).toBe(422);
  // The mutation guard: a PATCH without an origin is refused before the body.
  const noOrigin = await fetch(url(), {
    method: "PATCH",
    headers: { cookie: cookie("admin"), "content-type": "application/json" },
    body: JSON.stringify({ values: [{ key: "display.reduced_motion", value: false }] }),
  });
  expect(noOrigin.status).toBe(403);
  expect(shown((await (await get("admin")).json()) as State)).toEqual(own(true, true));
  const unknown = `__Host-ductus_session=${randomBytes(32).toString("base64url")}`;
  expect((await fetch(url(), { headers: { cookie: unknown } })).status).toBe(401);
});

// POST-SRV-NASTAVNIK-ZADANO (Daniel 12. 12. 2026.): only a caller with the
// confirmed teacher role writes a teacher.* key. Anyone else, a pending
// teacher among them, is refused before the database, the whole set with it,
// and nothing changes. The contract of the route has no 403 for this
// (contracts:breaking), so the refusal is its 422.
it("lets only a confirmed teacher write the teacher's own defaults", async () => {
  // The engineer is a teacher not yet confirmed: the role row alone is not enough.
  await admin.query(
    `INSERT INTO institution.institution_role (institution_id, user_id, role)
     VALUES ($1, $2, 'teacher')`,
    [inst.a, user.engineer],
  );
  const rowsOf = async () =>
    (
      await admin.query<{ user_id: string; key: string }>(
        `SELECT user_id, key FROM settings.value
          WHERE level = 'personal' AND institution_id = ANY ($1) ORDER BY user_id, key`,
        [Object.values(inst)],
      )
    ).rows;
  const before = await rowsOf();
  for (const person of ["student", "admin", "engineer", "otherStudent"] as const) {
    for (const values of [
      [{ key: "teacher.default_deadline_days", value: 14 }],
      [{ key: "teacher.review_start", value: null }],
      [
        { key: "display.reduced_motion", value: true },
        { key: "teacher.submission_notify", value: "sazetak" },
      ],
    ]) {
      const refused = await patch(person, values);
      expect(refused.status, `${person} ${JSON.stringify(values)}`).toBe(422);
      expect(((await refused.json()) as { code: string }).code).toBe("invalid_input");
    }
  }
  expect(await rowsOf()).toEqual(before);
  const saved = await patch("teacher", [
    { key: "teacher.default_deadline_days", value: 14 },
    { key: "teacher.default_deadline_hour", value: 0 },
    { key: "teacher.default_late", value: "prima_s_oznakom" },
  ]);
  expect(saved.status).toBe(200);
  const body = (await saved.json()) as State;
  expect(body.changed).toEqual([
    "teacher.default_deadline_days",
    "teacher.default_deadline_hour",
    "teacher.default_late",
  ]);
  expect(shown(body).filter((line) => line.startsWith("teacher."))).toEqual([
    "teacher.default_deadline_days=14 personal",
    "teacher.default_deadline_hour=0 personal",
    "teacher.default_late=prima_s_oznakom personal",
    "teacher.review_start=prvi_neprocitani default",
    "teacher.submission_notify=svaka default",
  ]);
  // A teacher's value outside its limits is still the catalogue's refusal.
  expect(
    (await patch("teacher", [{ key: "teacher.default_deadline_days", value: 121 }])).status,
  ).toBe(422);
  // The teacher removes a row, and the default holds again.
  const removed = (await (
    await patch("teacher", [{ key: "teacher.default_late", value: null }])
  ).json()) as State;
  expect(removed.changed).toEqual(["teacher.default_late"]);
});
