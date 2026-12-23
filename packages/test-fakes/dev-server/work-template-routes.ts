import type { Static } from "@sinclair/typebox";

import type { StyledWorkTemplateInput } from "../../../server/contracts/index.ts";
import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";

// SRV-V17-TEMPLATE-ADMIN: the work template of the institution, one per work type, on the dev
// fake server. Only the administrator reads or adds a version, a version is only ever added.
// The real rules are 20261219110000_work_template.sql. ARH-E5: a version keeps the style the
// administrator chose (null: the institution's setting holds). Only the second pair of routes
// writes and shows it; the first pair always answers fpzg and carries the previous choice over.
type Style = NonNullable<Static<typeof StyledWorkTemplateInput>["citationStyle"]>;
type Section = { title: string; hint: string };
type Version = {
  version: number;
  effectiveFrom: string;
  titlePage: ("title" | "author" | "mentor" | "course" | "date")[];
  sections: Section[];
  citationStyle: Style | null;
};

// Keyed by a map that createState makes anew, so the reset (POST /__lazni/ponovno, which keeps the
// State object itself) starts the history again.
type Key = State["milestoneProgress"];
const versions = new WeakMap<Key, Map<string, Version[]>>();
const isAdmin = (account: Account | null): boolean =>
  account?.roles.includes("institution_admin") ?? false;
const TYPES = new Set([
  "short_paper",
  "essay",
  "seminar_paper",
  "bachelor_thesis",
  "master_thesis",
  "specialist_thesis",
  "doctoral_thesis",
]);
const old = (version: Version) => ({ ...version, citationStyle: "fpzg" as const });
const visible = (text: string): boolean => text.trim() !== "" && !/\p{Cc}/u.test(text);

type Read = Pick<
  Parameters<NonNullable<Handlers["institution.work-template-second.get"]>>[0],
  "state" | "account" | "params" | "query"
>;
type Publish = Pick<
  Parameters<NonNullable<Handlers["institution.work-template-second.put"]>>[0],
  "state" | "account" | "params" | "now"
> & {
  body: {
    expectedVersion: number;
    titlePage: Version["titlePage"];
    sections: Section[];
    citationStyle: Style | null | "keep";
  };
};

const history = ({ state, account, params, query }: Read) => {
  if (account === null) return { error: "unauthorized" as const };
  if (!isAdmin(account)) return { error: "forbidden" as const };
  if (!TYPES.has(params.workType) || Object.keys(query).length > 0) {
    return { error: "invalid_input" as const };
  }
  const all = versions.get(state.milestoneProgress)?.get(params.workType) ?? [];
  return { all };
};

const publish = ({ state, account, params, body, now }: Publish) => {
  if (account === null) return { error: "unauthorized" as const };
  if (!isAdmin(account)) return { error: "forbidden" as const };
  if (
    !TYPES.has(params.workType) ||
    new Set(body.titlePage).size !== body.titlePage.length ||
    body.sections.some((s) => !visible(s.title) || /\p{Cc}/u.test(s.hint))
  ) {
    return { error: "invalid_input" as const };
  }
  const byType = versions.get(state.milestoneProgress) ?? new Map<string, Version[]>();
  const all = byType.get(params.workType) ?? [];
  if (body.expectedVersion !== all.length) return { error: "conflict" as const };
  const made: Version = {
    version: all.length + 1,
    effectiveFrom: new Date(now).toISOString(),
    titlePage: body.titlePage,
    sections: body.sections,
    citationStyle:
      body.citationStyle === "keep" ? (all.at(-1)?.citationStyle ?? null) : body.citationStyle,
  };
  byType.set(params.workType, [...all, made]);
  versions.set(state.milestoneProgress, byType);
  return { made };
};

export const WORK_TEMPLATE_HANDLERS: Handlers = {
  "institution.work-template.get": (input) => {
    const read = history(input);
    if ("error" in read) return read;
    const all = read.all.map(old);
    return { status: 200, body: { current: all.at(-1) ?? null, versions: all } };
  },
  "institution.work-template.put": (input) => {
    const done = publish({ ...input, body: { ...input.body, citationStyle: "keep" } });
    return "error" in done ? done : { status: 200, body: old(done.made) };
  },
  "institution.work-template-second.get": (input) => {
    const read = history(input);
    if ("error" in read) return read;
    return { status: 200, body: { current: read.all.at(-1) ?? null, versions: read.all } };
  },
  "institution.work-template-second.put": (input) => {
    const done = publish(input);
    return "error" in done ? done : { status: 200, body: done.made };
  },
};

/** The latest version of one work type's template on the fake, for the assignment pin (SRV-V17-TEMPLATE-ASSIGN). */
export function latestWorkTemplate(state: State, workType: string): Version | undefined {
  return versions.get(state.milestoneProgress)?.get(workType)?.at(-1);
}
