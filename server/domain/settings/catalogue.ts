// The settings catalogue (S-1J-f, DAN-806): the closed list of keys a
// settings.value row may hold, at which levels, of which kind, with which
// default (D-298, Ductus#1836 c.6906291102). Pure rules, no I/O. The database
// (settings.set_value, DAN-801) still decides who writes and enforces the
// bounds of higher levels; this catalogue decides what a key may hold.
import type { AppError, Result } from "../index.ts";

import { LEKTA_PROFILE_IDS } from "./lekta-profiles.ts";
import {
  DATE_FORMATS,
  DEFAULT_TIME_ZONE,
  TIME_FORMATS,
  TIME_ZONES,
  WEEK_STARTS,
} from "./region.ts";

/** Levels, lowest first, as in settings.value.level. */
export const SETTING_LEVELS = [
  "personal",
  "course",
  "institution",
  "system",
  "network_security",
] as const;
export type SettingLevel = (typeof SETTING_LEVELS)[number];

/** The levels that may set a bound for the levels below (as the database). */
export const BOUND_LEVELS: readonly SettingLevel[] = ["institution", "system", "network_security"];

/**
 * The section of a personal key (POST-SRV-OSOBNO-TEMELJ): the interface builds
 * its sections of personal settings from it, without a list of its own. Every
 * key the personal level may hold has one, and no other key has one.
 */
type Grouped = { readonly group?: string };

export type SettingDefinition = Grouped &
  (
    | {
        readonly key: string;
        readonly levels: readonly SettingLevel[];
        readonly kind: "boolean";
        readonly default: boolean;
      }
    | {
        readonly key: string;
        readonly levels: readonly SettingLevel[];
        readonly kind: "integer";
        readonly default: number;
        readonly min: number;
        readonly max: number;
      }
    | {
        readonly key: string;
        readonly levels: readonly SettingLevel[];
        readonly kind: "enum";
        readonly default: string;
        readonly values: readonly string[];
      }
  );

/**
 * Who acts on a stored value of a key (ARH-S5h). A key that nobody reads can
 * still be saved, without any effect, so every key says which it is:
 * - server: the file of the server or the migration that reads it;
 * - client: the interface reads it, the server only stores it;
 * - none: not in use yet.
 * Internal: the marker is not part of SETTINGS_CATALOGUE, so not of the contract.
 */
export type SettingReader =
  | { readonly by: "server"; readonly at: string }
  | { readonly by: "client" }
  | { readonly by: "none" };

const readBy = (at: string): SettingReader => Object.freeze({ by: "server", at });
const READ_BY_CLIENT: SettingReader = Object.freeze({ by: "client" });
const NOT_IN_USE: SettingReader = Object.freeze({ by: "none" });

type CatalogueEntry = SettingDefinition & { readonly reader: SettingReader };

const define = (definition: CatalogueEntry): CatalogueEntry =>
  Object.freeze({
    ...definition,
    levels: Object.freeze([...definition.levels]),
    ...(definition.kind === "enum" ? { values: Object.freeze([...definition.values]) } : {}),
  });

// The application's own limits: read before a session, so never per institution.
// The minimum is a quarter of the default, at least ten: minSettingOf of
// server/traffic, which this area may not import (rate-limit-catalogue.test.ts).
const rateLimit = (name: string, value: number): CatalogueEntry =>
  define({
    key: `network.rate_limit_${name}`,
    reader: readBy("server/http/rate-limit/live-limits.ts"),
    levels: ["network_security"],
    kind: "integer",
    default: value,
    min: Math.max(10, Math.ceil(value / 4)),
    max: 100_000,
  });

const threshold = (name: string, value: number, max: number): CatalogueEntry =>
  define({
    key: `thresholds.${name}`,
    reader: NOT_IN_USE,
    levels: ["institution"],
    kind: "integer",
    default: value,
    min: 1,
    max,
  });

/** The sound sets of POST-SRV-ZVUK-KLJUCEVI: soft and clear. */
export const SOUND_SETS = ["meko", "jasno"] as const;

/** The events that can have a sound, one key sound.event.<event> each. */
export const SOUND_EVENTS = [
  "message",
  "notification",
  "mention",
  "submit_success",
  "error",
  "deadline_reminder",
  "operator_alarm",
] as const;

/**
 * POST-SRV-PORUKE-POSTAVKE (Daniel 12. 12. 2026., settings and sounds): who may
 * start a conversation with a person (messages.allow_from): the whole
 * institution, people of my courses and my mentor or mentee, or staff only.
 * The database applies it when a conversation starts
 * (institution.conversation_opening_allowed, migration 20261227375000): the
 * person's own value, else the institution's, else courses_and_mentors, and
 * no value closes the mandatory paths: a mentor (or the mentor's live
 * substitute) and the own student, a teacher and a student of the same course,
 * and an official message of the administrator or the registry office.
 */
export const MESSAGE_ALLOW_FROM = ["institution", "courses_and_mentors", "staff"] as const;

/** How a person is told of a new message: each, in the digest, or not at all. */
export const MESSAGE_NOTIFY = ["svaka", "sazetak", "bez"] as const;

/**
 * POST-SRV-OBAVIJESTI-KANALI (Daniel 12. 12. 2026., settings and sounds): the
 * groups of notification kinds a person sets a channel for. Closed list; the
 * keys notifications.email.<group> and notifications.push.<group> are made
 * from it. The e-mail channel is stored only: nothing is sent until there is a
 * provider and a DPA (D-241), and push waits for SRV-PUSH.
 */
export const NOTIFICATION_GROUPS = [
  "rokovi",
  "komentari",
  "predaje",
  "poruke",
  "mentorstvo",
  "ustanova",
  "sustav",
] as const;
export type NotificationGroup = (typeof NOTIFICATION_GROUPS)[number];

/** The group of each kind of the notification lists (server/database/notifications). */
export const NOTIFICATION_KIND_GROUPS: ReadonlyMap<string, NotificationGroup> = new Map([
  ["deadline_reminder", "rokovi"],
  ["comment_posted", "komentari"],
  ["assignment_version", "predaje"],
  ["submission_recorded", "predaje"],
  ["submission_received", "predaje"],
  ["returned_for_revision", "predaje"],
  ["revision_sent", "predaje"],
  ["message_posted", "poruke"],
  ["slot_requested", "poruke"],
  ["slot_proposed", "poruke"],
  ["mentorship_opened", "mentorstvo"],
  ["mentorship_requested", "mentorstvo"],
  ["course_handover", "ustanova"],
  ["questionnaire_opened", "ustanova"],
]);

/**
 * Kinds that cannot be turned off in the app: account security, decisions
 * about a deadline and the notice of the institution. They belong to the
 * groups sustav, rokovi and ustanova, and are never part of the muted kinds.
 */
export const MANDATORY_NOTIFICATION_KINDS: ReadonlyMap<string, NotificationGroup> = new Map([
  ["account_security", "sustav"],
  ["deadline_decision", "rokovi"],
  ["institution_notice", "ustanova"],
]);

/** May the person turn this kind off in the app? Unknown kinds: no. */
export function isMutableNotificationKind(kind: unknown): boolean {
  return (
    typeof kind === "string" &&
    NOTIFICATION_KIND_GROUPS.has(kind) &&
    !MANDATORY_NOTIFICATION_KINDS.has(kind)
  );
}

/**
 * POST-SRV-USTANOVA-ZADANO (Daniel 12. 12. 2026., settings and sounds): the
 * levels of a personal key the institution's administrator may also set, so
 * that a lock of the institution holds for every person of it
 * (settings.set_value refuses a personal value under the lock with ZD409 and
 * removes the personal rows the lock breaks). Only the time zone, the theme,
 * sound on or off, who may start a conversation and the notification channels.
 */
const INSTITUTION_PRESET_LEVELS: readonly SettingLevel[] = ["personal", "institution"];

const channelKeys = (channel: "email" | "push"): CatalogueEntry[] =>
  NOTIFICATION_GROUPS.map((group) =>
    define({
      key: `notifications.${channel}.${group}`,
      reader: NOT_IN_USE,
      levels: INSTITUTION_PRESET_LEVELS,
      kind: "boolean",
      default: channel === "email",
      group: "notifications",
    }),
  );

/**
 * The catalogue. Adding a key changes the vector of settings.catalogue.get,
 * which must equal this list; the release sees it as a patch of the fake
 * server (@ductura/test-fakes, scripts/release/level.ts). The interface
 * language is not here: it keeps its own route (profile.interface-locale).
 */
const ENTRIES: readonly CatalogueEntry[] = Object.freeze([
  // D-298, personal: notifications.
  define({
    key: "notifications.email",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: true,
    group: "notifications",
  }),
  ...channelKeys("email"),
  ...channelKeys("push"),
  // The days before a deadline on which a reminder is made (STU-PODSJETNICI);
  // see reminderDays in ./reminders.ts for the meaning of each value.
  define({
    key: "notifications.reminder_offsets",
    reader: readBy("server/database/notifications/index.ts"),
    levels: ["personal"],
    kind: "enum",
    default: "1_3",
    values: ["off", "1", "3", "7", "1_3", "1_3_7"],
    group: "notifications",
  }),
  // POST-SRV-TIHI-SATI (Daniel 12. 12. 2026.): quiet hours, see ./quiet-hours.ts.
  // start_minute and end_minute are minutes of the day (0 to 1439) in the
  // person's time zone; an end before the start crosses midnight.
  define({
    key: "notifications.quiet.enabled",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: false,
    group: "notifications",
  }),
  define({
    key: "notifications.quiet.start_minute",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "integer",
    default: 1320,
    min: 0,
    max: 1439,
    group: "notifications",
  }),
  define({
    key: "notifications.quiet.end_minute",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "integer",
    default: 420,
    min: 0,
    max: 1439,
    group: "notifications",
  }),
  define({
    key: "notifications.quiet.weekend",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: false,
    group: "notifications",
  }),
  // POST-SRV-SAZETAK (Daniel 12. 12. 2026.): the digest of the person's
  // notifications, see ./digest.ts. Off by default; digest_hour is the hour of
  // the day (0 to 23) in the person's time zone at which a period starts.
  define({
    key: "notifications.digest",
    reader: readBy("server/database/notifications/index.ts"),
    levels: ["personal"],
    kind: "enum",
    default: "off",
    values: ["off", "daily", "weekly"],
    group: "notifications",
  }),
  define({
    key: "notifications.digest_hour",
    reader: readBy("server/database/notifications/index.ts"),
    levels: ["personal"],
    kind: "integer",
    default: 8,
    min: 0,
    max: 23,
    group: "notifications",
  }),
  // D-298, personal: display.
  define({
    key: "display.reduced_motion",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: false,
    group: "display",
  }),
  // POST-SRV-PRIKAZ-KLJUCEVI (Daniel 12. 12. 2026., settings and sounds): the
  // personal display and accessibility keys. Numbers are strings of an enum
  // (the closed list is the whole contract). Personal level only for now: a
  // value of the institution as the start value (levels personal and
  // institution) needs a scoped read of that level for every user, which is a
  // new SECURITY DEFINER function (rights, Daniel) and which
  // personalSettingsOf refuses until it exists; see the PR, "Otvoreno".
  define({
    key: "display.theme",
    reader: NOT_IN_USE,
    levels: INSTITUTION_PRESET_LEVELS,
    kind: "enum",
    default: "system",
    values: ["system", "light", "dark"],
    group: "display",
  }),
  define({
    key: "display.text_size",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "100",
    values: ["100", "115", "130", "150"],
    group: "display",
  }),
  define({
    key: "display.contrast",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "standard",
    values: ["standard", "more"],
    group: "display",
  }),
  define({
    key: "display.spacing",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "standard",
    values: ["standard", "wide"],
    group: "display",
  }),
  define({
    key: "display.density",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "standard",
    values: ["compact", "standard", "comfortable"],
    group: "display",
  }),
  define({
    key: "a11y.underline_links",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: false,
    group: "accessibility",
  }),
  define({
    key: "a11y.focus_strong",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: false,
    group: "accessibility",
  }),
  define({
    key: "a11y.announce",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "important",
    values: ["all", "important", "off"],
    group: "accessibility",
  }),
  define({
    key: "a11y.font",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "standard",
    values: ["standard", "readable"],
    group: "accessibility",
  }),
  // POST-SRV-ZADANI-PRIKAZI-KLJUCEVI (Daniel 12. 12. 2026., settings and
  // sounds): the personal defaults of the views. The server does not check
  // that a start page makes sense for the caller's role (the interface does)
  // and an unknown value never gets here: the catalogue is a closed list, and
  // the interface falls back to the default for a value it does not know.
  define({
    key: "view.start_page",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "enum",
    default: "pocetna",
    values: ["pocetna", "radovi", "obavijesti", "kalendar", "poruke"],
    group: "view",
  }),
  define({
    key: "view.page_size",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "integer",
    default: 25,
    min: 10,
    max: 100,
    group: "view",
  }),
  define({
    key: "view.works_sort",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "enum",
    default: "rok",
    values: ["rok", "izmjena", "naziv"],
    group: "view",
  }),
  define({
    key: "view.calendar",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "enum",
    default: "tjedan",
    values: ["tjedan", "mjesec", "popis"],
    group: "view",
  }),
  define({
    key: "view.show_completed",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "boolean",
    default: true,
    group: "view",
  }),
  // POST-SRV-PRECACI-KLJUCEVI (Daniel 12. 12. 2026., settings and sounds):
  // the personal keys of the keyboard shortcuts. single_key can be turned off
  // on its own (WCAG 2.1.4: a shortcut of one character must be switchable
  // off); preset is the layout: "standardni", or "zamjenski" for keyboards on
  // which the standard keys collide with Croatian characters. Free remapping
  // of each key is not here: the catalogue has no kind for a map.
  define({
    key: "shortcuts.enabled",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "boolean",
    default: true,
    group: "shortcuts",
  }),
  define({
    key: "shortcuts.single_key",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "boolean",
    default: true,
    group: "shortcuts",
  }),
  define({
    key: "shortcuts.preset",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "enum",
    default: "standardni",
    values: ["standardni", "zamjenski"],
    group: "shortcuts",
  }),
  // POST-SRV-REGIJA-KLJUCEVI (Daniel 12. 12. 2026.): the region of a person.
  // The time zone is read by reminders and quiet hours (timeZoneOf).
  define({
    key: "locale.time_zone",
    reader: readBy("server/database/notifications/index.ts"),
    levels: INSTITUTION_PRESET_LEVELS,
    kind: "enum",
    default: DEFAULT_TIME_ZONE,
    values: TIME_ZONES,
    group: "region",
  }),
  define({
    key: "locale.date_format",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "enum",
    default: "dd.mm.yyyy",
    values: DATE_FORMATS,
    group: "region",
  }),
  define({
    key: "locale.time_format",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "enum",
    default: "24h",
    values: TIME_FORMATS,
    group: "region",
  }),
  define({
    key: "locale.week_start",
    reader: readBy("server/database/notifications/index.ts"),
    levels: ["personal"],
    kind: "enum",
    default: "monday",
    values: WEEK_STARTS,
    group: "region",
  }),
  // POST-SRV-PRIVATNOST-KLJUCEVI (Daniel 12. 12. 2026., settings and sounds):
  // the personal keys of privacy. This only puts the keys in the catalogue;
  // applying them when state and picture are read is POST-SRV-PRIVATNOST-PRIMJENA.
  // show_presence: others see my state (online, busy or away). photo_visibility:
  // the picture is seen by the whole institution ("institution") or only by
  // people who share a course or a work with me ("shared"). The defaults keep
  // what is seen today.
  define({
    key: "privacy.show_presence",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: true,
    group: "privacy",
  }),
  define({
    key: "privacy.photo_visibility",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "institution",
    values: ["institution", "shared"],
    group: "privacy",
  }),
  // POST-SRV-EDITOR-KLJUCEVI (Daniel 12. 12. 2026., settings and sounds): the
  // personal keys of the editor. The reading settings of the editor lived only
  // in the browser (reading-settings, rate-store.ts); these keys let them move
  // between devices. The read-aloud speed is an enum of the four steps the
  // dialog offers, as text ("0.75", "1", "1.25", "1.5"), because the catalogue
  // has no fractional kind. The interface falls back to the default for a
  // value it does not know.
  define({
    key: "editor.spellcheck",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: true,
    group: "editor",
  }),
  define({
    key: "editor.line_width",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "enum",
    default: "uobicajeno",
    values: ["usko", "uobicajeno", "siroko"],
    group: "editor",
  }),
  define({
    key: "editor.focus_default",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: false,
    group: "editor",
  }),
  define({
    key: "editor.word_count",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: true,
    group: "editor",
  }),
  define({
    key: "editor.reading_rate",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "enum",
    default: "1",
    values: ["0.75", "1", "1.25", "1.5"],
    group: "editor",
  }),
  // POST-SRV-ZVUK-KLJUCEVI (Daniel 12. 12. 2026., settings and sounds): the
  // personal keys of sound. This only puts the keys in the catalogue; playing
  // a sound is the interface's. enabled is off until Daniel decides otherwise.
  // volume is 0 to 100. set is the sound set ("meko" soft, "jasno" clear).
  // respect_quiet keeps the sound off in the quiet hours of the person
  // (./quiet-hours.ts). The sound.event.* keys switch a single event on or off
  // and apply only while enabled is on.
  // Open: the institution level, so that an institution can lock sound off, is
  // not here. A key with a second level makes settings.personal.get and
  // settings.values.get refuse until they read the higher levels first (see
  // personalSettingsOf), and that read is a new right that Daniel decides.
  define({
    key: "sound.enabled",
    reader: NOT_IN_USE,
    levels: INSTITUTION_PRESET_LEVELS,
    kind: "boolean",
    default: false,
    group: "sound",
  }),
  define({
    key: "sound.volume",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "integer",
    default: 60,
    min: 0,
    max: 100,
    group: "sound",
  }),
  define({
    key: "sound.set",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "meko",
    values: SOUND_SETS,
    group: "sound",
  }),
  define({
    key: "sound.respect_quiet",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: true,
    group: "sound",
  }),
  ...SOUND_EVENTS.map((event) =>
    define({
      key: `sound.event.${event}`,
      reader: NOT_IN_USE,
      levels: ["personal"],
      kind: "boolean",
      default: true,
      group: "sound",
    }),
  ),
  // POST-SRV-PORUKE-POSTAVKE (Daniel 12. 12. 2026., settings and sounds): the
  // personal keys of messages, inside what PORUKE-SRV allows. allow_from is
  // applied by the database when a conversation starts (see MESSAGE_ALLOW_FROM);
  // its default is courses_and_mentors by the owner's decision O7 (ARH-SRV-10),
  // and the SQL function repeats it. notify is stored only until the
  // message notification reads it: "bez" needs POST-SRV-PORUKE-UTISAJ (it
  // changes the writer of the message's notification) and "sazetak" the digest
  // of POST-SRV-SAZETAK. read_receipts is stored only: nothing shows another
  // member's read mark yet, and off keeps that. enter_sends is the interface's.
  define({
    key: "messages.allow_from",
    reader: readBy("db/main/migrations/20261227375000_conversation_allow_from_default.sql"),
    levels: INSTITUTION_PRESET_LEVELS,
    kind: "enum",
    default: "courses_and_mentors",
    values: MESSAGE_ALLOW_FROM,
    group: "messages",
  }),
  define({
    key: "messages.read_receipts",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: false,
    group: "messages",
  }),
  define({
    key: "messages.notify",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "svaka",
    values: MESSAGE_NOTIFY,
    group: "messages",
  }),
  define({
    key: "messages.enter_sends",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "boolean",
    default: true,
    group: "messages",
  }),
  // POST-SRV-NASTAVNIK-ZADANO (Daniel 12. 12. 2026., settings and sounds): a
  // teacher's own defaults, which a new assignment and the review start from.
  // They are keys of the teacher.* prefix, and only a caller with the confirmed
  // teacher role writes them (server/roles/settings-write.ts). The deadline
  // hour is in the caller's own time zone (locale.time_zone). A default only
  // fills a form: every assignment keeps its own deadline and late rule.
  define({
    key: "teacher.default_deadline_days",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "integer",
    default: 7,
    min: 1,
    max: 120,
    group: "teacher",
  }),
  define({
    key: "teacher.default_deadline_hour",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "integer",
    default: 23,
    min: 0,
    max: 23,
    group: "teacher",
  }),
  define({
    key: "teacher.default_late",
    reader: READ_BY_CLIENT,
    levels: ["personal"],
    kind: "enum",
    default: "ne_prima",
    values: ["ne_prima", "prima_s_oznakom"],
    group: "teacher",
  }),
  define({
    key: "teacher.review_start",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "prvi_neprocitani",
    values: ["prvi_neprocitani", "popis"],
    group: "teacher",
  }),
  define({
    key: "teacher.submission_notify",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "svaka",
    values: ["svaka", "sazetak"],
    group: "teacher",
  }),
  // POST-SRV-OPERATER-OSOBNO (Daniel 12. 12. 2026., settings and sounds): the
  // network engineer's own view of the operator screens. They are keys of the
  // operator.* prefix, and only a caller with the network engineer role writes
  // them (server/roles/settings-write.ts). alert_levels is which alarms the
  // interface shows ("kriticno" only critical, "upozorenja" warnings and
  // critical, "sve" all); refresh_seconds is how often a live screen reads
  // again. They change no alarm, no network rule and no IP rule. The defaults
  // keep what the operator sees today.
  define({
    key: "operator.alert_levels",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "sve",
    values: ["kriticno", "upozorenja", "sve"],
    group: "operator",
  }),
  define({
    key: "operator.refresh_seconds",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "integer",
    default: 15,
    min: 10,
    max: 300,
    group: "operator",
  }),
  define({
    key: "operator.default_view",
    reader: NOT_IN_USE,
    levels: ["personal"],
    kind: "enum",
    default: "stanje",
    values: ["stanje", "dogadaji", "sesije"],
    group: "operator",
  }),
  // D-298, network and security: session length. 30 is the idle limit the
  // server applies when no value is stored (DEFAULT_SESSION_IDLE_MINUTES,
  // server/identity/session/idle.ts; MAIN-FIX-ISTEK), so the settings show
  // what a session gets. The database keeps its own ceiling of two hours.
  // ARH-S5: the application admin writes network_security, the institution
  // admin the institution level, within the bound of network_security; the
  // session reads its institution's value first (settings.session_idle_minutes).
  define({
    key: "network.session_idle_minutes",
    reader: readBy("db/main/migrations/20261226330000_network_security_application_admin.sql"),
    levels: ["institution", "network_security"],
    kind: "integer",
    default: 30,
    min: 15,
    max: 120,
  }),
  // S-1C.3 (DAN-814, Ductus#1836 c.6908215789): requests per minute of the
  // rate limit (server/traffic/rate-limit.ts), per client IP and per account.
  rateLimit("login_per_ip", 30),
  rateLimit("enroll_per_ip", 300),
  rateLimit("enroll_per_account", 10),
  rateLimit("save_per_ip", 1200),
  rateLimit("save_per_account", 120),
  rateLimit("default_per_ip", 3000),
  rateLimit("default_per_account", 300),
  // S-1G-a (DAN-1012-1, Ductus#2028): backup, the system level of the app
  // admin (D-298). Off by default; the owner turns it on in production (V-6).
  // A copy is daily at the latest (ARCHITECTURE §9) and at most 30 are kept,
  // so a setting can shorten how long a copy holds erased data (D-299) but
  // not lengthen it. Destination and encryption are fixed by BACKEND §4.7,
  // not settings: a setting must not send or keep a copy elsewhere.
  define({
    key: "backup.enabled",
    reader: NOT_IN_USE,
    levels: ["system"],
    kind: "boolean",
    default: false,
  }),
  define({
    key: "backup.interval_hours",
    reader: NOT_IN_USE,
    levels: ["system"],
    kind: "integer",
    default: 24,
    min: 1,
    max: 24,
  }),
  define({
    key: "backup.copies",
    reader: NOT_IN_USE,
    levels: ["system"],
    kind: "integer",
    default: 30,
    min: 1,
    max: 30,
  }),
  // DAN-1060-1 (Ductus#2028): the thresholds P-01 to P-04 of Ductus DECISIONS
  // ("Zadane vrijednosti pragova"), settings of the institution that only its
  // administrator writes (D-117, D-265 Q18). P-05 is P-02 and has no key. The
  // defaults are those of the table (30 and 200 are breakAboveMinutes and
  // listedAboveCharacters of the process summary, "above" meaning strictly
  // more); the hard limits are not an owner's decision and may be widened.
  threshold("session_gap_minutes", 30, 240),
  threshold("paste_event_chars", 200, 100_000),
  threshold("teacher_refresh_minutes", 5, 60),
  threshold("short_assignment_hours", 24, 168),
  // C-12; the editor prototype uses these style IDs and defaults to FPZG.
  define({
    key: "citation.style",
    reader: readBy("db/main/migrations/20261227380700_citation_style_at_submission.sql"),
    levels: ["institution"],
    kind: "enum",
    default: "fpzg",
    values: ["fpzg", "apa", "chicago", "ieee", "vancouver", "harvard", "iso690", "fusnote"],
  }),
  define({
    key: "lekta.profile",
    reader: readBy("db/main/migrations/20261227830000_work_rules_readers.sql"),
    levels: ["institution"],
    kind: "enum",
    default: "fpzg-opci-akademski-rad",
    values: LEKTA_PROFILE_IDS,
  }),
]);

/** The published catalogue: every entry without its reader. */
export const SETTINGS_CATALOGUE: readonly SettingDefinition[] = Object.freeze(
  ENTRIES.map(({ reader: _reader, ...definition }): SettingDefinition => Object.freeze(definition)),
);

/** Who reads each key, in the order of the catalogue. */
export const SETTING_READERS: ReadonlyMap<string, SettingReader> = new Map(
  ENTRIES.map((entry) => [entry.key, entry.reader]),
);

const BY_KEY: ReadonlyMap<string, SettingDefinition> = new Map(
  SETTINGS_CATALOGUE.map((definition) => [definition.key, definition]),
);

/** The definition of a key, or undefined; never an inherited property. */
export function settingOf(key: unknown): SettingDefinition | undefined {
  return typeof key === "string" ? BY_KEY.get(key) : undefined;
}

export type SettingWrite = {
  readonly level: unknown;
  readonly key: unknown;
  readonly value: unknown;
  readonly bound: unknown;
};

const refuse = (code: string): Result<null> => ({
  ok: false,
  error: { code, messageKey: "errors.invalidInput" } satisfies AppError,
});

const isLevel = (level: unknown): level is SettingLevel =>
  typeof level === "string" && (SETTING_LEVELS as readonly string[]).includes(level);

const isPlainObject = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === "object" &&
  raw !== null &&
  !Array.isArray(raw) &&
  Object.getPrototypeOf(raw) === Object.prototype;

/** Does a value fit the kind and the hard limits of a definition? */
export function fitsDefinition(definition: SettingDefinition, value: unknown): boolean {
  switch (definition.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        !Object.is(value, -0) &&
        value >= definition.min &&
        value <= definition.max
      );
    case "enum":
      return typeof value === "string" && definition.values.includes(value);
  }
}

/** A bound as the database takes it, and only inside the catalogue's hard limits. */
function fitsBound(definition: SettingDefinition, bound: unknown): boolean {
  if (!isPlainObject(bound)) return false;
  const keys = Object.keys(bound);
  if (keys.length === 1 && keys[0] === "locked") return bound.locked === true;
  if (definition.kind !== "integer" || keys.length === 0) return false;
  if (keys.some((key) => key !== "min" && key !== "max")) return false;
  const ends = keys.map((key) => bound[key]);
  if (!ends.every((end) => fitsDefinition(definition, end))) return false;
  const { min, max } = bound as { min?: number; max?: number };
  return min === undefined || max === undefined || min <= max;
}

/**
 * May this write reach the database at all? `value` and `bound` are the
 * parsed JSON of the request, null for none; both null removes the row.
 * Refusals: SETTING_UNKNOWN_KEY, SETTING_LEVEL_NOT_ALLOWED,
 * SETTING_INVALID_VALUE, SETTING_INVALID_BOUND.
 */
export function checkSettingWrite(write: SettingWrite): Result<null> {
  const definition = settingOf(write.key);
  if (definition === undefined) return refuse("SETTING_UNKNOWN_KEY");
  return checkWriteOf(definition, write);
}

/** checkSettingWrite against a given definition; exported for its tests. */
export function checkWriteOf(definition: SettingDefinition, write: SettingWrite): Result<null> {
  if (!isLevel(write.level) || !definition.levels.includes(write.level))
    return refuse("SETTING_LEVEL_NOT_ALLOWED");
  if (write.value !== null && !fitsDefinition(definition, write.value))
    return refuse("SETTING_INVALID_VALUE");
  if (write.bound !== null) {
    if (!BOUND_LEVELS.includes(write.level) || !fitsBound(definition, write.bound))
      return refuse("SETTING_INVALID_BOUND");
    const { min, max } = write.bound as { min?: number; max?: number };
    if (
      typeof write.value === "number" &&
      ((min !== undefined && write.value < min) || (max !== undefined && write.value > max))
    )
      return refuse("SETTING_INVALID_BOUND");
  }
  if (write.level !== "personal" && definition.levels.includes("personal"))
    return checkPresetOf(definition, write);
  return { ok: true, value: null };
}

/**
 * POST-SRV-USTANOVA-ZADANO: what a higher level may hold of a personal key.
 * A person reads the own personal rows (settings.read_values, the person's
 * level) and of the institution's only the names of the locked keys
 * (settings.read_institution_locks, ARH-E5), never their values, so the
 * person's settings show the catalogue's default wherever there is no own
 * row (personalSettingsOf), and the database's other readers of a personal key
 * (the digest, institution.conversation_opening_allowed) read the same rows.
 * An institution's value is therefore only ever a lock on the catalogue's
 * default: every person then gets exactly the default, which is what every
 * reader already shows and applies, and a personal value gives 409. A value
 * other than the default, or a value without a lock, would hold for nobody
 * and is refused (SETTING_PRESET_NOT_DEFAULT); removing the institution's
 * row (value and bound null) is always allowed. Another default of the
 * institution needs a read of the institution's value scoped to the person,
 * which the person has for messages.allow_from alone (ARH-SRV-10,
 * settings.read_institution_allow_from), to see a value locked before the
 * default changed.
 */
function checkPresetOf(definition: SettingDefinition, write: SettingWrite): Result<null> {
  if (write.value === null && write.bound === null) return { ok: true, value: null };
  const locked =
    isPlainObject(write.bound) &&
    Object.keys(write.bound).length === 1 &&
    write.bound.locked === true;
  return locked && write.value === definition.default
    ? { ok: true, value: null }
    : refuse("SETTING_PRESET_NOT_DEFAULT");
}

/**
 * The bound of the database from the flat fields of settings.values.put:
 * locked alone is a lock, min and/or max a range, none of them no bound
 * (null). A lock with an end, or an end that is not an integer, is
 * SETTING_INVALID_BOUND; whether the range fits the key is checkSettingWrite.
 */
export function boundOfFields(fields: {
  readonly locked: unknown;
  readonly min: unknown;
  readonly max: unknown;
}): Result<{ locked: true } | { min?: number; max?: number } | null> {
  const { locked, min, max } = fields;
  const end = (raw: unknown) => raw === null || Number.isSafeInteger(raw);
  if (typeof locked !== "boolean" || !end(min) || !end(max))
    return {
      ok: false,
      error: { code: "SETTING_INVALID_BOUND", messageKey: "errors.invalidInput" },
    };
  if (locked)
    return min === null && max === null
      ? { ok: true, value: { locked: true } }
      : { ok: false, error: { code: "SETTING_INVALID_BOUND", messageKey: "errors.invalidInput" } };
  if (min === null && max === null) return { ok: true, value: null };
  return {
    ok: true,
    value: {
      ...(min === null ? {} : { min: min as number }),
      ...(max === null ? {} : { max: max as number }),
    },
  };
}

/** The prefix of the keys only a caller with the confirmed teacher role writes. */
export const TEACHER_SETTING_PREFIX = "teacher.";

/** Does writing this key need the confirmed teacher role? Any teacher.* string does. */
export function isTeacherSettingKey(key: unknown): boolean {
  return typeof key === "string" && key.startsWith(TEACHER_SETTING_PREFIX);
}

/** The prefix of the keys only a caller with the network engineer role writes. */
export const OPERATOR_SETTING_PREFIX = "operator.";

/** Does writing this key need the network engineer role? Any operator.* string does. */
export function isOperatorSettingKey(key: unknown): boolean {
  return typeof key === "string" && key.startsWith(OPERATOR_SETTING_PREFIX);
}

/** The default of a key, or undefined for a key outside the catalogue. */
export function defaultOf(key: unknown): boolean | number | string | undefined {
  return settingOf(key)?.default;
}

// POST-SRV-OSOBNO-TEMELJ (Daniel 12. 12. 2026.): the caller's personal
// settings, read and written together over settings.value at the personal
// level (settings.personal.get and settings.personal.patch).

/** The keys the personal level may hold, in catalogue order. */
export const PERSONAL_SETTINGS: readonly SettingDefinition[] = Object.freeze(
  SETTINGS_CATALOGUE.filter((definition) => definition.levels.includes("personal")),
);

/** One of the caller's own personal rows, as settings.read_values gives it. */
export type PersonalRow = {
  readonly key: string;
  readonly value: unknown;
  readonly updatedAt: string;
};

export type PersonalSetting = {
  readonly key: string;
  readonly value: boolean | number | string;
  readonly source: "personal" | "institution" | "default";
  /** The caller's institution locked the key: every personal write gives 409. */
  readonly bound: { readonly locked: true } | null;
  readonly updatedAt: string | null;
};

/**
 * Does a read of one level show the value that holds for every key of these
 * definitions without reading the levels above it? Yes for a key of one level,
 * and for a personal key shared with the institution's level alone, whose
 * institution value is only a lock on the default (checkPresetOf). Any other
 * shared key needs a scoped read of the higher level first.
 */
export function personalReadHolds(definitions: readonly SettingDefinition[]): boolean {
  return definitions.every(
    ({ levels }) =>
      levels.length === 1 ||
      (levels.length === 2 && levels.includes("personal") && levels.includes("institution")),
  );
}

/**
 * A key of exactly the institution's level and network_security (ARH-S5). A
 * read of the institution's level shows what holds only together with the
 * network_security row.
 */
export function isInstitutionNetworkKey({ levels }: SettingDefinition): boolean {
  return (
    levels.length === 2 && levels.includes("institution") && levels.includes("network_security")
  );
}

/**
 * Every personal key with the value that holds for the caller: the caller's
 * own row when it fits the key (source personal), else the default. A row of
 * a key outside the personal catalogue is not shown; a row whose value no
 * longer fits its key holds nothing and the default shows. A key the
 * institution may also set (POST-SRV-USTANOVA-ZADANO) holds there only as a
 * lock on the default, and the lock removes every personal row it breaks, so
 * the own row or the default is still the value the caller gets; a key
 * shared with any other level refuses (personalReadHolds), so nothing shows a
 * value the caller does not get. messages.allow_from alone may hold another
 * value there, locked before its default changed (ARH-SRV-10): the caller
 * passes the institution's value of it, or null, and without an own row it is
 * shown with source institution, in the order the database applies.
 *
 * locked holds the keys the caller's institution locked (ARH-E5). A locked key
 * the institution may set is shown with bound {locked: true}, and without an
 * own row with source institution, since the institution decided it; the value
 * stays as above, because a lock holds only the default. Any other name in
 * locked (a key of the institution alone) is not shown.
 */
export function personalSettingsOf(
  rows: readonly PersonalRow[],
  institutionAllowFrom: string | null = null,
  locked: ReadonlySet<string> = new Set(),
): readonly PersonalSetting[] {
  if (!personalReadHolds(PERSONAL_SETTINGS))
    throw new Error("a shared personal key requires a read of the higher levels");
  const own = new Map(rows.map((row) => [row.key, row]));
  return PERSONAL_SETTINGS.map((definition) => {
    const { key } = definition;
    const row = own.get(key);
    const bound =
      definition.levels.includes("institution") && locked.has(key)
        ? ({ locked: true } as const)
        : null;
    if (row !== undefined && fitsDefinition(definition, row.value))
      return {
        key,
        value: row.value as boolean | number | string,
        source: "personal" as const,
        bound,
        updatedAt: row.updatedAt,
      };
    if (
      key === "messages.allow_from" &&
      institutionAllowFrom !== null &&
      fitsDefinition(definition, institutionAllowFrom)
    )
      return {
        key,
        value: institutionAllowFrom,
        source: "institution" as const,
        bound,
        updatedAt: null,
      };
    return {
      key,
      value: definition.default,
      source: bound === null ? ("default" as const) : ("institution" as const),
      bound,
      updatedAt: null,
    };
  });
}

/** One item of settings.personal.patch: a value, or null to remove the caller's row. */
export type PersonalWrite = {
  readonly key: string;
  readonly value: boolean | number | string | null;
};

/**
 * May these writes reach the database together? Every key is a personal key
 * of the catalogue, at most once, with a value of its kind inside its limits
 * or null. The first refusal is the answer, and then nothing is written:
 * SETTING_DUPLICATE_KEY and those of checkSettingWrite.
 */
export function checkPersonalWrites(writes: readonly PersonalWrite[]): Result<null> {
  const seen = new Set<string>();
  for (const write of writes) {
    if (seen.has(write.key)) return refuse("SETTING_DUPLICATE_KEY");
    seen.add(write.key);
    const checked = checkSettingWrite({ level: "personal", ...write, bound: null });
    if (!checked.ok) return checked;
  }
  return { ok: true, value: null };
}
