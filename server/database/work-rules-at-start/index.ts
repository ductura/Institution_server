// The faculty rules and the evidence profile a work started under
// (docs/contracts/work-rules-at-start-v1.md, R-155). app.work_rules_at_start
// decides on every request who reads; the reference of the work is resolved
// first and answered back as the caller knows it, so a label holds under
// anonymous grading. No access and an unknown work are one not_found (C-23).
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type WorkRulesAtStart = {
  readonly documentId: string;
  /** null when the faculty had no rule for the kind of work then. */
  readonly rulesVersion: number | null;
  readonly evidenceProfile: "basic" | "extended";
};

export type ReadWorkRulesAtStart = (
  token: string,
  documentRef: string,
) => Promise<
  | ({ readonly status: "ok" } & WorkRulesAtStart)
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" }
>;

const READ = "SELECT faculty_rule_version, evidence_profile FROM app.work_rules_at_start($1)";

function rulesOf(rows: readonly Record<string, unknown>[]) {
  const [row] = rows;
  const version = row?.faculty_rule_version;
  const profile = row?.evidence_profile;
  const known = version === null || (Number.isSafeInteger(version) && (version as number) > 0);
  if (rows.length !== 1 || !known || (profile !== "basic" && profile !== "extended")) {
    throw new Error("Unexpected rules at the start");
  }
  return { rulesVersion: version as number | null, evidenceProfile: profile } as const;
}

export function createWorkRulesAtStart(withActor: WithActor): ReadWorkRulesAtStart {
  return async (token, documentRef) => {
    try {
      return await withWork(withActor, token, documentRef, async (tx, { id, shownId }) => {
        const { rows } = await tx.query<Record<string, unknown>>(READ, [id]);
        return { status: "ok" as const, documentId: shownId, ...rulesOf(rows) };
      });
    } catch (error) {
      const code = error && typeof error === "object" ? Reflect.get(error, "code") : undefined;
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD403") return { status: "not_found" };
      return { status: "unavailable" };
    }
  };
}
