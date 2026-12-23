// Settings and support routes of the dev fake server. The catalogue is the
// contract's own example; values live in memory per level and scope. Only the
// caller's scope is readable: another course or level reads as 404 (C-23).
import { randomBytes } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";
import { successBody } from "./contract.ts";
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { teachesCourse, type Account, type FakeProblemReport, type State } from "./state.ts";

type Catalogue = Operations["settings.catalogue.get"]["success"]["body"];
type Level = Operations["settings.values.get"]["success"]["body"]["level"];
type Bound = { locked: true } | { min?: number; max?: number } | null;

/** At most this many problem reports per account (an hour in the real server). */
export const MAX_REPORTS = 5;

const catalogue = (): Catalogue => successBody("settings.catalogue.get") as Catalogue;

/** The owner key of a level in the caller's scope, or null when it is not theirs. */
function scope(
  state: State,
  account: Account | null,
  level: Level,
  course: string | null,
): string | null {
  if (account === null) return null;
  if (level === "personal") return course === null ? `personal:-:${account.id}` : null;
  if (level === "course") {
    const found = state.courses.find((c) => c.id === course?.toLowerCase());
    return found !== undefined && teachesCourse(found, account) ? `course:${found.id}:-` : null;
  }
  if (level === "institution" && course === null && account.roles.includes("institution_admin"))
    return "institution:-:-";
  return null;
}

function validValue(key: string, level: Level, value: unknown): boolean {
  const spec = catalogue().keys.find((k) => k.key === key);
  if (spec === undefined || !spec.levels.includes(level)) return false;
  if (value === null) return true;
  if (spec.kind === "boolean") return typeof value === "boolean";
  if (spec.kind === "enum") return typeof value === "string" && (spec.values ?? []).includes(value);
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= (spec.min ?? Number.MIN_SAFE_INTEGER) &&
    value <= (spec.max ?? Number.MAX_SAFE_INTEGER)
  );
}

/** Levels that may hold a bound (server/domain/settings BOUND_LEVELS). */
const BOUND_LEVELS: readonly Level[] = ["institution", "system", "network_security"];

/**
 * The bound checks of checkWriteOf: a bound only at a bound level, a lock or
 * an integer range whose ends fit the key, min <= max, and a value inside it.
 */
function validBound(key: string, level: Level, value: unknown, bound: Bound): boolean {
  if (bound === null) return true;
  if (!BOUND_LEVELS.includes(level)) return false;
  if ("locked" in bound) return true;
  if (catalogue().keys.find((k) => k.key === key)?.kind !== "integer") return false;
  const { min, max } = bound;
  if (![min, max].every((end) => end === undefined || validValue(key, level, end))) return false;
  if (min !== undefined && max !== undefined && min > max) return false;
  return (
    typeof value !== "number" ||
    ((min === undefined || value >= min) && (max === undefined || value <= max))
  );
}

type SentReport = {
  readonly category: "technical" | "account" | "course";
  readonly description: string;
  readonly appVersion: string;
  readonly courseId?: string;
  readonly route?: string | null;
  readonly browser?: { family: "chromium" | "firefox" | "safari" | "other"; major: number | null };
  readonly syncState?: FakeProblemReport["syncState"];
  readonly requestKey?: string;
};

type SentReportCall = {
  readonly state: State;
  readonly account: Account | null;
  readonly body: SentReport;
  readonly now: Date;
};

function submitReport(
  action: "support.problem-report.post" | "support.problem-reports.post",
  { state, account, body, now }: SentReportCall,
) {
  if (account === null) return { error: "unauthorized" } as const;
  // SRV-ADMIN-1 (OA-7): only a course report names a course, one the fake holds.
  if (
    body.courseId !== undefined &&
    (body.category !== "course" || !state.courses.some((course) => course.id === body.courseId))
  ) {
    return { error: "invalid_input" } as const;
  }
  // ARH-S9b: a repeat answers with the first reference, past the limit too; each route has its keys.
  const { requestKey, ...content } = body;
  const key = requestKeyOf(state, account.id, action, requestKey, [content]);
  if (key.use === "other") return { error: "invalid_input" } as const;
  if (key.use === "repeat") return { status: 201, body: { reference: key.outcomeId! } } as const;
  const sent = state.reports.get(account.id) ?? 0;
  if (sent >= MAX_REPORTS) return { error: "too_many_reports" } as const;
  state.reports.set(account.id, sent + 1);
  const reference = `PR-${randomBytes(5).toString("hex").toUpperCase()}`;
  state.problemReports.push({
    reference,
    category: body.category,
    courseId: body.courseId ?? null,
    description: body.description,
    route: body.route ?? null,
    appVersion: body.appVersion,
    browser: body.browser ?? { family: "other", major: null },
    syncState: body.syncState ?? null,
    createdAt: now.toISOString(),
    status: "received",
    statusChangedAt: null,
    statusChangedByRole: null,
    statusChangedById: null,
    reporterId: account.id,
  });
  key.remember(reference);
  return { status: 201, body: { reference } } as const;
}

type PersonalValues = Operations["settings.personal.get"]["success"]["body"]["values"];

/** The institution holds the key under a lock. */
const isLocked = (state: State, key: string): boolean => {
  const bound = state.settings.get(`institution:-:-:${key}`)?.bound ?? null;
  return bound !== null && "locked" in bound;
};

/**
 * POST-SRV-OSOBNO-TEMELJ: every personal key of the catalogue with the
 * caller's own row or the default, as server/domain personalSettingsOf. A key
 * the institution locked says so (ARH-E5).
 */
function personalValues(state: State, account: Account): PersonalValues {
  return catalogue()
    .keys.filter((k) => k.levels.includes("personal"))
    .map((k) => {
      const row = state.settings.get(`personal:-:${account.id}:${k.key}`);
      const locked = isLocked(state, k.key);
      const bound = locked ? ({ locked: true } as const) : null;
      return row === undefined || row.value === null || locked
        ? {
            key: k.key,
            value: k.default,
            source: locked ? ("institution" as const) : ("default" as const),
            bound,
            updatedAt: null,
          }
        : {
            key: k.key,
            value: row.value,
            source: "personal" as const,
            bound: null,
            updatedAt: row.updatedAt,
          };
    });
}

export const SETTINGS_HANDLERS: Handlers = {
  "settings.personal.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    return { status: 200, body: { values: personalValues(state, account) } };
  },
  // All or none: every item is checked before any is stored.
  "settings.personal.patch": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const keys = body.values.map((item) => item.key);
    if (
      new Set(keys).size !== keys.length ||
      !body.values.every((item) => validValue(item.key, "personal", item.value))
    )
      return { error: "invalid_input" };
    if (body.values.some(({ key, value }) => value !== null && isLocked(state, key)))
      return { error: "bound_crossed" };
    const changed: string[] = [];
    for (const { key, value } of body.values) {
      const name = `personal:-:${account.id}:${key}`;
      const old = state.settings.get(name);
      if ((old?.value ?? null) === value) continue;
      changed.push(key);
      if (value === null) state.settings.delete(name);
      else state.settings.set(name, { value, bound: null, updatedAt: now.toISOString() });
    }
    return { status: 200, body: { values: personalValues(state, account), changed } };
  },
  "settings.catalogue.get": () => ({ status: 200, body: catalogue() }),
  "settings.values.get": ({ state, account, query }) => {
    const course = query.course ?? null;
    const owner = scope(state, account, query.level, course);
    if (owner === null) return { error: "not_found" };
    const values = [...state.settings]
      .filter(([name]) => name.startsWith(`${owner}:`))
      .map(([name, row]) => ({
        key: name.slice(owner.length + 1),
        value: row.value,
        bound: row.bound,
        updatedAt: row.updatedAt,
      }));
    const inherited = catalogue()
      .keys.filter((k) => k.levels.includes(query.level))
      .map((k) => ({ key: k.key, value: k.default, source: "default" as const, bound: null }));
    return {
      status: 200,
      body: { level: query.level, course: course?.toLowerCase() ?? null, values, inherited },
    };
  },
  "settings.values.put": ({ state, account, body, now }) => {
    if (!validValue(body.key, body.level, body.value)) return { error: "invalid_input" };
    if (body.locked && (body.min !== null || body.max !== null)) return { error: "invalid_input" };
    const bound: Bound = body.locked
      ? { locked: true }
      : body.min === null && body.max === null
        ? null
        : {
            ...(body.min === null ? {} : { min: body.min }),
            ...(body.max === null ? {} : { max: body.max }),
          };
    // The catalogue refuses (422) before the level is checked (404).
    if (!validBound(body.key, body.level, body.value, bound)) return { error: "invalid_input" };
    const owner = scope(state, account, body.level, body.course);
    if (owner === null) return { error: "not_found" };
    const name = `${owner}:${body.key}`;
    const old = state.settings.get(name);
    const changed =
      JSON.stringify([old?.value ?? null, old?.bound ?? null]) !==
      JSON.stringify([body.value, bound]);
    if (body.value === null && bound === null) state.settings.delete(name);
    else state.settings.set(name, { value: body.value, bound, updatedAt: now.toISOString() });
    // As settings.set_value: an institution's lock removes the personal rows it crosses.
    if (body.level === "institution" && body.locked)
      for (const row of [...state.settings.keys()])
        if (row.startsWith("personal:") && row.endsWith(`:${body.key}`)) state.settings.delete(row);
    return { status: 200, body: { key: body.key, value: body.value, bound, changed } };
  },
  "support.problem-report.post": (call) => submitReport("support.problem-report.post", call),
  "support.problem-reports.post": (call) => submitReport("support.problem-reports.post", call),
};
