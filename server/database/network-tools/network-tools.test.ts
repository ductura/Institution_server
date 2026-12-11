// MI-ALATI-SRV: the trail of the network tools over a fake withActor with
// invented tokens, ids and times. The SQL side (who may, ZD codes, the guard)
// is db/main/tests/328-network-tools.sql.
import { describe, expect, it } from "vitest";

import { createNetworkToolTrail } from "./index.ts";

type Answer = { rows: unknown[] } | Error;

function fakeWithActor(answer: (sql: string) => Answer) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const withActor = (async (_token: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      async query(sql: string, values: unknown[]) {
        calls.push({ sql, values });
        const result = answer(sql);
        if (result instanceof Error) throw result;
        return { ...result, rowCount: result.rows.length };
      },
    })) as never;
  return { withActor, calls };
}

const TOKEN = "izmisljeni-token-inzenjera";
const RUN = "7a110000-0000-4000-8000-000000000001";
const ACTOR = "acc00000-0000-4000-8000-0000000000e1";
const FAK = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const AT = new Date("2026-12-10T09:00:00.000Z");
const coded = (code: string) => Object.assign(new Error(code), { code });

/** OP-PRAVA-ALATI: the caller's role first, then the runs, in one transaction. */
const listAnswer =
  (runs: unknown[], caller: unknown[] = [{ actorRole: "network_engineer" }]) =>
  (sql: string): Answer =>
    sql.includes("app.network_tool_caller()") ? { rows: caller } : { rows: runs };

const row = (over: Record<string, unknown> = {}) => ({
  runId: RUN,
  actorId: ACTOR,
  tool: "cache_clear",
  startedAt: AT,
  finishedAt: AT,
  outcome: "completed",
  resultCount: 4,
  ...over,
});

describe("createNetworkToolTrail", () => {
  it("begins a run and gives its id, time, account and institution", async () => {
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [
        {
          runId: RUN,
          startedAt: AT,
          actorId: ACTOR,
          institutionId: FAK,
          actorRole: "network_engineer",
        },
      ],
    }));
    expect(await createNetworkToolTrail(withActor).begin(TOKEN, "connection_check")).toEqual({
      status: "ok",
      runId: RUN,
      startedAt: "2026-12-10T09:00:00.000Z",
      actorId: ACTOR,
      institutionId: FAK,
      actorRole: "network_engineer",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain("app.network_tool_begin($1)");
    expect(calls[0]!.values).toEqual(["connection_check"]);
  });

  it("maps each refusal of the database and anything else to unavailable", async () => {
    for (const [code, status] of [
      ["ZD401", "unauthenticated"],
      ["ZD403", "forbidden"],
      ["ZD404", "not_found"],
      ["ZD422", "invalid"],
      ["ZD429", "rate_limited"],
      ["57014", "unavailable"],
    ] as const) {
      const { withActor } = fakeWithActor(() => coded(code));
      const trail = createNetworkToolTrail(withActor);
      expect(await trail.begin(TOKEN, "cache_clear")).toEqual({ status });
      expect(await trail.finish(TOKEN, RUN, "completed", 1)).toEqual({ status });
      expect(await trail.list(TOKEN, 100)).toEqual({ status });
    }
  });

  it("refuses invalid input before asking the database", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
    const trail = createNetworkToolTrail(withActor);
    expect(await trail.begin(TOKEN, "stuck_job_restart" as never)).toEqual({ status: "invalid" });
    expect(await trail.finish(TOKEN, "not-a-uuid", "completed", 1)).toEqual({
      status: "invalid",
    });
    expect(await trail.finish(TOKEN, RUN, "done" as never, 1)).toEqual({ status: "invalid" });
    expect(await trail.finish(TOKEN, RUN, "completed", -1)).toEqual({ status: "invalid" });
    expect(await trail.list(TOKEN, 0)).toEqual({ status: "invalid" });
    expect(await trail.list(TOKEN, 101)).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });

  it("lists one more than asked to know whether more exist", async () => {
    const { withActor, calls } = fakeWithActor(
      listAnswer([row(), row({ finishedAt: null, outcome: null, resultCount: null })]),
    );
    const listed = await createNetworkToolTrail(withActor).list(TOKEN, 1);
    expect(calls.map((call) => call.sql)).toEqual([
      'SELECT actor_role AS "actorRole" FROM app.network_tool_caller()',
      expect.stringContaining("FROM app.network_tool_runs($1)"),
    ]);
    expect(calls[1]!.values).toEqual([2]);
    expect(listed).toEqual({
      status: "ok",
      truncated: true,
      actorRole: "network_engineer",
      runs: [
        {
          runId: RUN,
          actorId: ACTOR,
          tool: "cache_clear",
          startedAt: "2026-12-10T09:00:00.000Z",
          finishedAt: "2026-12-10T09:00:00.000Z",
          outcome: "completed",
          resultCount: 4,
        },
      ],
    });
  });

  it("gives unavailable for a row outside its class, never a partial list", async () => {
    for (const bad of [
      row({ tool: "drop_everything" }),
      row({ actorId: "Ana Anić" }),
      row({ outcome: null }),
      row({ finishedAt: null }),
      row({ finishedAt: null, outcome: null, resultCount: 3 }),
      row({ resultCount: 1.5 }),
      row({ startedAt: "2026-12-10" }),
    ]) {
      const { withActor } = fakeWithActor(listAnswer([row(), bad]));
      expect(await createNetworkToolTrail(withActor).list(TOKEN, 100)).toEqual({
        status: "unavailable",
      });
    }
  });

  it("gives the administrator's role, and unavailable for a caller outside the class (OP-PRAVA-ALATI)", async () => {
    const admin = fakeWithActor(listAnswer([], [{ actorRole: "institution_admin" }]));
    expect(await createNetworkToolTrail(admin.withActor).list(TOKEN, 100)).toEqual({
      status: "ok",
      runs: [],
      truncated: false,
      actorRole: "institution_admin",
    });
    for (const caller of [[], [{ actorRole: "teacher" }], [{ actorRole: null }], [{}, {}]]) {
      const { withActor } = fakeWithActor(listAnswer([], caller));
      expect(await createNetworkToolTrail(withActor).list(TOKEN, 100)).toEqual({
        status: "unavailable",
      });
    }
  });

  it("finishes a run once with its outcome and number", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [{ finishedAt: AT }] }));
    expect(await createNetworkToolTrail(withActor).finish(TOKEN, RUN, "failed", null)).toEqual({
      status: "ok",
      finishedAt: "2026-12-10T09:00:00.000Z",
    });
    expect(calls[0]!.values).toEqual([RUN, "failed", null]);
  });
});
