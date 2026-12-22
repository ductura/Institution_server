import type { ActorTransaction, WithActor } from "../../server/database/index.ts";

type Labels = Readonly<Record<string, string>>;

/**
 * A fake withActor whose transactions also answer the statements of the
 * work-ref port, so a test of another port states only its own queries.
 * `labels` maps a label to the real id it names; any other id names itself, as
 * in an assignment that hides nobody. `withheld` says that the caller is not
 * told the names. Every other statement goes to `inner`.
 */
export function withRefs(inner: WithActor, labels: Labels = {}, withheld = false): WithActor {
  const shownOf = new Map(Object.entries(labels).map(([label, id]) => [id, label]));
  const resolve = (ref: string) => pair(labels[ref] ?? ref, ref);
  const show = (id: string) => pair(id, shownOf.get(id) ?? id);

  function answer(sql: string, values: readonly unknown[]): object[] | undefined {
    if (sql.includes("collaboration.resolve_work_ref(q.ref)")) {
      return (values[0] as string[]).map(resolve);
    }
    if (sql.includes("collaboration.resolve_work_ref(")) return [resolve(values[0] as string)];
    if (sql.includes("collaboration.resolve_student_ref(")) return [resolve(values[1] as string)];
    if (sql.includes("FROM collaboration.shown_work_refs($1::text[])")) {
      return (values[0] as string[]).map(show);
    }
    if (sql.includes("FROM collaboration.shown_student_refs($1::uuid, $2::uuid[])")) {
      return (values[1] as string[]).map(show);
    }
    if (sql.includes("collaboration.resolve_submission_ref(")) {
      const shown = values[1] as string;
      return [{ id: labels[shown] ?? shown }];
    }
    if (sql.includes("FROM collaboration.shown_submission_refs($1::uuid, $2::uuid[])")) {
      return (values[1] as string[]).map(show);
    }
    if (sql.includes("collaboration.work_refs_hide($1::uuid) AS withheld")) return [{ withheld }];
    return undefined;
  }

  return (token, run) =>
    inner(token, (tx) =>
      run({
        query: (async (sql: string, values?: readonly unknown[]) => {
          const rows = answer(sql, values ?? []);
          return rows === undefined ? tx.query(sql, values) : { rows, rowCount: rows.length };
        }) as ActorTransaction["query"],
      }),
    );
}

const pair = (id: string, shownId: string) =>
  Object.fromEntries([
    ["id", id],
    ["shown_id", shownId],
  ]);
