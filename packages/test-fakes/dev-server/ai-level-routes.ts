// AI-RAZINE-FAKULTET-RUTE-SRV: the faculty's AI levels on the dev fake server
// (institution.ai-levels.get and .post, institution.ai-level.put and
// institution.ai-level-retire.post). The default template of the three
// policies until an administrator writes; the fake keeps the levels per state.
// The real server's database decides the rest (20261226100000).
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

type Level = {
  key: string;
  nameHr: string;
  nameEn: string;
  descriptionHr: string;
  descriptionEn: string;
  aiPolicy: "prohibited" | "partially_allowed" | "encouraged";
  aiPurposes: string[] | null;
  purposeCatalogVersion: 2;
  lektaAllowed: boolean;
  aiTextWithDeclaration: boolean;
  declarationRequired: boolean;
  template: boolean;
  retiredAt: string | null;
};

const template = (
  key: Level["aiPolicy"],
  nameHr: string,
  nameEn: string,
  descriptionHr: string,
  descriptionEn: string,
  aiTextWithDeclaration: boolean,
): Level => ({
  key,
  nameHr,
  nameEn,
  descriptionHr,
  descriptionEn,
  aiPolicy: key,
  aiPurposes: null,
  purposeCatalogVersion: 2,
  lektaAllowed: true,
  aiTextWithDeclaration,
  declarationRequired: false,
  template: true,
  retiredAt: null,
});

const TEMPLATE: readonly Level[] = [
  template(
    "prohibited",
    "AI pomoć nije dopuštena",
    "AI help is not allowed",
    "U ovom kolegiju AI pomoć pri pisanju nije dopuštena.",
    "AI help with writing is not allowed in this course.",
    false,
  ),
  template(
    "partially_allowed",
    "AI pomoć je djelomično dopuštena",
    "AI help is partly allowed",
    "AI pomoć je dopuštena samo za uporabe koje zadatak navodi.",
    "AI help is allowed only for the uses the assignment lists.",
    false,
  ),
  template(
    "encouraged",
    "AI pomoć se potiče",
    "AI help is encouraged",
    "AI pomoć se potiče uz pravila kolegija i zadatka.",
    "AI help is encouraged within the rules of the course and the assignment.",
    true,
  ),
];

const LEVELS = new WeakMap<State, Level[]>();
const stored = (state: State): Level[] => {
  let levels = LEVELS.get(state);
  if (levels === undefined) {
    levels = TEMPLATE.map((l) => ({ ...l }));
    LEVELS.set(state, levels);
  }
  return levels;
};

export const AI_LEVEL_HANDLERS: Handlers = {
  "institution.ai-levels.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin") && !account.roles.includes("teacher"))
      return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    return { status: 200, body: { levels: LEVELS.get(state) ?? [...TEMPLATE] } };
  },
  "institution.ai-levels.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const levels = stored(state);
    const purposes = body.aiPurposes === null ? null : [...body.aiPurposes].sort();
    const old = levels.find((l) => l.key === body.key);
    if (old !== undefined) {
      const same =
        old.retiredAt === null &&
        JSON.stringify({ ...old, aiPurposes: old.aiPurposes }) ===
          JSON.stringify({ ...old, ...body, aiPurposes: purposes });
      return same ? { status: 200, body: { created: false } } : { error: "conflict" };
    }
    if (levels.length >= 32) return { error: "conflict" };
    levels.push({
      ...body,
      aiPurposes: purposes,
      purposeCatalogVersion: 2,
      template: false,
      retiredAt: null,
    });
    return { status: 200, body: { created: true } };
  },
  "institution.ai-level.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const level = stored(state).find((l) => l.key === params.key);
    if (level === undefined) return { error: "not_found" };
    const changed = (["nameHr", "nameEn", "descriptionHr", "descriptionEn"] as const).some(
      (field) => level[field] !== body[field],
    );
    Object.assign(level, body);
    return { status: 200, body: { changed } };
  },
  "institution.ai-level-retire.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const levels = stored(state);
    const level = levels.find((l) => l.key === params.key);
    if (level === undefined) return { error: "not_found" };
    if (level.retiredAt !== null) return { status: 200, body: { changed: false } };
    if (!levels.some((l) => l !== level && l.retiredAt === null)) return { error: "conflict" };
    level.retiredAt = new Date().toISOString();
    return { status: 200, body: { changed: true } };
  },
};
