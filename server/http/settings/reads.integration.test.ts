import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createSettingsReadRoutes } from "./index.ts";

const TOKEN = "A".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const CATALOGUE = "/api/v1/settings/catalogue";
const NOTIFICATION_GROUPS = [
  "rokovi",
  "komentari",
  "predaje",
  "poruke",
  "mentorstvo",
  "ustanova",
  "sustav",
];
const VALUES = "/api/v1/settings/values";
const COURSE = "00000000-0000-4000-8000-000000000001";
const DATE = "2026-11-20T10:00:00.000Z";
const query = vi.fn();
const currentActor = vi.fn();
const withActor: WithActor = (token, run) => {
  expect(token).toBe(TOKEN);
  return run({ query } as ActorTransaction);
};
let server: Running;

beforeAll(async () => {
  const databases = createDatabases();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: null }),
    databases,
    routes: createSettingsReadRoutes({
      withActor,
      actorReader: { ...databases.main.actorReader, currentActor },
    }),
  });
});
beforeEach(() => {
  query.mockReset();
  currentActor.mockReset();
});
afterAll(async () => server?.close());

const get = (path: string, cookie = COOKIE) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { cookie } });

it.each([CATALOGUE, `${VALUES}?level=personal`])("requires a session for %s", async (path) => {
  for (const cookie of ["", "__Host-ductus_session=demo-invalid"]) {
    expect((await get(path, cookie)).status).toBe(401);
  }
  expect(query).not.toHaveBeenCalled();
  expect(currentActor).not.toHaveBeenCalled();
});

it("returns the catalogue only with a live session", async () => {
  currentActor.mockResolvedValueOnce({ userId: null, institutionId: null });
  expect((await get(CATALOGUE)).status).toBe(401);
  currentActor.mockResolvedValueOnce({ userId: COURSE, institutionId: COURSE });
  const response = await get(CATALOGUE);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({
    keys: expect.arrayContaining([
      {
        key: "notifications.email",
        levels: ["personal"],
        kind: "boolean",
        default: true,
        group: "notifications",
      },
    ]),
  });
});

it("returns stored rows and the default that applies without them", async () => {
  query.mockResolvedValueOnce({
    rows: [{ key: "notifications.email", value: false, bound: null, updated_at: new Date(DATE) }],
  });
  const response = await get(`${VALUES}?level=personal`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    level: "personal",
    course: null,
    values: [{ key: "notifications.email", value: false, bound: null, updatedAt: DATE }],
    inherited: [
      { key: "notifications.email", value: true, source: "default", bound: null },
      ...NOTIFICATION_GROUPS.map((group) => ({
        key: `notifications.email.${group}`,
        value: true,
        source: "default",
        bound: null,
      })),
      ...NOTIFICATION_GROUPS.map((group) => ({
        key: `notifications.push.${group}`,
        value: false,
        source: "default",
        bound: null,
      })),
      { key: "notifications.reminder_offsets", value: "1_3", source: "default", bound: null },
      { key: "notifications.quiet.enabled", value: false, source: "default", bound: null },
      { key: "notifications.quiet.start_minute", value: 1320, source: "default", bound: null },
      { key: "notifications.quiet.end_minute", value: 420, source: "default", bound: null },
      { key: "notifications.quiet.weekend", value: false, source: "default", bound: null },
      { key: "notifications.digest", value: "off", source: "default", bound: null },
      { key: "notifications.digest_hour", value: 8, source: "default", bound: null },
      { key: "display.reduced_motion", value: false, source: "default", bound: null },
      { key: "display.theme", value: "system", source: "default", bound: null },
      { key: "display.text_size", value: "100", source: "default", bound: null },
      { key: "display.contrast", value: "standard", source: "default", bound: null },
      { key: "display.spacing", value: "standard", source: "default", bound: null },
      { key: "display.density", value: "standard", source: "default", bound: null },
      { key: "a11y.underline_links", value: false, source: "default", bound: null },
      { key: "a11y.focus_strong", value: false, source: "default", bound: null },
      { key: "a11y.announce", value: "important", source: "default", bound: null },
      { key: "a11y.font", value: "standard", source: "default", bound: null },
      { key: "view.start_page", value: "pocetna", source: "default", bound: null },
      { key: "view.page_size", value: 25, source: "default", bound: null },
      { key: "view.works_sort", value: "rok", source: "default", bound: null },
      { key: "view.calendar", value: "tjedan", source: "default", bound: null },
      { key: "view.show_completed", value: true, source: "default", bound: null },
      { key: "shortcuts.enabled", value: true, source: "default", bound: null },
      { key: "shortcuts.single_key", value: true, source: "default", bound: null },
      { key: "shortcuts.preset", value: "standardni", source: "default", bound: null },
      { key: "locale.time_zone", value: "Europe/Zagreb", source: "default", bound: null },
      { key: "locale.date_format", value: "dd.mm.yyyy", source: "default", bound: null },
      { key: "locale.time_format", value: "24h", source: "default", bound: null },
      { key: "locale.week_start", value: "monday", source: "default", bound: null },
      { key: "privacy.show_presence", value: true, source: "default", bound: null },
      { key: "privacy.photo_visibility", value: "institution", source: "default", bound: null },
      { key: "editor.spellcheck", value: true, source: "default", bound: null },
      { key: "editor.line_width", value: "uobicajeno", source: "default", bound: null },
      { key: "editor.focus_default", value: false, source: "default", bound: null },
      { key: "editor.word_count", value: true, source: "default", bound: null },
      { key: "editor.reading_rate", value: "1", source: "default", bound: null },
      { key: "sound.enabled", value: false, source: "default", bound: null },
      { key: "sound.volume", value: 60, source: "default", bound: null },
      { key: "sound.set", value: "meko", source: "default", bound: null },
      { key: "sound.respect_quiet", value: true, source: "default", bound: null },
      { key: "sound.event.message", value: true, source: "default", bound: null },
      { key: "sound.event.notification", value: true, source: "default", bound: null },
      { key: "sound.event.mention", value: true, source: "default", bound: null },
      { key: "sound.event.submit_success", value: true, source: "default", bound: null },
      { key: "sound.event.error", value: true, source: "default", bound: null },
      { key: "sound.event.deadline_reminder", value: true, source: "default", bound: null },
      { key: "sound.event.operator_alarm", value: true, source: "default", bound: null },
      {
        key: "messages.allow_from",
        value: "courses_and_mentors",
        source: "default",
        bound: null,
      },
      { key: "messages.read_receipts", value: false, source: "default", bound: null },
      { key: "messages.notify", value: "svaka", source: "default", bound: null },
      { key: "messages.enter_sends", value: true, source: "default", bound: null },
      { key: "teacher.default_deadline_days", value: 7, source: "default", bound: null },
      { key: "teacher.default_deadline_hour", value: 23, source: "default", bound: null },
      { key: "teacher.default_late", value: "ne_prima", source: "default", bound: null },
      { key: "teacher.review_start", value: "prvi_neprocitani", source: "default", bound: null },
      { key: "teacher.submission_notify", value: "svaka", source: "default", bound: null },
      { key: "operator.alert_levels", value: "sve", source: "default", bound: null },
      { key: "operator.refresh_seconds", value: 15, source: "default", bound: null },
      { key: "operator.default_view", value: "stanje", source: "default", bound: null },
    ],
  });
  expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("settings.read_values"), [
    "personal",
    null,
  ]);
});

it("returns only editor defaults when an institution has no saved editor settings", async () => {
  query.mockResolvedValueOnce({
    rows: [{ editorOnly: true, key: null, value: null, bound: null, updated_at: null }],
  });
  const response = await get(`${VALUES}?level=institution`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    level: "institution",
    course: null,
    values: [],
    inherited: [
      { key: "citation.style", value: "fpzg", source: "default", bound: null },
      { key: "lekta.profile", value: "fpzg-opci-akademski-rad", source: "default", bound: null },
    ],
  });
});

// ARH-S5: the administrator's institution level inherits the idle limit from network_security.
it.each([
  ["a stored value and bound", 60, { max: 90 }, 60, "network_security"],
  ["a bound without a value", null, { max: 90 }, 30, "default"],
  ["a stored value that no longer fits", 5, null, 30, "default"],
])("shows an administrator what the institution inherits: %s", async (_name, ...row) => {
  const [value, bound, inheritedValue, source] = row;
  query.mockResolvedValueOnce({
    rows: [
      {
        editorOnly: false,
        key: "network.session_idle_minutes",
        value: 45,
        bound: null,
        updated_at: new Date(DATE),
      },
    ],
  });
  query.mockResolvedValueOnce({
    rows: [{ key: "network.session_idle_minutes", value, bound, updated_at: new Date(DATE) }],
  });
  const response = await get(`${VALUES}?level=institution`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { values: unknown; inherited: { key: string }[] };
  expect(body.values).toEqual([
    { key: "network.session_idle_minutes", value: 45, bound: null, updatedAt: DATE },
  ]);
  expect(body.inherited.filter(({ key }) => key.startsWith("network."))).toEqual([
    { key: "network.session_idle_minutes", value: inheritedValue, source, bound },
  ]);
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining("settings.read_values"), [
    "network_security",
    null,
  ]);
});

it.each([
  "",
  "level=",
  "level=global",
  "level=personal&level=course",
  "level=personal&foreign=x",
  "level=course",
  "level=course&course=wrong",
  `level=personal&course=${COURSE}`,
  `level=course&course=${COURSE}&course=${COURSE}`,
])("refuses an invalid query before touching the database (%s)", async (queryString) => {
  expect((await get(`${VALUES}?${queryString}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["ZD401", 401],
  ["ZD403", 404],
  ["ZD422", 422],
  ["08006", 503],
])("maps database code %s to %i", async (code, status) => {
  query.mockRejectedValueOnce(Object.assign(new Error("synthetic database error"), { code }));
  const response = await get(`${VALUES}?level=course&course=${COURSE}`);
  expect(response.status).toBe(status);
  expect(await response.text()).not.toContain("synthetic database error");
});
