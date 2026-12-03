// The faculty exam terms on the dev fake server (institution.faculty-exam-terms.get,
// .post and .delete, SRV-ED-ROK-FAKULTETA). Only the administrator reads or
// changes them; a term is only added or withdrawn, and the list is per fake
// state. The student reads the nearest one on student-work.works.get.
import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";

type Term = {
  termId: string;
  name: string;
  startsOn: string;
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

export const FACULTY_EXAM_TERM_HANDLERS: Handlers = {
  "institution.faculty-exam-terms.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    if (!isAdmin(account)) return { error: "forbidden" };
    return { status: 200, body: { terms: [...(kept.get(state) ?? [])].sort(order) } };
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
      return same.sourceUrl === body.sourceUrl
        ? { status: 201, body: { termId: same.termId } }
        : { error: "conflict" };
    }
    if (terms.length >= EXAM_TERMS_MAX) return { error: "conflict" };
    const made: Term = {
      termId: nextId(state),
      name: body.name,
      startsOn: body.startsOn,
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
    kept.set(
      state,
      terms.filter((t) => t.termId !== params.termId),
    );
    return { status: 204 };
  },
};
