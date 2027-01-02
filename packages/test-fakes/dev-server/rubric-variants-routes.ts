// OC-225, OC-226 and OC-309 on the dev fake server: the rubric of an assignment in other
// languages and in plain language. The same rules as migration 20270102260000, over the fake's
// own rubric; a student reads confirmed texts of the latest version only.
import {
  assignmentOf,
  latestRubricDefinition,
  type Criterion,
} from "./assignment-rubric-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

type Variant = {
  language: string;
  plain: boolean;
  criteria: Criterion[];
  revision: number;
  rubricVersion: number;
  confirmedAt: string | null;
};
type Kept = { language: string | null; variants: Variant[] };

// Keyed by the assignments array, which a reset of the state replaces.
const KEPT = new WeakMap<object, Map<string, Kept>>();
function keptOf(state: State, id: string): Kept {
  const all = KEPT.get(state.assignments) ?? new Map<string, Kept>();
  KEPT.set(state.assignments, all);
  const kept = all.get(id) ?? { language: null, variants: [] };
  all.set(id, kept);
  return kept;
}

const MAX_VARIANTS = 20;
const shapeOf = (criteria: readonly Criterion[]): string =>
  JSON.stringify(criteria.map((c) => [c.id, c.levels.map((l) => l.descriptor.trim() === "")]));
const isBlank = (criteria: readonly Criterion[]): boolean =>
  criteria.some((c) => c.title.trim() === "" || c.levels.some((l) => l.label.trim() === ""));
const same = (a: { language: string; plain: boolean }, b: { language: string; plain: boolean }) =>
  a.language === b.language && a.plain === b.plain;

/** The latest texts, without one that the rubric itself is. */
function readOf(state: State, id: string) {
  const { language, variants } = keptOf(state, id);
  return {
    version: latestRubricDefinition(state, id)?.version ?? 0,
    authoritativeLanguage: language,
    variants: variants
      .filter((v) => v.plain || v.language !== language)
      .sort((a, b) =>
        a.language === b.language
          ? Number(a.plain) - Number(b.plain)
          : a.language < b.language
            ? -1
            : 1,
      ),
  };
}

export const RUBRIC_VARIANTS_HANDLERS: Handlers = {
  "teacher.assignment-rubric-variants.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    return { status: 200, body: readOf(state, assignment.id) };
  },
  "teacher.assignment-rubric-language.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    keptOf(state, assignment.id).language = body.language;
    return { status: 200, body: readOf(state, assignment.id) };
  },
  "teacher.assignment-rubric-variant.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    if (isBlank(body.criteria)) return { error: "invalid_input" };
    const kept = keptOf(state, assignment.id);
    const rubric = latestRubricDefinition(state, assignment.id);
    const last = kept.variants.find((v) => same(v, body));
    if (
      rubric === undefined ||
      kept.language === null ||
      rubric.version !== body.rubricVersion ||
      (last?.revision ?? 0) !== body.expectedRevision
    ) {
      return { error: "conflict" };
    }
    if (
      (body.language === kept.language && !body.plain) ||
      shapeOf(body.criteria) !== shapeOf(rubric.criteria) ||
      (last === undefined && kept.variants.length >= MAX_VARIANTS)
    ) {
      return { error: "invalid_input" };
    }
    kept.variants = [
      ...kept.variants.filter((v) => v !== last),
      {
        language: body.language,
        plain: body.plain,
        criteria: body.criteria,
        revision: body.expectedRevision + 1,
        rubricVersion: rubric.version,
        confirmedAt: null,
      },
    ];
    return { status: 200, body: readOf(state, assignment.id) };
  },
  "teacher.assignment-rubric-variant-confirmation.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    const { version, variants } = readOf(state, assignment.id);
    const last = variants.find((v) => same(v, body));
    if (last?.revision !== body.revision || last.rubricVersion !== version) {
      return { error: "conflict" };
    }
    last.confirmedAt ??= new Date().toISOString();
    return { status: 200, body: readOf(state, assignment.id) };
  },
  "student.assignment-rubric-variants.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "student");
    if (assignment === null) return { error: "not_found" };
    const read = readOf(state, assignment.id);
    return {
      status: 200,
      body: {
        ...read,
        variants: read.variants
          .filter((v) => v.confirmedAt !== null && v.rubricVersion === read.version)
          .map(({ language, plain, criteria }) => ({ language, plain, criteria })),
      },
    };
  },
};
