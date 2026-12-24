// What each faculty writes about AI, on the dev fake server (FAK-10-SRV, part 2a:
// institution.admin-ai-records.get, admin-ai-record.put and admin-ai-record-check.post). One of the
// three units (course-unit-routes.ts) has a record from the start, the others none. The real rules are
// institution.admin_publish_faculty_ai_record and institution.admin_check_faculty_ai_record
// (20261227550000); the fake keeps the version, the conflict and the words that need a quote.
import { isDeepStrictEqual } from "node:util";

import { unquotedTerms } from "../../../server/institution/index.ts";

import { UNITS } from "./course-unit-routes.ts";
import type { Context, Handlers } from "./server.ts";
import type { State } from "./state.ts";

type Content = Pick<Context<"institution.admin-ai-record.put">["body"], "documents" | "items">;
type Stored = Content & {
  version: number;
  publishedByName: string;
  publishedAt: string;
  checkedByName: string;
  checkedAt: string;
};

export const EXAMPLE_AI_RECORD: Content = {
  documents: [
    {
      name: "Primjer: smjernice o korištenju umjetne inteligencije",
      body: "Fakultetsko vijeće",
      dated: "2026-09-21",
      url: "https://fakultet.example.invalid/smjernice.pdf",
    },
  ],
  items: [
    {
      topic: "level",
      applies: "all",
      force: "required",
      quote: false,
      level: 0,
      heading: "Nije dopušteno",
      text: "Alati umjetne inteligencije ne smiju se koristiti ni u jednom dijelu rada.",
      document: 0,
      place: "t. 3",
    },
    {
      topic: "level",
      applies: "all",
      force: "required",
      quote: false,
      level: 1,
      heading: "Pomoć pri jeziku",
      text: "Dopuštena je provjera pravopisa i stila vlastitog teksta.",
      document: 0,
      place: "t. 3",
    },
    {
      topic: "default",
      applies: "course",
      force: "required",
      quote: false,
      level: 1,
      heading: null,
      text: "Ako nastavnik ne odredi razinu, vrijedi razina 1.",
      document: 0,
      place: "t. 6",
    },
    {
      topic: "declaration",
      applies: "all",
      force: "recommended",
      quote: true,
      level: null,
      heading: null,
      text: "Student na kraju rada navodi naziv alata i svrhu.",
      document: 0,
      place: "t. 8",
    },
  ],
};
const SEEDED: readonly [string, Stored] = [
  "primjer-filozofski",
  {
    version: 1,
    ...EXAMPLE_AI_RECORD,
    publishedByName: "Primjer Administrator",
    publishedAt: "2026-10-05T08:00:00.000Z",
    checkedByName: "Primjer Administrator",
    checkedAt: "2026-10-05T08:00:00.000Z",
  },
];

const RECORDS = new WeakMap<State, Map<string, Stored>>();
function recordsOf(state: State): Map<string, Stored> {
  const kept = RECORDS.get(state) ?? new Map([SEEDED]);
  RECORDS.set(state, kept);
  return kept;
}

export const AI_RECORD_HANDLERS: Handlers = {
  "institution.admin-ai-records.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const records = recordsOf(state);
    return {
      status: 200,
      body: { units: UNITS.map((unit) => ({ ...unit, record: records.get(unit.unitId) ?? null })) },
    };
  },
  "institution.admin-ai-record.put": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const { unitId, expectedVersion, ...content } = body;
    const unquoted = unquotedTerms(content.items);
    if (unquoted.length > 0) return { error: "invalid_input", body: { unquoted } };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (!UNITS.some((unit) => unit.unitId === unitId)) return { error: "invalid_input" };
    const last = recordsOf(state).get(unitId);
    const name = `${account.givenName} ${account.familyName}`;
    const same =
      last !== undefined &&
      isDeepStrictEqual({ documents: last.documents, items: last.items }, content);
    if (same && last.version === expectedVersion + 1 && last.publishedByName === name) {
      return { status: 200, body: { unitId, version: last.version } };
    }
    if ((last?.version ?? 0) !== expectedVersion) return { error: "conflict" };
    if (same) return { status: 200, body: { unitId, version: last.version } };
    const at = now.toISOString();
    const version = expectedVersion + 1;
    recordsOf(state).set(unitId, {
      version,
      ...content,
      publishedByName: name,
      publishedAt: at,
      checkedByName: name,
      checkedAt: at,
    });
    return { status: 200, body: { unitId, version } };
  },
  "institution.admin-ai-record-check.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const { unitId, version } = body;
    if (!UNITS.some((unit) => unit.unitId === unitId)) return { error: "invalid_input" };
    const last = recordsOf(state).get(unitId);
    if (last?.version !== version) return { error: "conflict" };
    const checkedAt = now.toISOString();
    recordsOf(state).set(unitId, {
      ...last,
      checkedByName: `${account.givenName} ${account.familyName}`,
      checkedAt,
    });
    return { status: 200, body: { unitId, version, checkedAt } };
  },
};
