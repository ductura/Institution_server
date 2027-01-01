import type { Handlers } from "./server.ts";
import { readerOf, type Account, type State } from "./state.ts";

// ED-NOV-02-SRV: what a student adds to a thesis for the repository, on invented data only. The dev
// server has no mentorship of a work, so every work of the student is taken as a thesis, and no
// rules of a faculty, so what they ask for is one invented example.

type Put = NonNullable<Handlers["work.repository-details.put"]>;
type Details = Omit<Parameters<Put>[0]["body"], "expectedVersion">;
type Kept = { version: number; details: Details };

const KEPT = new WeakMap<State, Map<string, Kept>>();
const EMPTY: Details = {
  language: null,
  titles: [],
  abstracts: [],
  keywords: [],
  funding: null,
  statement: null,
  access: null,
};
const REQUIRED = {
  field: "abstracts" as const,
  languages: ["hr"],
  min: 150,
  max: 300,
  unit: "words" as const,
  recommended: false,
  text: "Sažetak ima od 150 do 300 riječi.",
  source: { title: "Upute za završni rad", locator: "str. 4" },
};

const owns = (state: State, account: Account, documentId: string): boolean => {
  const work = state.works.find((entry) => entry.documentId === documentId);
  return work !== undefined && readerOf(state, work, account) === "owner";
};
export const keptOf = (state: State, documentId: string): Kept =>
  KEPT.get(state)?.get(documentId) ?? { version: 0, details: EMPTY };
const twice = (entries: readonly { language: string }[]): boolean =>
  new Set(entries.map((entry) => entry.language)).size !== entries.length;
const isDay = (day: string): boolean => {
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day);
};

export const REPOSITORY_DETAILS_HANDLERS: Handlers = {
  "work.repository-details.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!owns(state, account, params.documentId)) return { error: "not_found" };
    return { status: 200, body: { ...keptOf(state, params.documentId), required: [REQUIRED] } };
  },
  "work.repository-details.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!owns(state, account, params.documentId)) return { error: "not_found" };
    const { expectedVersion, ...details } = body;
    const { titles, abstracts, keywords, access } = details;
    if (
      [titles, abstracts, keywords].some(twice) ||
      (access?.kind === "embargo" && !isDay(access.until))
    )
      return { error: "invalid_input" };
    const now = keptOf(state, params.documentId);
    if (now.version !== expectedVersion) return { error: "conflict" };
    const kept = { version: now.version + 1, details: structuredClone(details) };
    const all = KEPT.get(state) ?? new Map<string, Kept>();
    KEPT.set(state, all.set(params.documentId, kept));
    return { status: 200, body: { ...kept, required: [REQUIRED] } };
  },
};
