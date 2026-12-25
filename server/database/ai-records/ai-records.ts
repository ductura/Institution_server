// FAK-10-SRV, part 2a: what each faculty writes about AI, for the institution's administrator
// (institution.admin_faculty_ai_records, admin_publish_faculty_ai_record and
// admin_check_faculty_ai_record, 20261227550000). Who may, what is a unit of the institution and what
// is a record are the database's; a row outside the expected shape throws.
import type { WithActor } from "../index.ts";

export type AiRecord = {
  readonly version: number;
  /** As the database keeps it, checked there on every write. */
  readonly content: object;
  readonly publishedByName: string | null;
  readonly publishedAt: string;
  readonly checkedByName: string | null;
  readonly checkedAt: string;
};
export type AiRecordUnit = {
  readonly unitId: string;
  readonly name: string;
  /** Null while nobody published one. */
  readonly record: AiRecord | null;
};

type Refusal = { readonly status: "unauthorized" | "forbidden" | "invalid_input" | "conflict" };
export type AiRecordsResult =
  { readonly status: "ok"; readonly units: readonly AiRecordUnit[] } | Refusal;
export type AiRecordChange = { readonly status: "written"; readonly version: number } | Refusal;
export type AiRecordCheck = { readonly status: "written"; readonly checkedAt: string } | Refusal;

const LIST_SQL = `SELECT r.unit_id AS "unitId", r.unit_name AS "name", r.version_no AS "version", r.content,
       r.published_by_name AS "publishedByName", r.published_at AS "publishedAt",
       r.checked_by_name AS "checkedByName", r.checked_at AS "checkedAt"
  FROM institution.admin_faculty_ai_records() WITH ORDINALITY
       AS r(unit_id, unit_name, version_no, content, published_by_name, published_at,
            checked_by_name, checked_at, n) ORDER BY r.n`;
const PUBLISH_SQL =
  'SELECT institution.admin_publish_faculty_ai_record($1::text, $2::integer, $3::jsonb) AS "version"';
const CHECK_SQL =
  'SELECT institution.admin_check_faculty_ai_record($1::text, $2::integer) AS "checkedAt"';

const REFUSALS = new Map<unknown, Refusal>([
  ["ZD401", { status: "unauthorized" }],
  ["ZD403", { status: "forbidden" }],
  ["ZD409", { status: "conflict" }],
  ["ZD422", { status: "invalid_input" }],
]);

async function refusing<T>(work: () => Promise<T>): Promise<T | Refusal> {
  try {
    return await work();
  } catch (error) {
    const code =
      error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
    const refusal = REFUSALS.get(code);
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);
const isVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

function unitOf(row: Record<string, unknown>): AiRecordUnit {
  const { unitId, name, version, content, publishedByName, publishedAt, checkedByName, checkedAt } =
    row;
  if (!isText(unitId) || !isText(name)) throw new Error("unconfirmed AI record");
  if (version === null && content === null && publishedAt === null && checkedAt === null) {
    return { unitId, name, record: null };
  }
  if (
    !isVersion(version) ||
    content === null ||
    typeof content !== "object" ||
    !isTextOrNull(publishedByName) ||
    !(publishedAt instanceof Date) ||
    !isTextOrNull(checkedByName) ||
    !(checkedAt instanceof Date)
  ) {
    throw new Error("unconfirmed AI record");
  }
  return {
    unitId,
    name,
    record: {
      version,
      content,
      publishedByName,
      publishedAt: publishedAt.toISOString(),
      checkedByName,
      checkedAt: checkedAt.toISOString(),
    },
  };
}

export function createAiRecords(withActor: WithActor) {
  return {
    /** Every unit of the caller's institution with the version in force, in the order of the database. */
    list(token: string): Promise<AiRecordsResult> {
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(LIST_SQL);
          return { status: "ok", units: rows.map(unitOf) } as const;
        }),
      );
    },

    /** Publishes the version after `expected`; the version in force when the text is already there. */
    publish(
      token: string,
      unitId: string,
      expected: number,
      content: object,
    ): Promise<AiRecordChange> {
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<{ version: unknown }>(PUBLISH_SQL, [
            unitId,
            expected,
            JSON.stringify(content),
          ]);
          const version = rows[0]?.version;
          if (!isVersion(version)) throw new Error("unconfirmed AI record");
          return { status: "written", version } as const;
        }),
      );
    },

    /** Notes that the version in force was compared with its source. */
    check(token: string, unitId: string, version: number): Promise<AiRecordCheck> {
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<{ checkedAt: unknown }>(CHECK_SQL, [unitId, version]);
          const at = rows[0]?.checkedAt;
          if (!(at instanceof Date)) throw new Error("unconfirmed AI record");
          return { status: "written", checkedAt: at.toISOString() } as const;
        }),
      );
    },
  };
}

export type AiRecords = ReturnType<typeof createAiRecords>;
