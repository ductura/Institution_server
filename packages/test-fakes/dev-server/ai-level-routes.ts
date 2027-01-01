// AI-RAZINE-FAKULTET-RUTE-SRV: the faculty's AI levels on the dev fake server
// (institution.ai-levels.get and .post, institution.ai-level.put and
// institution.ai-level-retire.post). The default template of the three
// policies until an administrator writes; the fake keeps the levels per state.
// A level is checked as the real server's database checks it (20261226100000):
// the texts, and that the policy, the purposes and the AI text agree (422).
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

// As institution.is_plain_label (a name, no line break) and
// institution.is_level_description (line feeds allowed): no control or invisible
// character, at least one visible one. NUL and a lone surrogate (\p{Cs}), which
// the real route refuses before the database, are refused here too.
const REFUSED_NAME =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}\p{Cs}]/u;
const REFUSED_DESCRIPTION =
  /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\p{Cs}]/u;
const VISIBLE =
  /[^\s\u00A0\u034F\u115F\u1160\u1680\u17B4\u17B5\u180B-\u180D\u2000-\u200A\u202F\u205F\u2800\u3000\u3164\uFE00-\uFE0F\uFFA0\u{E0000}-\u{E0FFF}]/u;
type Names = Pick<Level, "nameHr" | "nameEn" | "descriptionHr" | "descriptionEn">;
const textsValid = (l: Names): boolean =>
  [l.nameHr, l.nameEn].every((t) => !REFUSED_NAME.test(t) && VISIBLE.test(t)) &&
  [l.descriptionHr, l.descriptionEn].every((t) => !REFUSED_DESCRIPTION.test(t) && VISIBLE.test(t));

/** The policy, the purposes and the AI text of a level agree, as app.ai_level_create asks. */
const mappingValid = (
  l: Pick<Level, "aiPolicy" | "aiPurposes" | "aiTextWithDeclaration">,
): boolean =>
  l.aiPolicy === "prohibited"
    ? (l.aiPurposes ?? []).length === 0 && !l.aiTextWithDeclaration
    : l.aiPurposes === null ||
      (l.aiPurposes.length > 0 && new Set(l.aiPurposes).size === l.aiPurposes.length);

const LEVELS = new WeakMap<State, Level[]>();
const stored = (state: State): Level[] => {
  let levels = LEVELS.get(state);
  if (levels === undefined) {
    levels = TEMPLATE.map((l) => ({ ...l }));
    LEVELS.set(state, levels);
  }
  return levels;
};

/** R-9: the key and the name a level has now, as the server copies them into a transfer. */
export const namedLevel = (state: State, key: string): Pick<Level, "key" | "nameHr"> | null => {
  const level = (LEVELS.get(state) ?? TEMPLATE).find((l) => l.key === key);
  return level === undefined ? null : { key: level.key, nameHr: level.nameHr };
};

export const AI_LEVEL_HANDLERS: Handlers = {
  "institution.ai-levels.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    if (!account.roles.includes("institution_admin") && !account.roles.includes("teacher"))
      return { error: "forbidden" };
    return { status: 200, body: { levels: LEVELS.get(state) ?? [...TEMPLATE] } };
  },
  "institution.ai-levels.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (!textsValid(body) || !mappingValid(body)) return { error: "invalid_input" };
    const levels = stored(state);
    // A prohibiting level sent with [] is stored with null, as in the database.
    const purposes =
      body.aiPurposes === null || body.aiPolicy === "prohibited"
        ? null
        : [...body.aiPurposes].sort();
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
    if (!textsValid(body)) return { error: "invalid_input" };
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
