// SRV-F4-PM2-R15 on the dev fake server: the plan of a work behind the panel
// "Struktura" (work.plan.get, work.plan.put). Invented data only. The real rules
// are the RPCs of 20261220380000: the plan is the owner's alone (anyone else,
// the mentor and the teachers included, reads 404), it is written whole, a block
// id and a term (case aside) appear once (422 otherwise), and a plan with no
// question, no purpose and no term is not kept.
import type { Handlers } from "./server.ts";
import { owned } from "./mentorship-follow-routes.ts";
import type { State } from "./state.ts";

type Plan = {
  question: string | null;
  purposes: { nodeId: string; purpose: string }[];
  terms: { term: string; definition: string; kind: "term" | "abbreviation" }[];
  updatedAt: string;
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

function repeated(values: readonly string[]): boolean {
  return new Set(values.map((v) => v.toLowerCase())).size !== values.length;
}

type Written = Omit<Plan, "updatedAt">;

const isEmpty = (plan: Written): boolean =>
  plan.question === null && plan.purposes.length === 0 && plan.terms.length === 0;

/** Keeps the plan whole and raises the version by one; an emptying drops it and records the version. */
function write(state: State, documentId: string, plan: Written, now: Date): Plan | null {
  const versions = versionsOf(state, documentId);
  const stateVersion = versions.stateVersion + 1n;
  if (isEmpty(plan)) {
    plansOf(state).delete(documentId);
    setVersions(state, documentId, { stateVersion, lastClearedVersion: stateVersion });
    return null;
  }
  const kept: Plan = { ...plan, updatedAt: now.toISOString() };
  plansOf(state).set(documentId, kept);
  setVersions(state, documentId, { ...versions, stateVersion });
  return kept;
}

function versioned(state: State, documentId: string) {
  const { stateVersion, lastClearedVersion } = versionsOf(state, documentId);
  return {
    ...(plansOf(state).get(documentId) ?? NONE),
    stateVersion: stateVersion.toString(),
    lastClearedVersion: lastClearedVersion.toString(),
  };
}

export const WORK_PLAN_HANDLERS: Handlers = {
  "work.plan.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (owned(state, account.id, params.documentId) === null) return { error: "not_found" };
    return { status: 200, body: plansOf(state).get(params.documentId) ?? NONE };
  },
  "work.plan.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (owned(state, account.id, params.documentId) === null) return { error: "not_found" };
    const plan = body as Written;
    if (repeated(plan.purposes.map((p) => p.nodeId)) || repeated(plan.terms.map((t) => t.term))) {
      return { error: "invalid_input" };
    }
    return { status: 200, body: write(state, params.documentId, plan, now) ?? NONE };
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
    if (repeated(plan.purposes.map((p) => p.nodeId)) || repeated(plan.terms.map((t) => t.term))) {
      return { error: "invalid_input" };
    }
    if (BigInt(expectedStateVersion) !== versionsOf(state, params.documentId).stateVersion) {
      return { error: "conflict" };
    }
    write(state, params.documentId, plan, now);
    return { status: 200, body: versioned(state, params.documentId) };
  },
};
