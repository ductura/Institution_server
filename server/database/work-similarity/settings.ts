// PODUDARNOST-POSTAVKE-SRV (D-260): how the share of the similarity check is counted for one course
// assignment (20261229320000). The teacher of the course reads and sets it by the assignment; the owner
// and the readers of a work read it by the work. The database decides who may; the answer is a closed
// status, never a database message.
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

const oneOf = <const V extends readonly (string | number)[]>(values: V) =>
  Type.Union(values.map((value) => Type.Literal(value as V[number])));
const Counting = {
  categories: Type.Array(
    oneOf(["correctly-cited", "cited-without-quotes", "uncited", "own-earlier"]),
    { minItems: 1, maxItems: 4, uniqueItems: true },
  ),
  minWords: oneOf([8, 10, 15, 20, 30]),
  minSource: oneOf([0, 0.5, 1, 2, 5]),
  without: Type.Union([oneOf(["paper", "web"]), Type.Null()]),
};
const Settings = Type.Object(
  { ...Counting, setAt: Type.String() },
  { additionalProperties: false },
);
type Settings = Static<typeof Settings>;
type SettingsInput = Omit<Settings, "setAt"> & { readonly own: boolean };

export type SimilaritySettingsOutcome =
  | { readonly status: "ok"; readonly settings: Settings | null }
  | { readonly status: "unauthenticated" | "not_found" | "invalid" };

export type SimilaritySettingsStore = {
  read(token: string, assignmentId: string): Promise<SimilaritySettingsOutcome>;
  /** own false removes them. */
  set(
    token: string,
    assignmentId: string,
    settings: SettingsInput,
  ): Promise<SimilaritySettingsOutcome>;
  ofWork(token: string, documentId: string): Promise<SimilaritySettingsOutcome>;
};

const COLUMNS =
  'categories, min_words AS "minWords", min_source::float8 AS "minSource", without_source AS "without", set_at AS "setAt"';
const SQL = {
  read: `SELECT ${COLUMNS} FROM app.assignment_similarity_settings($1::uuid)`,
  set: `SELECT ${COLUMNS} FROM app.set_assignment_similarity_settings($1::uuid, $2::text[], $3::integer, $4::numeric, $5)`,
  ofWork: `SELECT ${COLUMNS} FROM app.work_similarity_settings($1)`,
} as const;

const REFUSALS = new Map<unknown, "unauthenticated" | "not_found" | "invalid">([
  ["ZD401", "unauthenticated"],
  ["ZD403", "not_found"],
  ["ZD404", "not_found"],
  ["ZD422", "invalid"],
]);

/** Throws for anything that is not one of the refusals, so the route reports it. */
function refusalOf(thrown: unknown): SimilaritySettingsOutcome {
  const code = thrown instanceof Error && "code" in thrown ? thrown.code : undefined;
  const status = REFUSALS.get(code);
  if (status === undefined) throw thrown;
  return { status };
}

async function settingsOf(
  tx: ActorTransaction,
  sql: string,
  params: unknown[],
): Promise<SimilaritySettingsOutcome> {
  const { rows } = await tx.query<Record<string, unknown>>(sql, params);
  if (rows.length === 0) return { status: "ok", settings: null };
  const setAt = rows[0]!["setAt"];
  const settings = { ...rows[0]!, setAt: setAt instanceof Date ? setAt.toISOString() : null };
  if (rows.length !== 1 || !Value.Check(Settings, settings)) {
    throw new Error("similarity: the settings are not as agreed");
  }
  return { status: "ok", settings };
}

export function createSimilaritySettings(withActor: WithActor): SimilaritySettingsStore {
  const run = (token: string, sql: string, params: unknown[]) =>
    withActor(token, (tx: ActorTransaction) => settingsOf(tx, sql, params)).catch(refusalOf);
  return {
    read: (token, assignmentId) => run(token, SQL.read, [assignmentId]),
    set: (token, assignmentId, s) =>
      run(token, SQL.set, [
        assignmentId,
        s.own ? s.categories : null,
        s.minWords,
        s.minSource,
        s.without,
      ]),
    ofWork: (token, documentId) =>
      withWork(withActor, token, documentId, (tx, { id }) =>
        settingsOf(tx, SQL.ofWork, [id]),
      ).catch(refusalOf),
  };
}
