// SRV-ED-PROFIL-ALATI (ED-CIJELI B64, Ductus#2063; docs/contracts/profile-tools-v1.md): migration
// 20261221560000. The extra editor tools of an assignment's profile (formula, code, chem).
//
// The teacher of the assignment reads and sets them (institution.profile_tools_setting,
// institution.set_profile_tools); the student of the assignment reads them
// (institution.student_profile_tools). Who may comes from the relation in the database (C-23).
// Refusals are outcomes, never thrown: ZD401 unauthorized, ZD403 not_found (one answer for every
// refusal), ZD422 invalid_input. Anything else, and an answer outside the known tools, is thrown.
import type { WithActor } from "../index.ts";

export const PROFILE_TOOLS = ["formula", "code", "chem"] as const;
export type ProfileTool = (typeof PROFILE_TOOLS)[number];

type Refusal = { readonly status: "unauthorized" | "not_found" | "invalid_input" };

export type ProfileToolsSetting =
  | { readonly status: "read"; readonly tools: ProfileTool[]; readonly changedAt: string | null }
  | Refusal;

export type StudentProfileTools =
  { readonly status: "read"; readonly tools: ProfileTool[] } | Refusal;

export type ProfileToolsPort = {
  /** The tools of the assignment, for its teacher. */
  read(token: string, assignmentId: string): Promise<ProfileToolsSetting>;
  /** The teacher of the assignment sets them; the tools in force again change nothing. */
  set(token: string, assignmentId: string, tools: readonly string[]): Promise<ProfileToolsSetting>;
  /** The tools of the assignment, for its student. */
  readAsStudent(token: string, assignmentId: string): Promise<StudentProfileTools>;
};

const READ_SQL = `SELECT tools, changed_at AS "changedAt"
  FROM institution.profile_tools_setting($1::uuid)`;
const SET_SQL = `SELECT tools, changed_at AS "changedAt"
  FROM institution.set_profile_tools($1::uuid, $2::text[])`;
const STUDENT_SQL = "SELECT tools FROM institution.student_profile_tools($1::uuid)";
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Row = { tools?: unknown; changedAt?: unknown };

const invalid = () => new Error("Invalid profile tools response");

/** Known tools, each once, in the order formula, code, chem; anything else is not an answer. */
function toolsOf(value: unknown): ProfileTool[] {
  if (!Array.isArray(value)) throw invalid();
  const tools = PROFILE_TOOLS.filter((tool) => value.includes(tool));
  if (tools.length !== value.length || tools.some((tool, i) => value[i] !== tool)) throw invalid();
  return tools;
}

function oneRow(rows: readonly Row[]): Row {
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined) throw invalid();
  return row;
}

function settingOf(rows: readonly Row[]): { tools: ProfileTool[]; changedAt: string | null } {
  const row = oneRow(rows);
  const tools = toolsOf(row.tools);
  const at = row.changedAt;
  if (at === null) return { tools, changedAt: null };
  if (!(at instanceof Date) || !Number.isFinite(at.getTime())) throw invalid();
  return { tools, changedAt: at.toISOString() };
}

function refusalOf(error: unknown): Refusal | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid_input" };
  return undefined;
}

async function refused<T>(run: () => Promise<T>): Promise<T | Refusal> {
  try {
    return await run();
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

/** The order the database keeps: known tools, each once; null for anything else. */
function canonical(tools: readonly string[]): ProfileTool[] | null {
  if (!Array.isArray(tools) || new Set(tools).size !== tools.length) return null;
  const known = PROFILE_TOOLS.filter((tool) => tools.includes(tool));
  return known.length === tools.length ? known : null;
}

export function createProfileToolsPort(withActor: WithActor): ProfileToolsPort {
  return {
    async read(token, assignmentId) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      return refused(() =>
        withActor(token, async (tx) => ({
          status: "read" as const,
          ...settingOf((await tx.query<Row>(READ_SQL, [assignmentId])).rows),
        })),
      );
    },
    async set(token, assignmentId, tools) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      const wanted = canonical(tools);
      if (wanted === null) return { status: "invalid_input" };
      return refused(() =>
        withActor(token, async (tx) => {
          const setting = settingOf((await tx.query<Row>(SET_SQL, [assignmentId, wanted])).rows);
          // Confirmed inside the transaction, so another answer rolls the write back.
          if (setting.tools.join(",") !== wanted.join(","))
            throw new Error("Unconfirmed profile tools");
          return { status: "read" as const, ...setting };
        }),
      );
    },
    async readAsStudent(token, assignmentId) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      return refused(() =>
        withActor(token, async (tx) => ({
          status: "read" as const,
          tools: toolsOf(oneRow((await tx.query<Row>(STUDENT_SQL, [assignmentId])).rows).tools),
        })),
      );
    },
  };
}
