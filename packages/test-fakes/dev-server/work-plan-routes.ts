// SRV-F4-PM2-R15 on the dev fake server: the plan of a work behind the panel
// "Struktura" (work.plan.get, work.plan.put). Invented data only. The real rules
// are the RPCs of 20261220380000: the plan is the owner's alone (anyone else,
// the mentor and the teachers included, reads 404), it is written whole, a block
// id and a term (case aside) appear once (422 otherwise), and a plan with no
// question, no purpose and no term is not kept.
//
// SRV-PLAN-V1-ZATVORI (20261223260000): work.plan.put is closed, 401 and 404
// first and then 410 route_retired, as on the server; the plan is written only
// through work.plan.state.put.
//
// SRV-ED-ROKOVI (20261221550000): the student's own deadlines of the chapters
// (dues) are kept with the plan and carried by work.plan.state.* only; a write
// without dues keeps them, a day that does not exist is 422, and a deadline
// alone keeps the plan.
import type { Handlers } from "./server.ts";
import { owned } from "./mentorship-follow-routes.ts";
import type { State } from "./state.ts";

type Plan = {
  question: string | null;
  purposes: { nodeId: string; purpose: string }[];
  terms: Term[];
  dues: { nodeId: string; dueOn: string }[];
  updatedAt: string;
};

type Term = {
  term: string;
  definition: string;
  kind: "term" | "abbreviation";
  aliases?: string[];
};

/** What each fake state keeps, by work. */
const PLANS = new WeakMap<State, Map<string, Plan>>();

function plansOf(state: State): Map<string, Plan> {
  let all = PLANS.get(state);
  if (all === undefined) PLANS.set(state, (all = new Map()));
  return all;
}

/** The versions of each work's plan (SRV-PLAN-VERZIJA); absent means never written: "0", "0". */
type Versions = { stateVersion: bigint; lastClearedVersion: bigint };
const VERSIONS = new WeakMap<State, Map<string, Versions>>();

function versionsOf(state: State, documentId: string): Versions {
  let all = VERSIONS.get(state);
  if (all === undefined) VERSIONS.set(state, (all = new Map()));
  return all.get(documentId) ?? { stateVersion: 0n, lastClearedVersion: 0n };
}

function setVersions(state: State, documentId: string, versions: Versions): void {
  versionsOf(state, documentId);
  VERSIONS.get(state)?.set(documentId, versions);
}

const NONE = { question: null, purposes: [], terms: [], updatedAt: null };

/** The plan as the old routes answer it: without the deadlines. */
function unversioned(plan: Plan | null) {
  if (plan === null) return NONE;
  return {
    question: plan.question,
    purposes: plan.purposes,
    terms: plan.terms,
    updatedAt: plan.updatedAt,
  };
}

/** A day that exists: 2027-02-30 is not one. */
function isDay(value: string): boolean {
  const at = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

function repeated(values: readonly string[]): boolean {
  return new Set(values.map((v) => v.toLowerCase())).size !== values.length;
}

/** Every term and every alias (ED-D-POJMOVNIK-SRV): each once in the glossary, case aside. */
const names = (terms: readonly Term[]): string[] =>
  terms.flatMap((t) => [t.term, ...(t.aliases ?? [])]);

/** An empty list of aliases is kept as none. */
const keptTerms = (terms: readonly Term[]): Term[] =>
  terms.map(({ aliases, ...term }) =>
    aliases === undefined || aliases.length === 0 ? term : { ...term, aliases },
  );

type Written = Omit<Plan, "updatedAt" | "dues"> & { dues?: Plan["dues"] | undefined };

const isEmpty = (plan: Plan | Written): boolean =>
  plan.question === null &&
  plan.purposes.length === 0 &&
  plan.terms.length === 0 &&
  (plan.dues ?? []).length === 0;

/** Keeps the plan whole and raises the version by one; an emptying drops it and records the version. */
function write(state: State, documentId: string, plan: Written, now: Date): Plan | null {
  const versions = versionsOf(state, documentId);
  const stateVersion = versions.stateVersion + 1n;
  // Without dues the deadlines kept stay.
  const dues = plan.dues ?? plansOf(state).get(documentId)?.dues ?? [];
  const whole = { ...plan, terms: keptTerms(plan.terms), dues };
  if (isEmpty(whole)) {
    plansOf(state).delete(documentId);
    setVersions(state, documentId, { stateVersion, lastClearedVersion: stateVersion });
    return null;
  }
  const kept: Plan = { ...whole, updatedAt: now.toISOString() };
  plansOf(state).set(documentId, kept);
  setVersions(state, documentId, { ...versions, stateVersion });
  return kept;
}

function versioned(state: State, documentId: string) {
  const { stateVersion, lastClearedVersion } = versionsOf(state, documentId);
  return {
    ...(plansOf(state).get(documentId) ?? { ...NONE, dues: [] }),
    stateVersion: stateVersion.toString(),
    lastClearedVersion: lastClearedVersion.toString(),
  };
}

export const WORK_PLAN_HANDLERS: Handlers = {
  "work.plan.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (owned(state, account.id, params.documentId) === null) return { error: "not_found" };
    return { status: 200, body: unversioned(plansOf(state).get(params.documentId) ?? null) };
  },
  // SRV-PLAN-V1-ZATVORI: closed as on the server, 401 and 404 first, then 410.
  "work.plan.put": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (owned(state, account.id, params.documentId) === null) return { error: "not_found" };
    return { error: "route_retired" };
  },
  "work.plan.state.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (owned(state, account.id, params.documentId) === null) return { error: "not_found" };
    return { status: 200, body: versioned(state, params.documentId) };
  },
  "work.plan.state.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (owned(state, account.id, params.documentId) === null) return { error: "not_found" };
    const { expectedStateVersion, ...plan } = body as Written & { expectedStateVersion: string };
    if (
      repeated(plan.purposes.map((p) => p.nodeId)) ||
      repeated(names(plan.terms)) ||
      repeated((plan.dues ?? []).map((d) => d.nodeId)) ||
      !(plan.dues ?? []).every((d) => isDay(d.dueOn))
    ) {
      return { error: "invalid_input" };
    }
    if (BigInt(expectedStateVersion) !== versionsOf(state, params.documentId).stateVersion) {
      return { error: "conflict" };
    }
    write(state, params.documentId, plan, now);
    return { status: 200, body: versioned(state, params.documentId) };
  },
};
