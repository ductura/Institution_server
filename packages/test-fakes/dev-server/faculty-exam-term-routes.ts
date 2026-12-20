// The faculty exam terms on the dev fake server (institution.faculty-exam-terms.get,
// .post and .delete, SRV-ED-ROK-FAKULTETA). Only the administrator reads or
// changes them; a term is only added or withdrawn, and the list is per fake
// state. The student reads the nearest one on student-work.works.get.
// SRV-ROK-V2 adds institution.faculty-exam-terms.second.get, .second.post and
// .second.student.get over the same canonical list: a term entered through v1 has
// endsOn and kind null, no parent and the granularity "period".
import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";

type Kind = "regular" | "preterm" | "extraordinary";
type Term = {
  termId: string;
  parentTermId: string | null;
  name: string;
  startsOn: string;
  endsOn: string | null;
  kind: Kind | null;
  granularity: "period" | "written_window";
  scopeNote: string | null;
  sourceUrl: string;
  addedAt: string;
};

// The most standing terms of one institution (EXAM_TERMS_MAX of the contract).
const EXAM_TERMS_MAX = 500;
const kept = new WeakMap<State, Term[]>();
// Ids count up per fake state, so a scenario can name the first term it adds.
const issued = new WeakMap<State, number>();
const nextId = (state: State): string => {
  const n = (issued.get(state) ?? 0) + 1;
  issued.set(state, n);
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
};
const isAdmin = (account: Account | null): boolean =>
  account?.roles.includes("institution_admin") ?? false;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const dayExists = (day: string): boolean => {
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
};
const validName = (name: string): boolean =>
  name === name.normalize("NFC") &&
  name === name.trim() &&
  !Array.from(name).some((ch) => {
    const c = ch.codePointAt(0)!;
    return (
      c <= 0x1f ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0x200e ||
      c === 0x200f ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069)
    );
  });
const validSource = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.username === "" && parsed.password === "";
  } catch {
    return false;
  }
};
const inRange = (day: string): boolean => day >= "2000-01-01" && day <= "2099-12-31";
const V2_KEYS = new Set([
  "name",
  "startsOn",
  "endsOn",
  "kind",
  "granularity",
  "parentTermId",
  "scopeNote",
  "sourceUrl",
]);
const isText = (v: unknown): v is string => typeof v === "string";

/** Validate a v2 body like the contract and isExamTermV2Input; null when invalid. */
const parseV2 = (
  raw: unknown,
):
  | (Omit<Term, "termId" | "addedAt" | "endsOn" | "kind"> & { endsOn: string; kind: Kind })
  | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const b = raw as Record<string, unknown>;
  if (Object.keys(b).some((k) => !V2_KEYS.has(k))) return null;
  const { name, startsOn, endsOn, kind, sourceUrl } = b;
  if (!isText(name) || !isText(startsOn) || !isText(endsOn) || !isText(sourceUrl)) return null;
  if (name.length < 1 || !validName(name) || !validSource(sourceUrl)) return null;
  if (!dayExists(startsOn) || !dayExists(endsOn) || !inRange(startsOn) || !inRange(endsOn)) {
    return null;
  }
  if (endsOn < startsOn) return null;
  if (kind !== "regular" && kind !== "preterm" && kind !== "extraordinary") return null;
  const granularity = b.granularity ?? "period";
  if (granularity !== "period" && granularity !== "written_window") return null;
  const parent = b.parentTermId ?? null;
  // A malformed parent id never matches a term: 404, like an unknown one.
  if (parent !== null && !isText(parent)) return null;
  if ((granularity === "written_window") !== (parent !== null)) return null;
  const note = b.scopeNote ?? null;
  if (note !== null) {
    if (!isText(note) || !validName(note)) return null;
    const length = Array.from(note).length;
    if (length < 1 || length > 500) return null;
  }
  return {
    parentTermId: parent,
    name,
    startsOn,
    endsOn,
    kind,
    granularity,
    scopeNote: note,
    sourceUrl,
  };
};
const order = (a: Term, b: Term): number =>
  a.startsOn.localeCompare(b.startsOn) ||
  a.name.localeCompare(b.name) ||
  a.termId.localeCompare(b.termId);

const zagrebDay = (now: Date): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Zagreb",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);

/** The nearest standing term from today (Europe/Zagreb) on, or null. */
export function nearestFacultyExamTerm(
  state: State,
  now: Date,
): { name: string; startsOn: string; sourceUrl: string } | null {
  const today = zagrebDay(now);
  const next = [...(kept.get(state) ?? [])]
    .filter((term) => term.startsOn >= today)
    .sort(order)
    .at(0);
  return next === undefined
    ? null
    : { name: next.name, startsOn: next.startsOn, sourceUrl: next.sourceUrl };
}

/** True when the id is a standing term of the fake state (course rollouts may point at it). */
export function isStandingFacultyExamTerm(state: State, termId: string): boolean {
  return (kept.get(state) ?? []).some((term) => term.termId === termId);
}

export const FACULTY_EXAM_TERM_HANDLERS: Handlers = {
  "institution.faculty-exam-terms.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const terms = [...(kept.get(state) ?? [])].sort(order).map((t) => ({
      termId: t.termId,
      name: t.name,
      startsOn: t.startsOn,
      sourceUrl: t.sourceUrl,
      addedAt: t.addedAt,
    }));
    return { status: 200, body: { terms } };
  },
  "institution.faculty-exam-terms.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    if (!dayExists(body.startsOn) || !validName(body.name) || !validSource(body.sourceUrl)) {
      return { error: "invalid_input" };
    }
    const terms = kept.get(state) ?? [];
    const same = terms.find((t) => t.startsOn === body.startsOn && t.name === body.name);
    if (same !== undefined) {
      if (same.endsOn !== null) return { error: "conflict" };
      return same.sourceUrl === body.sourceUrl
        ? { status: 201, body: { termId: same.termId } }
        : { error: "conflict" };
    }
    if (terms.length >= EXAM_TERMS_MAX) return { error: "conflict" };
    const made: Term = {
      termId: nextId(state),
      parentTermId: null,
      name: body.name,
      startsOn: body.startsOn,
      endsOn: null,
      kind: null,
      granularity: "period",
      scopeNote: null,
      sourceUrl: body.sourceUrl,
      addedAt: now.toISOString(),
    };
    kept.set(state, [...terms, made]);
    return { status: 201, body: { termId: made.termId } };
  },
  "institution.faculty-exam-terms.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const terms = kept.get(state) ?? [];
    if (!UUID.test(params.termId) || !terms.some((t) => t.termId === params.termId)) {
      return { error: "not_found" };
    }
    // A period is withdrawn together with its standing written windows.
    kept.set(
      state,
      terms.filter((t) => t.termId !== params.termId && t.parentTermId !== params.termId),
    );
    return { status: 204 };
  },
  "institution.faculty-exam-terms.second.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    if (!isAdmin(account)) return { error: "forbidden" };
    return { status: 200, body: { terms: [...(kept.get(state) ?? [])].sort(order) } };
  },
  "institution.faculty-exam-terms.second.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const input = parseV2(body);
    if (input === null) return { error: "invalid_input" };
    const terms = kept.get(state) ?? [];
    if (input.parentTermId !== null) {
      const parentId = input.parentTermId;
      const parent = terms.find((t) => t.termId === parentId);
      if (parent === undefined) return { error: "not_found" };
      const isPeriod = parent.parentTermId === null && parent.endsOn !== null;
      if (!isPeriod || input.startsOn < parent.startsOn || input.endsOn > parent.endsOn!) {
        return { error: "invalid_input" };
      }
    }
    const same = terms.find((t) => t.startsOn === input.startsOn && t.name === input.name);
    if (same !== undefined) {
      const identical =
        same.endsOn === input.endsOn &&
        same.kind === input.kind &&
        same.granularity === input.granularity &&
        same.parentTermId === input.parentTermId &&
        same.scopeNote === input.scopeNote &&
        same.sourceUrl === input.sourceUrl;
      return identical ? { status: 201, body: { termId: same.termId } } : { error: "conflict" };
    }
    if (terms.length >= EXAM_TERMS_MAX) return { error: "conflict" };
    const made: Term = { termId: nextId(state), ...input, addedAt: now.toISOString() };
    kept.set(state, [...terms, made]);
    return { status: 201, body: { termId: made.termId } };
  },
  "institution.faculty-exam-terms.second.student.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    if (!account.roles.includes("student")) return { error: "not_found" };
    const day = zagrebDay(now);
    const terms = kept.get(state) ?? [];
    const stateOf = (t: Term): "current" | "upcoming" | null => {
      if (t.startsOn > day) return "upcoming";
      const end = t.endsOn ?? t.startsOn;
      return day <= end ? "current" : null;
    };
    const byEnd = (a: Term, b: Term): number =>
      a.endsOn === b.endsOn
        ? 0
        : a.endsOn === null
          ? 1
          : b.endsOn === null
            ? -1
            : a.endsOn.localeCompare(b.endsOn);
    const view = (t: Term, st: "current" | "upcoming") => ({
      name: t.name,
      startsOn: t.startsOn,
      endsOn: t.endsOn,
      kind: t.kind,
      state: st,
      sourceUrl: t.sourceUrl,
      scopeNote: t.scopeNote,
      writtenWindows: terms
        .filter((w) => w.parentTermId === t.termId)
        .flatMap((w) => {
          const ws = stateOf(w);
          return ws === null ? [] : [{ w, ws }];
        })
        .sort((a, b) => a.w.startsOn.localeCompare(b.w.startsOn) || byEnd(a.w, b.w))
        .map(({ w, ws }) => ({
          name: w.name,
          startsOn: w.startsOn,
          endsOn: w.endsOn ?? w.startsOn,
          state: ws,
          sourceUrl: w.sourceUrl,
          scopeNote: w.scopeNote,
        })),
    });
    const periods = terms
      .filter((t) => t.parentTermId === null)
      .flatMap((t) => {
        const st = stateOf(t);
        return st === null ? [] : [{ t, st }];
      })
      .sort(
        (a, b) =>
          Number(b.st === "current") - Number(a.st === "current") ||
          a.t.startsOn.localeCompare(b.t.startsOn) ||
          byEnd(a.t, b.t) ||
          a.t.termId.localeCompare(b.t.termId),
      )
      .map(({ t, st }) => ({ st, v: view(t, st) }));
    return {
      status: 200,
      body: {
        primary: periods[0]?.v ?? null,
        alsoCurrent: periods
          .slice(1)
          .filter((p) => p.st === "current")
          .map((p) => p.v),
      },
    };
  },
};
