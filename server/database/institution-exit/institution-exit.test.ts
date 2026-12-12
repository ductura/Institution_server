// PRAVO-IZVOZ-USTANOVA: the exit store over a fake withActor with invented
// tokens, ids, rows and times. The SQL side (who may, ZD codes, the guard,
// the reader and its source list) is pgTAP 345-institution-exit.sql.
import { describe, expect, it } from "vitest";

import { createInstitutionExitStore } from "./index.ts";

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

const TOKEN = "izmisljeni-token-operatera";
const EXIT = "1e000000-0000-4000-8000-000000000001";
const FAK = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const OPERATOR = "acc00000-0000-4000-8000-0000000000f1";
const AT = new Date("2026-12-12T09:00:00.000Z");
const SHA = "ab".repeat(32);
const coded = (code: string) => Object.assign(new Error(code), { code });

const row = (over: Record<string, unknown> = {}) => ({
  exitId: EXIT,
  institutionId: FAK,
  writtenRequestRef: "KLASA 7",
  recipientLabel: "Primatelj (test)",
  state: "requested",
  requestedBy: OPERATOR,
  requestedAt: AT,
  startedAt: null,
  finishedAt: null,
  manifestSha256: null,
  failureCode: null,
  ...over,
});

describe("the exit store", () => {
  it("maps a requested exit and sends the three inputs", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [row()] }));
    const result = await createInstitutionExitStore(withActor).request(TOKEN, {
      institutionId: FAK,
      writtenRequestRef: "KLASA 7",
      recipientLabel: "Primatelj (test)",
    });
    expect(result).toEqual({
      status: "ok",
      exit: { ...row(), requestedAt: AT.toISOString() },
    });
    expect(calls[0]!.sql).toContain("app.operator_institution_exit_request($1, $2, $3)");
    expect(calls[0]!.values).toEqual([FAK, "KLASA 7", "Primatelj (test)"]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["42501", "unavailable"],
  ])("turns %s into %s", async (code, status) => {
    const { withActor } = fakeWithActor(() => coded(code));
    expect(await createInstitutionExitStore(withActor).start(TOKEN, EXIT)).toEqual({ status });
  });

  it("sends nothing for an id that is no UUID, a source that is no table name or a page out of range", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [] }));
    const store = createInstitutionExitStore(withActor);
    expect(await store.start(TOKEN, "izlaz")).toEqual({ status: "invalid" });
    expect(await store.rows(TOKEN, EXIT, "institution.course; SELECT 1", null, 10)).toEqual({
      status: "invalid",
    });
    expect(await store.rows(TOKEN, EXIT, "institution.course", null, 1001)).toEqual({
      status: "invalid",
    });
    expect(await store.list(TOKEN, 0)).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });

  it("refuses a row outside its class as unavailable", async () => {
    for (const bad of [
      row({ state: "deleted" }),
      row({ manifestSha256: "AB".repeat(32) }),
      row({ failureCode: "deleted" }),
      row({ requestedAt: "2026-12-12" }),
      row({ exitId: "x" }),
    ]) {
      const { withActor } = fakeWithActor(() => ({ rows: [bad] }));
      expect(await createInstitutionExitStore(withActor).list(TOKEN, 10)).toEqual({
        status: "unavailable",
      });
    }
  });

  it("asks for one exit more than the page and says when more exist", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [row(), row(), row()] }));
    const result = await createInstitutionExitStore(withActor).list(TOKEN, 2);
    expect(calls[0]!.values).toEqual([3]);
    expect(result).toMatchObject({ status: "ok", truncated: true });
    expect((result as { exits: unknown[] }).exits).toHaveLength(2);
  });

  it("refuses a start or a finish whose row is not what was asked", async () => {
    const started = fakeWithActor(() => ({ rows: [row({ state: "requested" })] }));
    expect(await createInstitutionExitStore(started.withActor).start(TOKEN, EXIT)).toEqual({
      status: "unavailable",
    });
    const finished = fakeWithActor(() => ({
      rows: [
        row({ state: "ready", startedAt: AT, finishedAt: AT, manifestSha256: "cd".repeat(32) }),
      ],
    }));
    expect(
      await createInstitutionExitStore(finished.withActor).finish(TOKEN, EXIT, AT.toISOString(), {
        manifestSha256: SHA,
      }),
    ).toEqual({ status: "unavailable" });
    // The row of another run (another start) is not this run's finish.
    const other = fakeWithActor(() => ({
      rows: [
        row({
          state: "ready",
          startedAt: new Date("2026-12-12T09:00:00.001Z"),
          finishedAt: AT,
          manifestSha256: SHA,
        }),
      ],
    }));
    expect(
      await createInstitutionExitStore(other.withActor).finish(TOKEN, EXIT, AT.toISOString(), {
        manifestSha256: SHA,
      }),
    ).toEqual({ status: "unavailable" });
  });

  it("finishes ready with the hash or failed with the code, never both", async () => {
    const { withActor, calls } = fakeWithActor((sql) =>
      sql.includes("finish")
        ? {
            rows: [
              row({ state: "failed", startedAt: AT, finishedAt: AT, failureCode: "read_failed" }),
            ],
          }
        : { rows: [] },
    );
    const store = createInstitutionExitStore(withActor);
    const result = await store.finish(TOKEN, EXIT, AT.toISOString(), {
      failureCode: "read_failed",
    });
    expect(result).toMatchObject({ status: "ok", exit: { state: "failed" } });
    expect(calls[0]!.values).toEqual([EXIT, AT.toISOString(), null, "read_failed"]);
    // A run that names no instant of its start is refused before the database.
    expect(await store.finish(TOKEN, EXIT, "2026-12-12", { failureCode: "read_failed" })).toEqual({
      status: "invalid",
    });
    expect(calls).toHaveLength(1);
  });

  it("gives each row's key for the next page and its JSON as the database wrote it", async () => {
    const json = '{"id": "c1", "name": "Kolegij Č (test)"}';
    const { withActor, calls } = fakeWithActor(() => ({
      rows: [{ key: '["c1", 2]', json }],
    }));
    const result = await createInstitutionExitStore(withActor).rows(
      TOKEN,
      EXIT,
      "institution.course",
      ["c0", 1],
      10,
    );
    expect(result).toEqual({ status: "ok", rows: [{ key: ["c1", 2], json }] });
    expect(calls[0]!.values).toEqual([EXIT, "institution.course", '["c0",1]', 10]);
  });

  it("refuses a page with more rows than asked, a key that is no array or a row that is no object", async () => {
    for (const rows of [
      [
        { key: '["a"]', json: "{}" },
        { key: '["b"]', json: "{}" },
      ],
      [{ key: '"a"', json: "{}" }],
      [{ key: "[", json: "{}" }],
      [{ key: '["a"]', json: "[1]" }],
    ]) {
      const { withActor } = fakeWithActor(() => ({ rows }));
      expect(await createInstitutionExitStore(withActor).rows(TOKEN, EXIT, "a.b", null, 1)).toEqual(
        {
          status: "unavailable",
        },
      );
    }
  });

  it("refuses a source list with a class outside 1..30", async () => {
    const { withActor } = fakeWithActor(() => ({ rows: [{ source: "a.b", dataClass: 31 }] }));
    expect(await createInstitutionExitStore(withActor).sources(TOKEN)).toEqual({
      status: "unavailable",
    });
  });
});
