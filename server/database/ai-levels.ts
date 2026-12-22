// AI-RAZINE-FAKULTET-RUTE-SRV: the database port of the faculty's AI levels
// (20261226100000: app.ai_levels, app.ai_level_create, app.ai_level_rename,
// app.ai_level_retire; docs/contracts/ai-levels-v1.md). One withActor
// transaction over one RPC, which decides who may: a teacher or an
// administrator in force reads, only an administrator of the institution
// writes. ZD401 is unauthenticated, ZD403 forbidden, ZD404 not found, ZD409
// conflict, ZD422 invalid; anything else, and a row of an unexpected shape,
// unavailable.
import type { WithActor } from "./with-actor.ts";

export type AiLevel = {
  readonly key: string;
  readonly nameHr: string;
  readonly nameEn: string;
  readonly descriptionHr: string;
  readonly descriptionEn: string;
  readonly aiPolicy: "prohibited" | "partially_allowed" | "encouraged";
  readonly aiPurposes: readonly string[] | null;
  readonly purposeCatalogVersion: 2;
  readonly lektaAllowed: boolean;
  readonly aiTextWithDeclaration: boolean;
  readonly declarationRequired: boolean;
  readonly template: boolean;
  /** ISO time as Date.toISOString writes it, or null while the level is in use. */
  readonly retiredAt: string | null;
};

export type AiLevelInput = {
  readonly key: string;
  readonly nameHr: string;
  readonly nameEn: string;
  readonly descriptionHr: string;
  readonly descriptionEn: string;
  readonly aiPolicy: AiLevel["aiPolicy"];
  readonly aiPurposes: readonly string[] | null;
  readonly lektaAllowed: boolean;
  readonly aiTextWithDeclaration: boolean;
  readonly declarationRequired: boolean;
};

export type AiLevelNames = Pick<
  AiLevelInput,
  "nameHr" | "nameEn" | "descriptionHr" | "descriptionEn"
>;

type Failure = {
  readonly status:
    "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable";
};
export type AiLevelsReadOutcome = { readonly status: "ok"; readonly levels: AiLevel[] } | Failure;
export type AiLevelWriteOutcome = { readonly status: "ok"; readonly done: boolean } | Failure;

export type AiLevels = {
  /** A teacher or an administrator reads the institution's levels, the template until a write. */
  read(token: string): Promise<AiLevelsReadOutcome>;
  /** An administrator adds a level; done is false when the same level is already stored. */
  create(token: string, level: AiLevelInput): Promise<AiLevelWriteOutcome>;
  /** An administrator changes the names; done is false when they held exactly these. */
  rename(token: string, key: string, names: AiLevelNames): Promise<AiLevelWriteOutcome>;
  /** An administrator retires a level; done is false when it was already retired. */
  retire(token: string, key: string): Promise<AiLevelWriteOutcome>;
};

export const AI_LEVELS_SQL = {
  read: "SELECT app.ai_levels() AS levels",
  create:
    "SELECT app.ai_level_create($1, $2, $3, $4, $5, $6, $7::text[], $8::boolean, $9::boolean, $10::boolean) AS done",
  rename: "SELECT app.ai_level_rename($1, $2, $3, $4, $5) AS done",
  retire: "SELECT app.ai_level_retire($1) AS done",
} as const;

class Malformed extends Error {}

const CODES: ReadonlyMap<string, Failure["status"]> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function failureOf(thrown: unknown): Failure {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  let code: unknown;
  try {
    code = thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    code = undefined;
  }
  return { status: (typeof code === "string" && CODES.get(code)) || "unavailable" };
}

const POLICIES = new Set(["prohibited", "partially_allowed", "encouraged"]);
const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** One level from the RPC's JSON; Malformed for anything else. */
function levelOf(raw: unknown): AiLevel {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Malformed();
  const r = raw as Record<string, unknown>;
  const purposes = r.aiPurposes;
  const retired = r.retiredAt;
  if (
    !isText(r.key) ||
    !isText(r.nameHr) ||
    !isText(r.nameEn) ||
    !isText(r.descriptionHr) ||
    !isText(r.descriptionEn) ||
    typeof r.aiPolicy !== "string" ||
    !POLICIES.has(r.aiPolicy) ||
    !(purposes === null || (Array.isArray(purposes) && purposes.every(isText))) ||
    r.purposeCatalogVersion !== 2 ||
    typeof r.lektaAllowed !== "boolean" ||
    typeof r.aiTextWithDeclaration !== "boolean" ||
    typeof r.declarationRequired !== "boolean" ||
    typeof r.template !== "boolean" ||
    !(retired === null || typeof retired === "string")
  ) {
    throw new Malformed();
  }
  let retiredAt: string | null = null;
  if (typeof retired === "string") {
    const time = new Date(retired);
    if (Number.isNaN(time.getTime())) throw new Malformed();
    retiredAt = time.toISOString();
  }
  return {
    key: r.key,
    nameHr: r.nameHr,
    nameEn: r.nameEn,
    descriptionHr: r.descriptionHr,
    descriptionEn: r.descriptionEn,
    aiPolicy: r.aiPolicy as AiLevel["aiPolicy"],
    aiPurposes: purposes === null ? null : [...(purposes as string[])],
    purposeCatalogVersion: 2,
    lektaAllowed: r.lektaAllowed,
    aiTextWithDeclaration: r.aiTextWithDeclaration,
    declarationRequired: r.declarationRequired,
    template: r.template,
    retiredAt,
  };
}

async function one(
  withActor: WithActor,
  token: string,
  text: string,
  values: readonly unknown[],
  column: string,
): Promise<unknown> {
  return withActor(token, async (tx) => {
    const rows = (await tx.query<Record<string, unknown>>(text, [...values])).rows;
    if (rows.length !== 1) throw new Malformed();
    return rows[0]?.[column];
  });
}

async function write(
  withActor: WithActor,
  token: string,
  text: string,
  values: readonly unknown[],
): Promise<AiLevelWriteOutcome> {
  try {
    const done = await one(withActor, token, text, values, "done");
    if (typeof done !== "boolean") throw new Malformed();
    return { status: "ok", done };
  } catch (thrown) {
    return failureOf(thrown);
  }
}

export function createAiLevels(withActor: WithActor): AiLevels {
  return {
    async read(token) {
      try {
        const raw = await one(withActor, token, AI_LEVELS_SQL.read, [], "levels");
        if (!Array.isArray(raw) || raw.length === 0) throw new Malformed();
        return { status: "ok", levels: raw.map(levelOf) };
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    create(token, l) {
      return write(withActor, token, AI_LEVELS_SQL.create, [
        l.key,
        l.nameHr,
        l.nameEn,
        l.descriptionHr,
        l.descriptionEn,
        l.aiPolicy,
        l.aiPurposes === null ? null : [...l.aiPurposes],
        l.lektaAllowed,
        l.aiTextWithDeclaration,
        l.declarationRequired,
      ]);
    },
    rename(token, key, n) {
      return write(withActor, token, AI_LEVELS_SQL.rename, [
        key,
        n.nameHr,
        n.nameEn,
        n.descriptionHr,
        n.descriptionEn,
      ]);
    },
    retire(token, key) {
      return write(withActor, token, AI_LEVELS_SQL.retire, [key]);
    },
  };
}
