// S-1J-f (DAN-806): the settings catalogue and its write check (PLAN, table of
// tests, "Pomoćne funkcije": katalog postavki).
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  boundOfFields,
  checkPersonalWrites,
  checkSettingWrite,
  checkWriteOf,
  defaultOf,
  fitsDefinition,
  isMutableNotificationKind,
  isOperatorSettingKey,
  isTeacherSettingKey,
  isReminderDue,
  MANDATORY_NOTIFICATION_KINDS,
  MESSAGE_ALLOW_FROM,
  MESSAGE_NOTIFY,
  NOTIFICATION_GROUPS,
  NOTIFICATION_KIND_GROUPS,
  SOUND_EVENTS,
  SOUND_SETS,
  PERSONAL_SETTINGS,
  isInstitutionNetworkKey,
  personalReadHolds,
  personalSettingsOf,
  reminderDays,
  SETTING_LEVELS,
  timeZoneOf,
  wallInstant,
  TIME_ZONES,
  settingOf,
  SETTINGS_CATALOGUE,
  type SettingWrite,
} from "./index.ts";

// The key check of settings.value (db/main/migrations/20261116130000_settings_levels.sql).
const DATABASE_KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

const codeOf = (write: SettingWrite): string | null => {
  const result = checkSettingWrite(write);
  return result.ok ? null : result.error.code;
};
const personal = (key: unknown, value: unknown): string | null =>
  codeOf({ level: "personal", key, value, bound: null });
const idle = (value: unknown, bound: unknown = null): string | null =>
  codeOf({ level: "network_security", key: "network.session_idle_minutes", value, bound });

describe("SETTINGS_CATALOGUE", () => {
  it("holds only keys the database takes, each once", () => {
    const keys = SETTINGS_CATALOGUE.map((definition) => definition.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      expect(key, key).toMatch(DATABASE_KEY);
      expect(key.length, key).toBeLessThanOrEqual(64);
    }
  });

  it("puts a network_security key under network., and every level is a level", () => {
    for (const definition of SETTINGS_CATALOGUE) {
      expect(definition.levels.length, definition.key).toBeGreaterThan(0);
      for (const level of definition.levels) expect(SETTING_LEVELS).toContain(level);
      if (definition.levels.includes("network_security"))
        expect(definition.key.startsWith("network."), definition.key).toBe(true);
    }
  });

  it("has a default that passes its own check at every level of the key", () => {
    for (const definition of SETTINGS_CATALOGUE) {
      expect(fitsDefinition(definition, definition.default), definition.key).toBe(true);
      for (const level of definition.levels) {
        // POST-SRV-USTANOVA-ZADANO: a higher level holds a personal key only as a lock.
        const bound =
          level !== "personal" && definition.levels.includes("personal") ? { locked: true } : null;
        expect(codeOf({ level, key: definition.key, value: definition.default, bound })).toBe(null);
      }
    }
  });

  it("does not hold the interface language, which keeps its own route", () => {
    // The region keys are locale.*, but none of them is the language.
    expect(SETTINGS_CATALOGUE.some((definition) => /language|interface/.test(definition.key))).toBe(
      false,
    );
    expect(
      SETTINGS_CATALOGUE.filter((definition) => definition.key.startsWith("locale.")).map(
        (definition) => definition.key,
      ),
    ).toEqual([
      "locale.time_zone",
      "locale.date_format",
      "locale.time_format",
      "locale.week_start",
    ]);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(SETTINGS_CATALOGUE)).toBe(true);
    for (const definition of SETTINGS_CATALOGUE) {
      expect(Object.isFrozen(definition)).toBe(true);
      expect(Object.isFrozen(definition.levels)).toBe(true);
      if (definition.kind === "enum") expect(Object.isFrozen(definition.values)).toBe(true);
    }
  });
});

describe("settingOf and defaultOf", () => {
  it("find a catalogue key and its default", () => {
    expect(settingOf("notifications.email")?.kind).toBe("boolean");
    expect(defaultOf("notifications.email")).toBe(true);
    expect(defaultOf("display.reduced_motion")).toBe(false);
    expect(defaultOf("network.session_idle_minutes")).toBe(30);
  });

  it.each([
    "",
    "../x",
    "NETWORK.SESSION_IDLE_MINUTES",
    "notifications.email ",
    "notifications",
    "__proto__",
    "constructor",
    "toString",
    "hasOwnProperty",
    "notifications.email\u0000",
    "notifications․email",
  ])("know no key %j", (key) => {
    expect(settingOf(key)).toBeUndefined();
    expect(defaultOf(key)).toBeUndefined();
    expect(personal(key, true)).toBe("SETTING_UNKNOWN_KEY");
  });

  it.each([undefined, null, 1, true, ["notifications.email"], { key: "notifications.email" }])(
    "take no key of another type (%j)",
    (key) => {
      expect(settingOf(key)).toBeUndefined();
      expect(personal(key, true)).toBe("SETTING_UNKNOWN_KEY");
    },
  );
});

describe("checkSettingWrite: level", () => {
  it("allows a level of the key and refuses every other", () => {
    expect(personal("notifications.email", false)).toBe(null);
    for (const level of ["course", "institution", "system", "network_security"])
      expect(codeOf({ level, key: "notifications.email", value: false, bound: null })).toBe(
        "SETTING_LEVEL_NOT_ALLOWED",
      );
    for (const level of ["personal", "course", "system"])
      expect(codeOf({ level, key: "network.session_idle_minutes", value: 60, bound: null })).toBe(
        "SETTING_LEVEL_NOT_ALLOWED",
      );
  });

  // ARH-S5: the institution sets its own idle limit; the rate limits belong to
  // the whole application.
  it("lets the institution hold the idle limit, in range, and no rate limit", () => {
    const atInstitution = (key: string, value: unknown): string | null =>
      codeOf({ level: "institution", key, value, bound: null });
    expect(atInstitution("network.session_idle_minutes", 45)).toBe(null);
    expect(atInstitution("network.session_idle_minutes", 14)).toBe("SETTING_INVALID_VALUE");
    expect(atInstitution("network.session_idle_minutes", 121)).toBe("SETTING_INVALID_VALUE");
    const limits = SETTINGS_CATALOGUE.filter(({ key }) => key.startsWith("network.rate_limit_"));
    expect(limits).toHaveLength(7);
    for (const { key, default: value } of limits)
      expect(atInstitution(key, value), key).toBe("SETTING_LEVEL_NOT_ALLOWED");
  });

  it.each([undefined, null, "", "Personal", "personal ", "global", "__proto__", 0])(
    "refuses a level that is not one (%j)",
    (level) => {
      expect(codeOf({ level, key: "notifications.email", value: true, bound: null })).toBe(
        "SETTING_LEVEL_NOT_ALLOWED",
      );
    },
  );
});

describe("checkSettingWrite: value", () => {
  it("takes the integer ends and null as removal", () => {
    expect(idle(15)).toBe(null);
    expect(idle(120)).toBe(null);
    expect(idle(60)).toBe(null);
    expect(idle(null)).toBe(null);
  });

  it.each([14, 121, 15.5, 0, -15, -0, Number.NaN, Infinity, -Infinity, 1e3, 2 ** 53])(
    "refuses the integer %d",
    (value) => {
      expect(idle(value)).toBe("SETTING_INVALID_VALUE");
    },
  );

  it.each(["30", "120", true, [60], { minutes: 60 }, undefined])(
    "refuses a non-number %j for an integer",
    (value) => {
      expect(idle(value)).toBe("SETTING_INVALID_VALUE");
    },
  );

  it.each([0, 1, "true", "false", [true], {}, undefined])("refuses %j for a boolean", (value) => {
    expect(personal("notifications.email", value)).toBe("SETTING_INVALID_VALUE");
  });

  it("takes both booleans", () => {
    expect(personal("display.reduced_motion", true)).toBe(null);
    expect(personal("display.reduced_motion", false)).toBe(null);
  });

  it("checks an enum against its values only", () => {
    const definition = {
      key: "x.y",
      levels: ["personal"],
      kind: "enum",
      default: "a",
      values: ["a", "b"],
    } as const;
    expect(fitsDefinition(definition, "b")).toBe(true);
    expect(fitsDefinition(definition, "c")).toBe(false);
    expect(fitsDefinition(definition, "A")).toBe(false);
    expect(fitsDefinition(definition, ["a"])).toBe(false);
  });
});

describe("checkSettingWrite: bound", () => {
  it("takes a bound inside the hard limits and a lock", () => {
    expect(idle(60, { min: 30, max: 90 })).toBe(null);
    expect(idle(null, { max: 60 })).toBe(null);
    expect(idle(null, { min: 15 })).toBe(null);
    expect(idle(30, { min: 30, max: 30 })).toBe(null);
    expect(idle(120, { locked: true })).toBe(null);
  });

  it.each([
    [{ min: 20, max: 10 }],
    [{ locked: false }],
    [{ locked: true, max: 60 }],
    [{ min: "30" }],
    [{ min: 14 }],
    [{ max: 121 }],
    [{ min: 30.5 }],
    [{}],
    [{ min: 30, step: 5 }],
    [[30, 60]],
    ['{"max":60}'],
    [60],
    [true],
    [Object.assign(Object.create({ min: 15 }) as object, { max: 60 })],
  ])("refuses the bound %j", (bound) => {
    expect(idle(null, bound)).toBe("SETTING_INVALID_BOUND");
  });

  it("refuses a missing bound, which is not null", () => {
    const key = "network.session_idle_minutes";
    expect(codeOf({ level: "network_security", key, value: 60, bound: undefined })).toBe(
      "SETTING_INVALID_BOUND",
    );
  });

  it("refuses an own value outside the own bound", () => {
    expect(idle(100, { max: 90 })).toBe("SETTING_INVALID_BOUND");
    expect(idle(20, { min: 30 })).toBe("SETTING_INVALID_BOUND");
  });

  it("refuses min or max for a boolean key and any bound below institution", () => {
    const write = { level: "personal", key: "notifications.email", value: true };
    expect(codeOf({ ...write, bound: { locked: true } })).toBe("SETTING_INVALID_BOUND");
    expect(codeOf({ ...write, bound: { min: 0 } })).toBe("SETTING_INVALID_BOUND");
  });
});

describe("boundOfFields", () => {
  const bound = (locked: unknown, min: unknown, max: unknown) => {
    const result = boundOfFields({ locked, min, max });
    return result.ok ? result.value : result.error.code;
  };

  it("builds a lock, a range and no bound", () => {
    expect(bound(true, null, null)).toEqual({ locked: true });
    expect(bound(false, null, null)).toBe(null);
    expect(bound(false, 30, 90)).toEqual({ min: 30, max: 90 });
    expect(bound(false, 30, null)).toEqual({ min: 30 });
    expect(bound(false, null, 90)).toEqual({ max: 90 });
  });

  it.each([
    [true, 30, null],
    [true, null, 90],
    ["true", null, null],
    [null, null, null],
    [undefined, null, null],
    [false, 30.5, null],
    [false, null, "90"],
    [false, Number.NaN, null],
    [false, null, Infinity],
    [false, undefined, null],
    [false, 2 ** 53, null],
  ])("refuses locked %j, min %j, max %j", (locked, min, max) => {
    expect(bound(locked, min, max)).toBe("SETTING_INVALID_BOUND");
  });

  it("gives a range that checkSettingWrite then checks against the key", () => {
    const result = boundOfFields({ locked: false, min: 20, max: 10 });
    expect(result.ok).toBe(true);
    const write = {
      level: "network_security",
      key: "network.session_idle_minutes",
      value: null,
      bound: result.ok ? result.value : undefined,
    };
    expect(checkSettingWrite(write).ok).toBe(false);
  });
});

describe("checkWriteOf: kinds the catalogue does not hold yet", () => {
  const flag = {
    key: "x.flag",
    levels: ["institution", "course"],
    kind: "boolean",
    default: false,
  } as const;
  const choice = {
    key: "x.choice",
    levels: ["institution"],
    kind: "enum",
    default: "a",
    values: ["a", "b"],
  } as const;
  const code = (definition: Parameters<typeof checkWriteOf>[0], write: SettingWrite) => {
    const result = checkWriteOf(definition, write);
    return result.ok ? null : result.error.code;
  };

  it("takes a lock on a boolean or enum key at a bound level", () => {
    const write = { level: "institution", key: "x.flag", value: true, bound: { locked: true } };
    expect(code(flag, write)).toBe(null);
    expect(code(flag, { ...write, value: null })).toBe(null);
    expect(code(choice, { ...write, key: "x.choice", value: "b" })).toBe(null);
  });

  it("refuses a range on a boolean or enum key, and any bound on course", () => {
    const write = { level: "institution", key: "x.flag", value: true, bound: { min: 0 } };
    expect(code(flag, write)).toBe("SETTING_INVALID_BOUND");
    expect(code(choice, { ...write, key: "x.choice", value: "a" })).toBe("SETTING_INVALID_BOUND");
    expect(code(flag, { ...write, level: "course", bound: { locked: true } })).toBe(
      "SETTING_INVALID_BOUND",
    );
  });
});

// DAN-1012-1 (Ductus#2028): backup settings, only at the system level (D-298).
// Every class of a wrong write is refused; a bound case keeps the value null,
// because the value is checked first.
describe("backup settings", () => {
  const backup = (key: unknown, value: unknown, bound: unknown = null, level: unknown = "system") =>
    codeOf({ level, key, value, bound });
  const KEYS = ["backup.enabled", "backup.interval_hours", "backup.copies"];
  const ODD = ["\t", "\r\n", "\u00a0", "\u007f", " "];

  it("are three keys, only at system, with backup off by default", () => {
    const inCatalogue = SETTINGS_CATALOGUE.filter((d) => d.key.startsWith("backup."));
    expect(inCatalogue.map((d) => d.key)).toEqual(KEYS);
    for (const definition of inCatalogue) expect(definition.levels).toEqual(["system"]);
    expect(defaultOf("backup.enabled")).toBe(false);
    expect(settingOf("backup.interval_hours")).toMatchObject({ default: 24, min: 1, max: 24 });
    expect(settingOf("backup.copies")).toMatchObject({ default: 30, min: 1, max: 30 });
    const fixed = /destination|target|bucket|storage|encrypt|cipher|cryptography/;
    expect(SETTINGS_CATALOGUE.filter((d) => fixed.test(d.key))).toEqual([]);
  });

  it.each([
    "network.backup.enabled",
    "backup",
    "backup.unknown",
    "backup.Enabled",
    "backup.enabled.",
    "backup.destination",
    "backup.encryption",
    "__proto__",
    "toString",
    "constructor",
    ...ODD.flatMap((odd) => [`backup.enabled${odd}`, `${odd}backup.enabled`]),
  ])("know no key %j", (key) => {
    expect(backup(key, false)).toBe("SETTING_UNKNOWN_KEY");
  });

  it.each([
    "personal",
    "course",
    "institution",
    "network_security",
    "system\u00a0",
    "System",
    "toString",
    null,
  ])("refuse the level %j", (level) => {
    for (const key of KEYS)
      expect(backup(key, settingOf(key)?.default, null, level)).toBe("SETTING_LEVEL_NOT_ALLOWED");
  });

  const notBoolean = [0, 1, "true", "false", "", [], {}, [true], new Boolean(true)];
  const notInteger = (max: number) => [
    0,
    max + 1,
    -0,
    1.5,
    -1,
    String(max),
    Number.NaN,
    Infinity,
    2 ** 53,
    true,
    [max],
    { value: max },
  ];
  it.each([
    ...notBoolean.map((value) => ["backup.enabled", value, typeof value] as const),
    ...notInteger(24).map((value) => ["backup.interval_hours", value, typeof value] as const),
    ...notInteger(30).map((value) => ["backup.copies", value, typeof value] as const),
  ])("refuse %s = %s (%s)", (key, value) => {
    expect(backup(key, value)).toBe("SETTING_INVALID_VALUE");
  });

  it.each([
    ["backup.enabled", { min: 1 }],
    ["backup.copies", { min: 0 }],
    ["backup.copies", { max: 31 }],
    ["backup.interval_hours", { max: 25 }],
    ["backup.copies", { min: 10, max: 5 }],
    ["backup.interval_hours", { min: 1, max: 24, step: 1 }],
    ["backup.interval_hours", { locked: false }],
    ["backup.interval_hours", { locked: true, max: 24 }],
    ["backup.interval_hours", {}],
    ["backup.interval_hours", []],
    ["backup.interval_hours", Object.assign(Object.create({ min: 1 }), { max: 24 })],
  ])("refuse the bound %s %j", (key, bound) => {
    expect(backup(key, null, bound)).toBe("SETTING_INVALID_BOUND");
  });

  it("refuse a value outside its own bound", () => {
    expect(backup("backup.copies", 20, { max: 14 })).toBe("SETTING_INVALID_BOUND");
  });

  it.each([
    ["backup.enabled", true],
    ["backup.enabled", false],
    ["backup.interval_hours", 1],
    ["backup.interval_hours", 24],
    ["backup.copies", 1],
    ["backup.copies", 30],
  ])("take %s = %s, null as removal and a lock", (key, value) => {
    expect(backup(key, value)).toBe(null);
    expect(backup(key, null)).toBe(null);
    expect(backup(key, value, { locked: true })).toBe(null);
  });

  it("take a range on a number key inside its hard limits", () => {
    expect(backup("backup.copies", 7, { min: 7, max: 30 })).toBe(null);
    expect(backup("backup.interval_hours", null, { min: 1, max: 24 })).toBe(null);
  });
});

// DAN-1060-1 (Ductus#2028): the thresholds P-01 to P-04 of Ductus DECISIONS
// ("Zadane vrijednosti pragova": thresholds are settings of the institution),
// only at the institution level; P-05 is P-02 and has no key of its own.
describe("institution thresholds", () => {
  const at = (
    key: unknown,
    value: unknown,
    level: unknown = "institution",
    bound: unknown = null,
  ) => codeOf({ level, key, value, bound });
  const LIMITS = {
    "thresholds.session_gap_minutes": { default: 30, min: 1, max: 240 },
    "thresholds.paste_event_chars": { default: 200, min: 1, max: 100_000 },
    "thresholds.teacher_refresh_minutes": { default: 5, min: 1, max: 60 },
    "thresholds.short_assignment_hours": { default: 24, min: 1, max: 168 },
  } as const;
  const KEYS = Object.keys(LIMITS) as (keyof typeof LIMITS)[];

  it("are four integer keys, only at institution, with the decided defaults", () => {
    const inCatalogue = SETTINGS_CATALOGUE.filter((d) => d.key.startsWith("thresholds."));
    expect(inCatalogue.map((d) => d.key)).toEqual(KEYS);
    for (const key of KEYS)
      expect(settingOf(key)).toEqual({
        key,
        levels: ["institution"],
        kind: "integer",
        ...LIMITS[key],
      });
    // The personal keys the institution may lock (POST-SRV-USTANOVA-ZADANO) are tested below.
    const atInstitution = SETTINGS_CATALOGUE.filter(
      (d) => d.levels.includes("institution") && !d.levels.includes("personal"),
    );
    // The idle limit is shared with network_security (ARH-S5) and tested above.
    expect(atInstitution.map((d) => d.key)).toEqual([
      "network.session_idle_minutes",
      ...KEYS,
      "citation.style",
      "lekta.profile",
    ]);
  });

  it.each([
    "thresholds",
    "thresholds.paste_event_chars_p05",
    "thresholds.Paste_event_chars",
    "network.thresholds.paste_event_chars",
    "thresholds.session_gap_minutes.",
    "__proto__",
    "toString",
    ...["\t", "\r\n", " ", "\u007f", " "].map((odd) => `thresholds.session_gap_minutes${odd}`),
  ])("know no key %j", (key) => {
    expect(at(key, 30)).toBe("SETTING_UNKNOWN_KEY");
  });

  it.each([
    "personal",
    "course",
    "system",
    "network_security",
    "Institution",
    "institution ",
    "toString",
    null,
  ])("refuse the level %j", (level) => {
    for (const key of KEYS)
      expect(at(key, LIMITS[key].default, level)).toBe("SETTING_LEVEL_NOT_ALLOWED");
  });

  it.each(
    KEYS.flatMap((key) =>
      [
        0,
        -1,
        LIMITS[key].max + 1,
        -0,
        1.5,
        String(LIMITS[key].default),
        Number.NaN,
        Infinity,
        true,
        [5],
        { value: 5 },
      ].map((value) => [key, value, typeof value] as const),
    ),
  )("refuse %s = %s (%s)", (key, value) => {
    expect(at(key, value)).toBe("SETTING_INVALID_VALUE");
  });

  it.each(KEYS)("take %s at both hard limits and null as removal", (key) => {
    expect(at(key, LIMITS[key].min)).toBe(null);
    expect(at(key, LIMITS[key].max)).toBe(null);
    expect(at(key, null, "institution", { locked: true })).toBe(null);
    expect(at(key, null)).toBe(null);
  });
});

const DISPLAY_KEYS = [
  "display.theme",
  "display.text_size",
  "display.contrast",
  "display.spacing",
  "display.density",
  "a11y.underline_links",
  "a11y.focus_strong",
  "a11y.announce",
  "a11y.font",
];
const VIEW_DEFAULTS = [
  ["view.start_page", "pocetna"],
  ["view.page_size", 25],
  ["view.works_sort", "rok"],
  ["view.calendar", "tjedan"],
  ["view.show_completed", true],
  ["shortcuts.enabled", true],
  ["shortcuts.single_key", true],
  ["shortcuts.preset", "standardni"],
].map(([key, value]) => ({ key, value, source: "default", bound: null, updatedAt: null }));

// POST-SRV-NASTAVNIK-ZADANO: the teacher's own defaults, in catalogue order.
const TEACHER_KEYS = [
  "teacher.default_deadline_days",
  "teacher.default_deadline_hour",
  "teacher.default_late",
  "teacher.review_start",
  "teacher.submission_notify",
];

// POST-SRV-OPERATER-OSOBNO: the network engineer's own keys, in catalogue order.
const OPERATOR_KEYS = [
  "operator.alert_levels",
  "operator.refresh_seconds",
  "operator.default_view",
];

const PRIVACY_DEFAULTS = [
  ["privacy.show_presence", true],
  ["privacy.photo_visibility", "institution"],
  ["editor.spellcheck", true],
  ["editor.line_width", "uobicajeno"],
  ["editor.focus_default", false],
  ["editor.word_count", true],
  ["editor.reading_rate", "1"],
  ["sound.enabled", false],
  ["sound.volume", 60],
  ["sound.set", "meko"],
  ["sound.respect_quiet", true],
  ...SOUND_EVENTS.map((event) => [`sound.event.${event}`, true] as const),
  ["messages.allow_from", "courses_and_mentors"],
  ["messages.read_receipts", false],
  ["messages.notify", "svaka"],
  ["messages.enter_sends", true],
].map(([key, value]) => ({ key, value, source: "default", bound: null, updatedAt: null }));

// POST-SRV-OSOBNO-TEMELJ: the section of a personal key and the personal state.
const CHANNEL_KEYS = [
  ...NOTIFICATION_GROUPS.map((group) => `notifications.email.${group}`),
  ...NOTIFICATION_GROUPS.map((group) => `notifications.push.${group}`),
  "notifications.reminder_offsets",
  "notifications.quiet.enabled",
  "notifications.quiet.start_minute",
  "notifications.quiet.end_minute",
  "notifications.quiet.weekend",
  "notifications.digest",
  "notifications.digest_hour",
];
const CHANNEL_DEFAULTS = CHANNEL_KEYS.map((key) => ({
  key,
  value: key === "notifications.reminder_offsets" ? "1_3" : key.startsWith("notifications.email."),
  source: "default" as const,
  bound: null,
  updatedAt: null,
}));

describe("personal settings", () => {
  it("gives every personal key a section and no other key one", () => {
    for (const definition of SETTINGS_CATALOGUE) {
      const personalKey = definition.levels.includes("personal");
      expect(definition.group !== undefined, definition.key).toBe(personalKey);
      if (definition.group !== undefined) expect(definition.group).toMatch(/^[a-z][a-z0-9_]*$/);
    }
    expect(PERSONAL_SETTINGS.map((definition) => definition.key)).toEqual([
      "notifications.email",
      ...CHANNEL_KEYS,
      "display.reduced_motion",
      ...DISPLAY_KEYS,
      "view.start_page",
      "view.page_size",
      "view.works_sort",
      "view.calendar",
      "view.show_completed",
      "shortcuts.enabled",
      "shortcuts.single_key",
      "shortcuts.preset",
      "locale.time_zone",
      "locale.date_format",
      "locale.time_format",
      "locale.week_start",
      "privacy.show_presence",
      "privacy.photo_visibility",
      "editor.spellcheck",
      "editor.line_width",
      "editor.focus_default",
      "editor.word_count",
      "editor.reading_rate",
      "sound.enabled",
      "sound.volume",
      "sound.set",
      "sound.respect_quiet",
      ...SOUND_EVENTS.map((event) => `sound.event.${event}`),
      "messages.allow_from",
      "messages.read_receipts",
      "messages.notify",
      "messages.enter_sends",
      ...TEACHER_KEYS,
      ...OPERATOR_KEYS,
    ]);
  });

  // POST-SRV-PRIKAZ-KLJUCEVI: every display and accessibility key, its closed
  // values and its default; the personal level alone (see the catalogue).
  it.each([
    ["display.theme", "system", ["system", "light", "dark"]],
    ["display.text_size", "100", ["100", "115", "130", "150"]],
    ["display.contrast", "standard", ["standard", "more"]],
    ["display.spacing", "standard", ["standard", "wide"]],
    ["display.density", "standard", ["compact", "standard", "comfortable"]],
    ["a11y.announce", "important", ["all", "important", "off"]],
    ["a11y.font", "standard", ["standard", "readable"]],
  ])("holds %s as a closed enum with its default", (key, fallback, values) => {
    const definition = settingOf(key);
    const levels = key === "display.theme" ? ["personal", "institution"] : ["personal"];
    expect(definition).toMatchObject({ kind: "enum", default: fallback, levels });
    for (const value of values) expect(personal(key, value)).toBe(null);
    for (const value of ["", "huge", 100, false, "Dark", values[0] + " "])
      expect(personal(key, value), String(value)).toBe("SETTING_INVALID_VALUE");
    expect(personal(key, null)).toBe(null);
    expect(codeOf({ level: "institution", key, value: values[0], bound: null })).toBe(
      key === "display.theme" ? "SETTING_PRESET_NOT_DEFAULT" : "SETTING_LEVEL_NOT_ALLOWED",
    );
  });

  it.each(["a11y.underline_links", "a11y.focus_strong"])("holds %s as a boolean, off", (key) => {
    expect(settingOf(key)).toMatchObject({ kind: "boolean", default: false, levels: ["personal"] });
    expect(personal(key, true)).toBe(null);
    expect(personal(key, "true")).toBe("SETTING_INVALID_VALUE");
  });

  it("refuses a personal set that mixes a display key with a wrong value", () => {
    const result = checkPersonalWrites([
      { key: "display.theme", value: "dark" },
      { key: "display.text_size", value: 115 },
    ]);
    expect(result.ok ? null : result.error.code).toBe("SETTING_INVALID_VALUE");
  });

  it("shows the caller's own fitting row, else the default, in catalogue order", () => {
    const at = "2026-12-12T10:00:00.000Z";
    const shown = personalSettingsOf([
      { key: "display.reduced_motion", value: true, updatedAt: at },
      // A row of a display key is shown; one outside the catalogue, or whose value
      // no longer fits its key, is not.
      { key: "display.text_size", value: "130", updatedAt: at },
      { key: "display.theme", value: "blue", updatedAt: at },
      { key: "ui.size", value: 11, updatedAt: at },
      { key: "notifications.email", value: "yes", updatedAt: at },
    ]);
    expect(shown.map((setting) => setting.key)).toEqual(
      PERSONAL_SETTINGS.map((definition) => definition.key),
    );
    const by = (key: string) => shown.find((setting) => setting.key === key);
    expect(by("notifications.email")).toEqual({
      key: "notifications.email",
      value: true,
      source: "default",
      bound: null,
      updatedAt: null,
    });
    expect(by("display.reduced_motion")).toMatchObject({ value: true, source: "personal" });
    expect(by("display.text_size")).toMatchObject({
      value: "130",
      source: "personal",
      updatedAt: at,
    });
    expect(by("display.theme")).toMatchObject({ value: "system", source: "default" });
    expect(personalSettingsOf([]).every((setting) => setting.source === "default")).toBe(true);
  });

  it("shows the institution's messages.allow_from where the caller has no fitting row", () => {
    const at = "2026-12-12T10:00:00.000Z";
    const shown = (own: unknown, institution: string | null) => {
      const rows = own === null ? [] : [{ key: "messages.allow_from", value: own, updatedAt: at }];
      const values = personalSettingsOf(rows, institution);
      // No other key takes the value.
      expect(values.filter(({ source }) => source === "institution").length).toBeLessThan(2);
      const { value, source, updatedAt } =
        values.find(({ key }) => key === "messages.allow_from") ?? {};
      return [value, source, updatedAt];
    };
    expect(shown(null, "institution")).toEqual(["institution", "institution", null]);
    expect(shown("staff", "institution")).toEqual(["staff", "personal", at]);
    expect(shown("everyone", "institution")).toEqual(["institution", "institution", null]);
    expect(shown(null, "everyone")).toEqual(["courses_and_mentors", "default", null]);
    expect(shown(null, null)).toEqual(["courses_and_mentors", "default", null]);
  });

  it("shows the institution's lock on a personal key it may set, and on no other", () => {
    const at = "2026-12-12T10:00:00.000Z";
    const locked = new Set(["display.theme", "messages.allow_from", "citation.style"]);
    // The institution may not set display.density: a stray name locks nothing.
    const values = personalSettingsOf(
      [{ key: "messages.allow_from", value: "staff", updatedAt: at }],
      "institution",
      new Set([...locked, "display.density"]),
    );
    const by = (key: string) => values.find((setting) => setting.key === key);
    expect(by("display.theme")).toEqual({
      key: "display.theme",
      value: "system",
      source: "institution",
      bound: { locked: true },
      updatedAt: null,
    });
    expect(by("messages.allow_from")).toMatchObject({
      value: "staff",
      source: "personal",
      bound: { locked: true },
    });
    expect(by("display.density")).toMatchObject({ source: "default", bound: null });
    // A key of the institution alone never reaches a person.
    expect(by("citation.style")).toBeUndefined();
    expect(values.filter(({ bound }) => bound !== null)).toHaveLength(2);
    expect(
      personalSettingsOf([], "institution", locked).find(
        ({ key }) => key === "messages.allow_from",
      ),
    ).toMatchObject({ value: "institution", source: "institution", bound: { locked: true } });
    expect(personalSettingsOf([]).every(({ bound }) => bound === null)).toBe(true);
  });

  // POST-SRV-ZADANI-PRIKAZI-KLJUCEVI: the personal defaults of the views.
  it.each([
    ["view.start_page", ["pocetna", "radovi", "obavijesti", "kalendar", "poruke"]],
    ["view.works_sort", ["rok", "izmjena", "naziv"]],
    ["view.calendar", ["tjedan", "mjesec", "popis"]],
  ])("takes only the listed values of %s", (key, values) => {
    for (const value of values) expect(personal(key, value)).toBeNull();
    expect(personal(key, null)).toBeNull();
    for (const value of ["", "Tjedan", "pocetna ", "home", 1, true, [], {}, undefined])
      expect(personal(key, value), String(value)).toBe("SETTING_INVALID_VALUE");
    expect(settingOf(key)?.levels).toEqual(["personal"]);
    expect(settingOf(key)?.group).toBe("view");
  });

  it("holds view.page_size to the whole numbers 10 to 100", () => {
    for (const value of [10, 11, 50, 100]) expect(personal("view.page_size", value)).toBeNull();
    for (const value of [9, 101, 0, -10, 25.5, Number.NaN, Infinity, "25", true])
      expect(personal("view.page_size", value), String(value)).toBe("SETTING_INVALID_VALUE");
    expect(defaultOf("view.page_size")).toBe(25);
  });

  it("takes both booleans for view.show_completed and no other level", () => {
    expect(personal("view.show_completed", true)).toBeNull();
    expect(personal("view.show_completed", false)).toBeNull();
    expect(personal("view.show_completed", "true")).toBe("SETTING_INVALID_VALUE");
    expect(
      codeOf({ level: "institution", key: "view.show_completed", value: true, bound: null }),
    ).toBe("SETTING_LEVEL_NOT_ALLOWED");
    expect(defaultOf("view.show_completed")).toBe(true);
  });

  // POST-SRV-PRECACI-KLJUCEVI: the personal keys of the keyboard shortcuts.
  it("takes both booleans for the shortcuts switches, at the personal level alone", () => {
    for (const key of ["shortcuts.enabled", "shortcuts.single_key"]) {
      expect(personal(key, true)).toBeNull();
      expect(personal(key, false)).toBeNull();
      expect(personal(key, null)).toBeNull();
      for (const value of ["true", 1, 0, [], {}, undefined])
        expect(personal(key, value), `${key} ${String(value)}`).toBe("SETTING_INVALID_VALUE");
      expect(codeOf({ level: "institution", key, value: true, bound: null })).toBe(
        "SETTING_LEVEL_NOT_ALLOWED",
      );
      expect(defaultOf(key)).toBe(true);
      expect(settingOf(key)?.levels).toEqual(["personal"]);
      expect(settingOf(key)?.group).toBe("shortcuts");
    }
  });

  it("takes only the two layouts for shortcuts.preset", () => {
    for (const value of ["standardni", "zamjenski"])
      expect(personal("shortcuts.preset", value)).toBeNull();
    expect(personal("shortcuts.preset", null)).toBeNull();
    for (const value of ["", "Standardni", "zamjenski ", "custom", 1, true, [], {}, undefined])
      expect(personal("shortcuts.preset", value), String(value)).toBe("SETTING_INVALID_VALUE");
    expect(defaultOf("shortcuts.preset")).toBe("standardni");
    expect(settingOf("shortcuts.preset")?.group).toBe("shortcuts");
  });

  // POST-SRV-PRIVATNOST-KLJUCEVI: the personal keys of privacy.
  it("takes both booleans for privacy.show_presence and no other level", () => {
    expect(personal("privacy.show_presence", true)).toBeNull();
    expect(personal("privacy.show_presence", false)).toBeNull();
    expect(personal("privacy.show_presence", null)).toBeNull();
    for (const value of ["true", 1, 0, "", [], {}, undefined])
      expect(personal("privacy.show_presence", value), String(value)).toBe("SETTING_INVALID_VALUE");
    for (const level of ["course", "institution", "system", "network_security"])
      expect(codeOf({ level, key: "privacy.show_presence", value: true, bound: null }), level).toBe(
        "SETTING_LEVEL_NOT_ALLOWED",
      );
    expect(settingOf("privacy.show_presence")?.group).toBe("privacy");
    expect(defaultOf("privacy.show_presence")).toBe(true);
  });

  it("takes only institution or shared for privacy.photo_visibility, at no bound", () => {
    for (const value of ["institution", "shared"])
      expect(personal("privacy.photo_visibility", value)).toBeNull();
    expect(personal("privacy.photo_visibility", null)).toBeNull();
    for (const value of ["", "Institution", "shared ", "everyone", "nobody", 1, true, [], {}])
      expect(personal("privacy.photo_visibility", value), String(value)).toBe(
        "SETTING_INVALID_VALUE",
      );
    expect(
      codeOf({
        level: "personal",
        key: "privacy.photo_visibility",
        value: "shared",
        bound: { locked: true },
      }),
    ).toBe("SETTING_INVALID_BOUND");
    expect(
      codeOf({
        level: "institution",
        key: "privacy.photo_visibility",
        value: "shared",
        bound: null,
      }),
    ).toBe("SETTING_LEVEL_NOT_ALLOWED");
    expect(settingOf("privacy.photo_visibility")?.group).toBe("privacy");
    expect(defaultOf("privacy.photo_visibility")).toBe("institution");
  });

  // POST-SRV-EDITOR-KLJUCEVI: the personal keys of the editor.
  it.each([
    ["editor.line_width", ["usko", "uobicajeno", "siroko"]],
    ["editor.reading_rate", ["0.75", "1", "1.25", "1.5"]],
  ])("takes only the listed values of %s", (key, values) => {
    for (const value of values) expect(personal(key, value)).toBeNull();
    expect(personal(key, null)).toBeNull();
    for (const value of ["", "Usko", "široko", "2", "1.0", 1, 1.25, true, [], {}, undefined])
      expect(personal(key, value), String(value)).toBe("SETTING_INVALID_VALUE");
    expect(settingOf(key)?.levels).toEqual(["personal"]);
    expect(settingOf(key)?.group).toBe("editor");
  });

  it.each([
    ["editor.spellcheck", true],
    ["editor.focus_default", false],
    ["editor.word_count", true],
  ])("takes both booleans for %s and no other level or value", (key, fallback) => {
    expect(personal(key, true)).toBeNull();
    expect(personal(key, false)).toBeNull();
    expect(personal(key, "true")).toBe("SETTING_INVALID_VALUE");
    expect(personal(key, 1)).toBe("SETTING_INVALID_VALUE");
    expect(codeOf({ level: "institution", key, value: true, bound: null })).toBe(
      "SETTING_LEVEL_NOT_ALLOWED",
    );
    expect(defaultOf(key)).toBe(fallback);
    expect(settingOf(key)?.group).toBe("editor");
  });

  it("takes several personal keys and refuses the whole set for any wrong item", () => {
    const code = (writes: Parameters<typeof checkPersonalWrites>[0]) => {
      const result = checkPersonalWrites(writes);
      return result.ok ? null : result.error.code;
    };
    expect(
      code([
        { key: "notifications.email", value: false },
        { key: "display.reduced_motion", value: null },
      ]),
    ).toBeNull();
    expect(
      code([
        { key: "notifications.email", value: false },
        { key: "notifications.email", value: true },
      ]),
    ).toBe("SETTING_DUPLICATE_KEY");
    expect(
      code([
        { key: "notifications.email", value: false },
        { key: "network.session_idle_minutes", value: 30 },
      ]),
    ).toBe("SETTING_LEVEL_NOT_ALLOWED");
    expect(code([{ key: "sounds.volume", value: 1 }])).toBe("SETTING_UNKNOWN_KEY");
    expect(code([{ key: "display.reduced_motion", value: 1 }])).toBe("SETTING_INVALID_VALUE");
  });
});

// POST-SRV-NASTAVNIK-ZADANO (Daniel 12. 12. 2026.): the teacher's own defaults.
// Who may write them is server/roles (settings-write.test.ts); here, what they hold.
describe("teacher defaults", () => {
  it("holds the deadline days from 1 to 120 and the hour from 0 to 23", () => {
    expect(settingOf("teacher.default_deadline_days")).toEqual({
      key: "teacher.default_deadline_days",
      levels: ["personal"],
      kind: "integer",
      default: 7,
      min: 1,
      max: 120,
      group: "teacher",
    });
    expect(settingOf("teacher.default_deadline_hour")).toEqual({
      key: "teacher.default_deadline_hour",
      levels: ["personal"],
      kind: "integer",
      default: 23,
      min: 0,
      max: 23,
      group: "teacher",
    });
    for (const value of [1, 7, 120, null])
      expect(personal("teacher.default_deadline_days", value)).toBeNull();
    for (const value of [0, 121, -1, 7.5, -0, "7", true, Number.NaN, 1e300])
      expect(personal("teacher.default_deadline_days", value), String(value)).toBe(
        "SETTING_INVALID_VALUE",
      );
    for (const value of [0, 12, 23, null])
      expect(personal("teacher.default_deadline_hour", value)).toBeNull();
    for (const value of [-1, 24, 23.5, "23", false])
      expect(personal("teacher.default_deadline_hour", value), String(value)).toBe(
        "SETTING_INVALID_VALUE",
      );
  });

  it.each([
    ["teacher.default_late", "ne_prima", ["ne_prima", "prima_s_oznakom"]],
    ["teacher.review_start", "prvi_neprocitani", ["prvi_neprocitani", "popis"]],
    ["teacher.submission_notify", "svaka", ["svaka", "sazetak"]],
  ])("holds %s as a closed enum with its default", (key, fallback, values) => {
    expect(settingOf(key)).toEqual({
      key,
      levels: ["personal"],
      kind: "enum",
      default: fallback,
      values,
      group: "teacher",
    });
    for (const value of [...values, null]) expect(personal(key, value)).toBeNull();
    for (const value of ["", "Svaka", "prima", `${values[0]} `, 1, true, [], {}, undefined])
      expect(personal(key, value), String(value)).toBe("SETTING_INVALID_VALUE");
  });

  it("allows only the personal level, never a bound", () => {
    for (const key of TEACHER_KEYS) {
      const value = defaultOf(key);
      for (const level of ["course", "institution", "system", "network_security", "x"])
        expect(codeOf({ level, key, value, bound: null }), `${key} at ${level}`).toBe(
          "SETTING_LEVEL_NOT_ALLOWED",
        );
      expect(codeOf({ level: "personal", key, value, bound: { locked: true } })).toBe(
        "SETTING_INVALID_BOUND",
      );
    }
  });

  it("marks exactly the teacher.* keys as needing the teacher role", () => {
    const marked = SETTINGS_CATALOGUE.filter((definition) => isTeacherSettingKey(definition.key));
    expect(marked.map((definition) => definition.key)).toEqual(TEACHER_KEYS);
    for (const definition of SETTINGS_CATALOGUE)
      expect(definition.group === "teacher", definition.key).toBe(
        isTeacherSettingKey(definition.key),
      );
    // Any string of the prefix needs the role, also one outside the catalogue.
    expect(isTeacherSettingKey("teacher.unknown")).toBe(true);
    for (const key of ["teacher", "teachers.x", "x.teacher.y", "Teacher.default_late", 1, null])
      expect(isTeacherSettingKey(key), String(key)).toBe(false);
  });

  it("refuses a personal set with one wrong teacher value whole", () => {
    const result = checkPersonalWrites([
      { key: "teacher.default_deadline_days", value: 14 },
      { key: "teacher.default_deadline_hour", value: 24 },
    ]);
    expect(result.ok ? null : result.error.code).toBe("SETTING_INVALID_VALUE");
  });
});

// POST-SRV-OPERATER-OSOBNO (Daniel 12. 12. 2026.): the network engineer's own view.
describe("operator personal settings", () => {
  it.each([
    ["operator.alert_levels", "sve", ["kriticno", "upozorenja", "sve"]],
    ["operator.default_view", "stanje", ["stanje", "dogadaji", "sesije"]],
  ])("holds %s as a closed enum with its default", (key, fallback, values) => {
    expect(settingOf(key)).toEqual({
      key,
      levels: ["personal"],
      kind: "enum",
      default: fallback,
      values,
      group: "operator",
    });
    for (const value of [...values, null]) expect(personal(key, value)).toBeNull();
    for (const value of ["", "Sve", "događaji", `${values[0]} `, 1, true, [], {}, undefined])
      expect(personal(key, value), String(value)).toBe("SETTING_INVALID_VALUE");
  });

  it("refreshes every 10 to 300 whole seconds", () => {
    expect(settingOf("operator.refresh_seconds")).toEqual({
      key: "operator.refresh_seconds",
      levels: ["personal"],
      kind: "integer",
      default: 15,
      min: 10,
      max: 300,
      group: "operator",
    });
    for (const value of [10, 15, 300, null])
      expect(personal("operator.refresh_seconds", value)).toBeNull();
    for (const value of [9, 301, 0, -10, 10.5, "15", true, Number.NaN, Infinity])
      expect(personal("operator.refresh_seconds", value), String(value)).toBe(
        "SETTING_INVALID_VALUE",
      );
  });

  it("allows only the personal level, never a bound", () => {
    for (const key of OPERATOR_KEYS) {
      const value = defaultOf(key);
      for (const level of ["course", "institution", "system", "network_security", "x"])
        expect(codeOf({ level, key, value, bound: null }), `${key} at ${level}`).toBe(
          "SETTING_LEVEL_NOT_ALLOWED",
        );
      expect(codeOf({ level: "personal", key, value, bound: { locked: true } })).toBe(
        "SETTING_INVALID_BOUND",
      );
    }
  });

  it("marks exactly the operator.* keys as needing the network engineer role", () => {
    const marked = SETTINGS_CATALOGUE.filter((definition) => isOperatorSettingKey(definition.key));
    expect(marked.map((definition) => definition.key)).toEqual(OPERATOR_KEYS);
    for (const definition of SETTINGS_CATALOGUE)
      expect(definition.group === "operator", definition.key).toBe(
        isOperatorSettingKey(definition.key),
      );
    // Any string of the prefix needs the role, also one outside the catalogue.
    expect(isOperatorSettingKey("operator.unknown")).toBe(true);
    for (const key of ["operator", "operators.x", "x.operator.y", "sound.event.operator_alarm", 1])
      expect(isOperatorSettingKey(key), String(key)).toBe(false);
  });
});

// POST-SRV-OBAVIJESTI-KANALI: channels per group of kinds and reminder days.
describe("notification channels", () => {
  it("has an e-mail and a push key for every group, personal and boolean", () => {
    for (const channel of ["email", "push"])
      for (const group of NOTIFICATION_GROUPS) {
        const definition = settingOf(`notifications.${channel}.${group}`);
        expect(definition?.kind, `${channel}.${group}`).toBe("boolean");
        expect(definition?.levels).toEqual(["personal", "institution"]);
        expect(definition?.group).toBe("notifications");
        expect(definition?.default).toBe(channel === "email");
      }
  });

  it("refuses a channel of a group outside the list and a higher level", () => {
    expect(settingOf("notifications.email.nepoznato")).toBeUndefined();
    expect(
      checkSettingWrite({
        level: "institution",
        key: "notifications.push.rokovi",
        value: true,
        bound: null,
      }).ok,
    ).toBe(false);
  });

  it("takes only the closed list of reminder offsets", () => {
    const personal = (value: unknown) =>
      checkSettingWrite({
        level: "personal",
        key: "notifications.reminder_offsets",
        value,
        bound: null,
      });
    for (const value of ["off", "1", "3", "7", "1_3", "1_3_7"])
      expect(personal(value).ok).toBe(true);
    for (const value of ["2", "7_3", "", 1, "OFF"]) expect(personal(value).ok).toBe(false);
    expect(defaultOf("notifications.reminder_offsets")).toBe("1_3");
  });

  // POST-SRV-SAZETAK: the digest, off by default, and its hour of the day.
  it("takes only off, daily and weekly for the digest and an hour from 0 to 23", () => {
    const personal = (key: string, value: unknown) =>
      checkSettingWrite({ level: "personal", key, value, bound: null }).ok;
    for (const value of ["off", "daily", "weekly"])
      expect(personal("notifications.digest", value)).toBe(true);
    for (const value of ["hourly", "Daily", "", 1, true])
      expect(personal("notifications.digest", value)).toBe(false);
    for (const value of [0, 8, 23]) expect(personal("notifications.digest_hour", value)).toBe(true);
    for (const value of [-1, 24, 7.5, "8", -0])
      expect(personal("notifications.digest_hour", value)).toBe(false);
    expect(defaultOf("notifications.digest")).toBe("off");
    expect(defaultOf("notifications.digest_hour")).toBe(8);
    for (const key of ["notifications.digest", "notifications.digest_hour"]) {
      expect(settingOf(key)?.levels).toEqual(["personal"]);
      expect(settingOf(key)?.group).toBe("notifications");
    }
  });

  it("puts every kind in a group and keeps mandatory kinds out of muting", () => {
    for (const group of NOTIFICATION_KIND_GROUPS.values())
      expect(NOTIFICATION_GROUPS).toContain(group);
    expect(isMutableNotificationKind("comment_posted")).toBe(true);
    for (const kind of MANDATORY_NOTIFICATION_KINDS.keys())
      expect(isMutableNotificationKind(kind), kind).toBe(false);
    expect(isMutableNotificationKind("unknown")).toBe(false);
    expect(isMutableNotificationKind("toString")).toBe(false);
  });

  it("makes a reminder only on the chosen days", () => {
    expect(reminderDays("1_3_7")).toEqual([1, 3, 7]);
    expect(reminderDays("off")).toEqual([]);
    expect(reminderDays("constructor")).toEqual([]);
    expect(isReminderDue("3", 3)).toBe(true);
    expect(isReminderDue("3", 1)).toBe(false);
    expect(isReminderDue("1_3", 7)).toBe(false);
    expect(isReminderDue("1_3", 1)).toBe(true);
    expect(isReminderDue("off", 1)).toBe(false);
    expect(isReminderDue("7", 1.5)).toBe(false);
    expect(isReminderDue("bad", 1)).toBe(false);
  });

  it("gives the push worker the same days and the same default as reminderDays", () => {
    const migration = readFileSync(
      new URL(
        "../../../db/main/migrations/20261225420000_push_reminder_offsets.sql",
        import.meta.url,
      ),
      "utf8",
    ).split("-- migrate:down")[0] as string;
    const sqlDays = new Map(
      [...migration.matchAll(/WHEN '([^']+)' THEN '\{([0-9,]*)\}'::integer\[\]/gu)].map(
        ([, value, days]) => [value as string, (days as string).split(",").map(Number)],
      ),
    );
    const setting = settingOf("notifications.reminder_offsets");
    const values: readonly string[] = setting?.kind === "enum" ? setting.values : [];
    expect(values.length).toBeGreaterThan(0);
    // A value with no WHEN falls to the ELSE, which is no day.
    expect(migration).toContain("ELSE '{}'::integer[] END  -- off, or a value outside the list");
    for (const value of values)
      expect(sqlDays.get(value) ?? [], value).toEqual([...reminderDays(value)]);
    expect([...sqlDays.keys()].every((value) => values.includes(value))).toBe(true);
    const fallback = /'\{([0-9,]+)\}'::integer\[\]\) AS days/u.exec(migration)?.[1];
    expect(fallback?.split(",").map(Number)).toEqual([
      ...reminderDays(defaultOf("notifications.reminder_offsets")),
    ]);
  });
});

// POST-SRV-REGIJA-KLJUCEVI: the personal keys of the region and the zone rule.
describe("region keys", () => {
  it("holds the four keys with their defaults, and the zone list is closed", () => {
    expect(defaultOf("locale.time_zone")).toBe("Europe/Zagreb");
    expect(defaultOf("locale.date_format")).toBe("dd.mm.yyyy");
    expect(defaultOf("locale.time_format")).toBe("24h");
    expect(defaultOf("locale.week_start")).toBe("monday");
    expect(TIME_ZONES).toContain("UTC");
    expect(TIME_ZONES.every((zone) => zone === "UTC" || zone.startsWith("Europe/"))).toBe(true);
    for (const zone of TIME_ZONES) expect(personal("locale.time_zone", zone), zone).toBe(null);
    for (const bad of ["America/New_York", "Europe/Atlantis", "", "europe/zagreb", 1, null])
      expect(personal("locale.time_zone", bad), String(bad)).toBe(
        bad === null ? null : "SETTING_INVALID_VALUE",
      );
    expect(personal("locale.date_format", "dd.mm.yyyy")).toBe(null);
    expect(personal("locale.date_format", "mm/dd/yyyy")).toBe("SETTING_INVALID_VALUE");
    expect(personal("locale.time_format", "12h")).toBe(null);
    expect(personal("locale.week_start", "sunday")).toBe(null);
    expect(personal("locale.week_start", "saturday")).toBe("SETTING_INVALID_VALUE");
  });

  it("takes the region keys at the personal level alone", () => {
    // POST-SRV-USTANOVA-ZADANO: the institution may lock the time zone alone.
    expect(settingOf("locale.time_zone")?.levels).toEqual(["personal", "institution"]);
    for (const key of ["locale.date_format", "locale.time_format", "locale.week_start"])
      expect(codeOf({ level: "institution", key, value: null, bound: null })).toBe(
        "SETTING_LEVEL_NOT_ALLOWED",
      );
  });

  it("gives the time zone of a user, Zagreb when nothing fits", () => {
    expect(timeZoneOf([])).toBe("Europe/Zagreb");
    expect(timeZoneOf([{ key: "locale.time_zone", value: "Europe/London" }])).toBe("Europe/London");
    expect(timeZoneOf([{ key: "locale.time_zone", value: "Asia/Tokyo" }])).toBe("Europe/Zagreb");
    expect(timeZoneOf([{ key: "locale.time_zone", value: 3 }])).toBe("Europe/Zagreb");
    expect(timeZoneOf([{ key: "display.reduced_motion", value: "UTC" }])).toBe("Europe/Zagreb");
  });
});

describe("wallInstant (a reminder across the change of summer time)", () => {
  it("keeps the wall clock before and after the change in Zagreb", () => {
    // 2027: summer time starts Sunday 28 March, ends Sunday 31 October.
    expect(wallInstant("2027-03-27T08:00", "Europe/Zagreb")).toBe("2027-03-27T07:00:00.000Z");
    expect(wallInstant("2027-03-28T08:00", "Europe/Zagreb")).toBe("2027-03-28T06:00:00.000Z");
    expect(wallInstant("2027-10-30T08:00", "Europe/Zagreb")).toBe("2027-10-30T06:00:00.000Z");
    expect(wallInstant("2027-10-31T08:00", "Europe/Zagreb")).toBe("2027-10-31T07:00:00.000Z");
  });

  it("puts a time in the skipped hour after the gap, and the repeated hour once, first", () => {
    expect(wallInstant("2027-03-28T02:30", "Europe/Zagreb")).toBe("2027-03-28T01:30:00.000Z");
    expect(wallInstant("2027-10-31T02:30", "Europe/Zagreb")).toBe("2027-10-31T00:30:00.000Z");
  });

  it("follows the zone of the user", () => {
    expect(wallInstant("2027-07-01T09:00", "UTC")).toBe("2027-07-01T09:00:00.000Z");
    expect(wallInstant("2027-07-01T09:00", "Europe/London")).toBe("2027-07-01T08:00:00.000Z");
    expect(wallInstant("2027-01-01T09:00", "Europe/London")).toBe("2027-01-01T09:00:00.000Z");
  });

  it("refuses text that is not a wall time and a zone off the list", () => {
    for (const bad of [
      "",
      "2027-02-30T08:00",
      "2027-03-28T24:00",
      "2027-03-28 08:00",
      "2027-3-28T08:00",
    ])
      expect(wallInstant(bad, "UTC"), bad).toBe(null);
    expect(wallInstant("2027-03-28T08:00", "Asia/Tokyo")).toBe(null);
  });
});

// POST-SRV-ZVUK-KLJUCEVI: the personal keys of sound.
describe("sound keys", () => {
  const personal = (key: string, value: unknown) => {
    const result = checkPersonalWrites([{ key, value } as never]);
    return result.ok ? null : result.error.code;
  };

  it("names the seven events and the two sets decided on 12 December 2026", () => {
    expect([...SOUND_EVENTS]).toEqual([
      "message",
      "notification",
      "mention",
      "submit_success",
      "error",
      "deadline_reminder",
      "operator_alarm",
    ]);
    expect([...SOUND_SETS]).toEqual(["meko", "jasno"]);
  });

  it("keeps sound off by default and respects the quiet hours by default", () => {
    expect(defaultOf("sound.enabled")).toBe(false);
    expect(defaultOf("sound.respect_quiet")).toBe(true);
    expect(defaultOf("sound.set")).toBe("meko");
    for (const event of SOUND_EVENTS) expect(defaultOf(`sound.event.${event}`)).toBe(true);
  });

  it("takes volume from 0 to 100 as an integer and nothing else", () => {
    for (const value of [0, 1, 60, 100, null]) expect(personal("sound.volume", value)).toBeNull();
    for (const value of [-1, 101, 50.5, "50", true, NaN, Infinity, -0, [], {}, undefined])
      expect(personal("sound.volume", value), String(value)).toBe("SETTING_INVALID_VALUE");
  });

  it("takes only the two sets", () => {
    for (const value of SOUND_SETS) expect(personal("sound.set", value)).toBeNull();
    for (const value of ["", "Meko", "glasno", 0, true, []])
      expect(personal("sound.set", value), String(value)).toBe("SETTING_INVALID_VALUE");
  });

  it.each([
    "sound.enabled",
    "sound.respect_quiet",
    ...SOUND_EVENTS.map((event) => `sound.event.${event}`),
  ])("takes both booleans for %s and nothing else", (key) => {
    expect(personal(key, true)).toBeNull();
    expect(personal(key, false)).toBeNull();
    for (const value of ["true", 1, 0, [], {}])
      expect(personal(key, value), String(value)).toBe("SETTING_INVALID_VALUE");
  });

  it("is in the section sound, at the personal level alone, and takes no bound", () => {
    const keys = SETTINGS_CATALOGUE.filter((definition) => definition.key.startsWith("sound."));
    expect(keys).toHaveLength(4 + SOUND_EVENTS.length);
    for (const definition of keys) {
      expect(definition.group, definition.key).toBe("sound");
      // POST-SRV-USTANOVA-ZADANO: the institution may lock sound.enabled alone.
      const shared = definition.key === "sound.enabled";
      expect(definition.levels, definition.key).toEqual(
        shared ? ["personal", "institution"] : ["personal"],
      );
      for (const level of [
        "course",
        "system",
        "network_security",
        ...(shared ? [] : ["institution"]),
      ])
        expect(
          codeOf({ level, key: definition.key, value: definition.default, bound: null }),
          `${level} ${definition.key}`,
        ).toBe("SETTING_LEVEL_NOT_ALLOWED");
    }
  });

  it("refuses an event outside the list", () => {
    for (const key of ["sound.event.other", "sound.event.", "sound.volume.message", "sound"])
      expect(personal(key, true), key).toBe("SETTING_UNKNOWN_KEY");
  });
});

// POST-SRV-PORUKE-POSTAVKE: the personal keys of messages.
describe("message keys", () => {
  const write = (key: string, value: unknown) => {
    const result = checkPersonalWrites([{ key, value } as never]);
    return result.ok ? null : result.error.code;
  };

  it("names the three circles and the three ways of being told decided on 12 December 2026", () => {
    expect([...MESSAGE_ALLOW_FROM]).toEqual(["institution", "courses_and_mentors", "staff"]);
    expect([...MESSAGE_NOTIFY]).toEqual(["svaka", "sazetak", "bez"]);
  });

  it("opens a conversation within courses and mentorships by default (O7), the rest as before", () => {
    expect(defaultOf("messages.allow_from")).toBe("courses_and_mentors");
    expect(defaultOf("messages.notify")).toBe("svaka");
    expect(defaultOf("messages.read_receipts")).toBe(false);
    expect(defaultOf("messages.enter_sends")).toBe(true);
  });

  it("takes only the values of its list for allow_from and notify", () => {
    for (const value of MESSAGE_ALLOW_FROM) expect(write("messages.allow_from", value)).toBeNull();
    for (const value of MESSAGE_NOTIFY) expect(write("messages.notify", value)).toBeNull();
    for (const value of ["", "Staff", "everyone", "nobody", 0, true, [], {}]) {
      expect(write("messages.allow_from", value), String(value)).toBe("SETTING_INVALID_VALUE");
      expect(write("messages.notify", value), String(value)).toBe("SETTING_INVALID_VALUE");
    }
    expect(write("messages.allow_from", null)).toBeNull();
  });

  it.each(["messages.read_receipts", "messages.enter_sends"])(
    "takes both booleans for %s and nothing else",
    (key) => {
      expect(write(key, true)).toBeNull();
      expect(write(key, false)).toBeNull();
      for (const value of ["true", 1, 0, [], {}])
        expect(write(key, value), String(value)).toBe("SETTING_INVALID_VALUE");
    },
  );

  it("is in the section messages, at the personal level alone, and takes no bound", () => {
    const keys = SETTINGS_CATALOGUE.filter((definition) => definition.key.startsWith("messages."));
    expect(keys.map((definition) => definition.key)).toEqual([
      "messages.allow_from",
      "messages.read_receipts",
      "messages.notify",
      "messages.enter_sends",
    ]);
    for (const definition of keys) {
      expect(definition.group, definition.key).toBe("messages");
      // POST-SRV-USTANOVA-ZADANO: the institution may lock messages.allow_from alone.
      const shared = definition.key === "messages.allow_from";
      expect(definition.levels, definition.key).toEqual(
        shared ? ["personal", "institution"] : ["personal"],
      );
      for (const level of [
        "course",
        "system",
        "network_security",
        ...(shared ? [] : ["institution"]),
      ])
        expect(
          codeOf({ level, key: definition.key, value: definition.default, bound: null }),
          `${level} ${definition.key}`,
        ).toBe("SETTING_LEVEL_NOT_ALLOWED");
    }
  });

  it("names the same values as the database, which treats any other as the default", () => {
    const migration = readFileSync(
      new URL(
        "../../../db/main/migrations/20261227375000_conversation_allow_from_default.sql",
        import.meta.url,
      ),
      "utf8",
    );
    // The person's value, the institution's, and the institution's as shown to the person.
    const read = [...migration.matchAll(/v\.value #>> '\{\}' IN \(([^)]*)\)/gu)];
    expect(read).toHaveLength(3);
    for (const [, list] of read)
      expect(list?.split(",").map((value) => value.trim().replaceAll("'", ""))).toEqual([
        ...MESSAGE_ALLOW_FROM,
      ]);
    expect(migration).toContain(
      `v_setting := coalesce(v_personal, v_preset, '${defaultOf("messages.allow_from")}')`,
    );
  });
});

// POST-SRV-USTANOVA-ZADANO (Daniel 12. 12. 2026., settings and sounds): the
// personal keys the institution's administrator may lock for every person.
describe("institution locks of personal keys", () => {
  const PRESET = [
    "notifications.email.rokovi",
    "notifications.push.sustav",
    "display.theme",
    "locale.time_zone",
    "sound.enabled",
    "messages.allow_from",
  ];
  const LOCK = { locked: true };
  const institution = (key: string, value: unknown, bound: unknown) =>
    codeOf({ level: "institution", key, value, bound });

  it("are exactly the time zone, the theme, sound on or off, allow_from and the channels", () => {
    const shared = SETTINGS_CATALOGUE.filter(
      (d) => d.levels.includes("personal") && d.levels.length > 1,
    ).map((d) => d.key);
    expect(shared).toEqual([
      ...NOTIFICATION_GROUPS.map((group) => `notifications.email.${group}`),
      ...NOTIFICATION_GROUPS.map((group) => `notifications.push.${group}`),
      "display.theme",
      "locale.time_zone",
      "sound.enabled",
      "messages.allow_from",
    ]);
    for (const key of shared)
      expect(settingOf(key)?.levels, key).toEqual(["personal", "institution"]);
  });

  it("takes a lock on the catalogue's default, and removing the institution's row", () => {
    for (const key of PRESET) {
      expect(institution(key, defaultOf(key), LOCK), key).toBeNull();
      expect(institution(key, null, null), key).toBeNull();
    }
    // Sound locked off, e-mail of deadlines locked on, nobody narrower than the institution.
    expect(institution("sound.enabled", false, LOCK)).toBeNull();
    expect(institution("notifications.email.rokovi", true, LOCK)).toBeNull();
    expect(institution("messages.allow_from", "courses_and_mentors", LOCK)).toBeNull();
  });

  it("refuses a value other than the default, which no person's read would show", () => {
    const other: Record<string, unknown> = {
      "notifications.email.rokovi": false,
      "notifications.push.sustav": true,
      "display.theme": "dark",
      "locale.time_zone": "Europe/London",
      "sound.enabled": true,
      "messages.allow_from": "staff",
    };
    // The default before O7 is now such a value too.
    expect(institution("messages.allow_from", "institution", LOCK)).toBe(
      "SETTING_PRESET_NOT_DEFAULT",
    );
    for (const key of PRESET) {
      expect(institution(key, other[key], LOCK), key).toBe("SETTING_PRESET_NOT_DEFAULT");
      expect(institution(key, other[key], null), key).toBe("SETTING_PRESET_NOT_DEFAULT");
    }
  });

  it("refuses the default without a lock, and a lock without a value", () => {
    for (const key of PRESET) {
      expect(institution(key, defaultOf(key), null), key).toBe("SETTING_PRESET_NOT_DEFAULT");
      expect(institution(key, null, LOCK), key).toBe("SETTING_PRESET_NOT_DEFAULT");
    }
  });

  it("still refuses a wrong value or bound shape before the lock rule", () => {
    expect(institution("display.theme", "Dark", LOCK)).toBe("SETTING_INVALID_VALUE");
    expect(institution("sound.enabled", false, { locked: false })).toBe("SETTING_INVALID_BOUND");
    expect(institution("sound.enabled", false, { min: 0 })).toBe("SETTING_INVALID_BOUND");
    expect(codeOf({ level: "course", key: "sound.enabled", value: false, bound: null })).toBe(
      "SETTING_LEVEL_NOT_ALLOWED",
    );
  });

  it("leaves the institution's own keys and every personal write as they were", () => {
    expect(institution("citation.style", "apa", null)).toBeNull();
    expect(institution("thresholds.session_gap_minutes", 45, null)).toBeNull();
    expect(
      codeOf({ level: "personal", key: "display.theme", value: "dark", bound: null }),
    ).toBeNull();
    expect(codeOf({ level: "personal", key: "sound.enabled", value: true, bound: LOCK })).toBe(
      "SETTING_INVALID_BOUND",
    );
  });

  it("lets the person's read show what holds only for keys shared with the institution", () => {
    // Every other key of the catalogue is read with the row above it (ARH-S5).
    const network = SETTINGS_CATALOGUE.filter(isInstitutionNetworkKey);
    expect(network.map(({ key }) => key)).toEqual(["network.session_idle_minutes"]);
    expect(personalReadHolds(SETTINGS_CATALOGUE)).toBe(false);
    expect(personalReadHolds(SETTINGS_CATALOGUE.filter((d) => !network.includes(d)))).toBe(true);
    const shared = (levels: readonly string[]) =>
      personalReadHolds([{ key: "x.y", levels: levels as never, kind: "boolean", default: false }]);
    expect(shared(["personal"])).toBe(true);
    expect(shared(["personal", "institution"])).toBe(true);
    expect(shared(["institution"])).toBe(true);
    expect(shared(["personal", "course"])).toBe(false);
    expect(shared(["personal", "system"])).toBe(false);
    expect(shared(["personal", "institution", "network_security"])).toBe(false);
    expect(shared(["institution", "system"])).toBe(false);
    expect(shared(["institution", "course"])).toBe(false);
    expect(() => personalSettingsOf([])).not.toThrow();
  });
});
