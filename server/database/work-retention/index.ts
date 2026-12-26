import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

type Source = {
  readonly state: "bound";
  readonly listName: string;
  readonly listMark: string | null;
};
type Retention =
  | { readonly state: "not_submitted" | "not_set" }
  | (Source & {
      readonly kind: "years";
      readonly years: number;
      readonly starts: "created" | "closed" | "not_stated";
    })
  | (Source & { readonly kind: "permanent" | "until_graduation" | "until_academic_year_end" });
type Result =
  | { readonly status: "ok"; readonly retention: Retention }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" };
export type WorkRetention = {
  read(token: string, documentId: string): Promise<Result>;
};

const SQL =
  "SELECT outcome, kind, years, starts, list_name, list_mark FROM app.read_work_retention($1)";

function rule(row: Record<string, unknown>): Retention | null {
  const { outcome, kind, years, starts, list_name: listName, list_mark: listMark } = row;
  if (outcome === "not_set" || outcome === "not_submitted") {
    return [kind, years, starts, listName, listMark].every((value) => value === null)
      ? { state: outcome }
      : null;
  }
  if (
    outcome !== "bound" ||
    typeof listName !== "string" ||
    !(listMark === null || typeof listMark === "string")
  )
    return null;
  const source: Source = { state: "bound", listName, listMark };
  if (kind === "years") {
    if (
      typeof years !== "number" ||
      !Number.isInteger(years) ||
      years < 1 ||
      years > 100 ||
      !(starts === "created" || starts === "closed" || starts === "not_stated")
    )
      return null;
    return { ...source, kind, years, starts };
  }
  if (years !== null || starts !== null) return null;
  if (kind === "permanent" || kind === "until_graduation" || kind === "until_academic_year_end")
    return { ...source, kind };
  return null;
}

export function createWorkRetention(withActor: WithActor): WorkRetention {
  return {
    async read(token, documentId) {
      try {
        return await withWork(withActor, token, documentId, async (tx, { id }): Promise<Result> => {
          const { rows } = await tx.query<Record<string, unknown>>(SQL, [id]);
          if (rows.length === 0) return { status: "not_found" };
          const retention = rows.length === 1 && rows[0] ? rule(rows[0]) : null;
          return retention ? { status: "ok", retention } : { status: "unavailable" };
        });
      } catch (error) {
        return {
          status:
            (error as { code?: unknown } | null)?.code === "ZD401"
              ? "unauthenticated"
              : "unavailable",
        };
      }
    },
  };
}
