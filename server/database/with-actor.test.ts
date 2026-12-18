import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";

import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createAddinLinkStore } from "./addin-link/index.ts";
import {
  type ActorTransaction,
  createWithActor,
  ENTER_TIMEOUT_MS,
  leadingKeyword,
} from "./with-actor.ts";

const TOKEN = "t".repeat(43);
const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const TOKEN_HASH = sha256Hex(TOKEN);
// The entry and exit statements, told apart by how they begin.
const ENTER = "SELECT pg_catalog.set_config('app.session_token'";
const EXIT = "SELECT checks.same_tx";

type Reply = { command?: string; rows?: Record<string, unknown>[]; rowCount?: number };
type Sent = { text: string; values?: unknown[] | undefined; queryMode?: string };
type Batch = {
  steps: readonly { text: string; values?: readonly string[] }[];
  handleRowDescription(message: { fields: { name: string }[] }): void;
  handleDataRow(message: { fields: (string | null)[] }): void;
  handleCommandComplete(message: { text: string }): void;
  handleError(error: Error): void;
  handleReadyForQuery(): void;
};

// The text form PostgreSQL sends a value in.
const asText = (value: unknown) =>
  value === null || value === undefined
    ? null
    : value === true
      ? "t"
      : value === false
        ? "f"
        : String(value);

/**
 * Records what withActor sends; `replies` overrides an answer by statement
 * prefix. A batch is one round trip: its statements run in order and the
 * first error skips the rest, as PostgreSQL does up to the Sync. `guard`
 * plays the exit statement's own refusal (a division by zero when a check is
 * not true), which the database tests prove on PostgreSQL.
 */
function fakePool(replies: Record<string, Reply | Error> = {}, { guard = true } = {}) {
  const sent: Sent[] = [];
  const trips: string[][] = [];
  const released: unknown[] = [];
  const answer = (text: string, values: readonly unknown[] | undefined, queryMode?: string) => {
    sent.push({
      text: text.trim(),
      values: values === undefined ? undefined : [...values],
      ...(queryMode ? { queryMode } : {}),
    });
    const key = Object.keys(replies).find((prefix) => text.trim().startsWith(prefix));
    const reply = key === undefined ? undefined : replies[key];
    if (reply instanceof Error) throw reply;
    if (reply) return { rows: [], rowCount: 0, ...reply };
    if (text.includes("app.with_actor_tx")) {
      return { rows: [{ token_set: true, same_tx: true, app_role: true }], rowCount: 1 };
    }
    return { command: text.trim().split(/\s/)[0]!, rows: [{ answer: 1 }], rowCount: 1 };
  };
  const client = {
    query(
      statement: string | Batch | { text: string; values?: unknown[]; queryMode?: string },
      params?: unknown[],
    ) {
      if (typeof statement === "object" && "steps" in statement) {
        trips.push(statement.steps.map((step) => step.text.trim().split(/\s/)[0]!));
        queueMicrotask(() => {
          for (const step of statement.steps) {
            let reply: Reply;
            try {
              reply = answer(step.text, step.values);
              const row = reply.rows?.[0];
              if (
                guard &&
                step.text.includes("int4div") &&
                !(row?.same_tx === true && row?.app_role === true)
              ) {
                throw Object.assign(new Error("division by zero"), { code: "22012" });
              }
            } catch (error) {
              statement.handleError(error as Error);
              return;
            }
            const rows = reply.rows ?? [];
            const names = Object.keys(rows[0] ?? {});
            if (rows.length > 0)
              statement.handleRowDescription({ fields: names.map((name) => ({ name })) });
            for (const row of rows)
              statement.handleDataRow({ fields: names.map((name) => asText(row[name])) });
            statement.handleCommandComplete({
              text: reply.command ?? step.text.trim().split(/\s/)[0]!,
            });
          }
          statement.handleReadyForQuery();
        });
        return statement;
      }
      const { text, values, queryMode } =
        typeof statement === "string"
          ? { text: statement, values: params, queryMode: undefined }
          : statement;
      trips.push([text.trim().split(/\s/)[0]!]);
      return Promise.resolve().then(() => answer(text, values, queryMode));
    },
    release: (error?: unknown) => void released.push(error),
    listeners: new Set<(error: Error) => void>(),
    on(_event: "error", listener: (error: Error) => void) {
      client.listeners.add(listener);
    },
    removeListener(_event: "error", listener: (error: Error) => void) {
      client.listeners.delete(listener);
    },
  };
  const pool = { connect: async () => client } as unknown as Pool;
  return {
    withActor: createWithActor(pool),
    client,
    sent,
    released,
    /** The first word of every statement that ran, in order. */
    statements: () => sent.map((q) => q.text.split(/\s/)[0]),
    /** The first word of every statement sent, one list per round trip. */
    trips: () => trips,
  };
}

describe("withActor", () => {
  it("rolls back a replacement add-in link before reporting not_found", async () => {
    const assignment = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b";
    const original = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c01";
    const replacement = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c02";
    const at = new Date("2026-12-08T20:00:00.000Z");
    const db = fakePool({
      "SELECT link_id": {
        rows: [
          {
            linkId: replacement,
            state: "revoked",
            source: null,
            createdAt: at,
            pairedAt: null,
            codeExpiresAt: at,
            revokedAt: at,
          },
        ],
        rowCount: 1,
      },
    });
    const store = createAddinLinkStore(db.withActor);
    expect(await store.revoke(TOKEN, assignment, original)).toEqual({ status: "not_found" });
    expect(db.sent[4]?.text).toContain("app.addin_link_revoke");
    expect(db.statements().slice(5)).toEqual(["ROLLBACK", "DISCARD"]);
    expect(db.statements()).not.toContain("COMMIT");
    expect(await store.revoke(TOKEN, assignment, replacement)).toMatchObject({ status: "ok" });
    expect(db.statements().slice(-2)).toEqual(["COMMIT", "DISCARD"]);
  });

  it("sets the token transaction-locally, runs fn and commits", async () => {
    const db = fakePool();
    const value = await db.withActor(TOKEN, async (tx) => (await tx.query("SELECT 1", [7])).rows);

    expect(value).toEqual([{ answer: 1 }]);
    expect(db.statements()).toEqual([
      "BEGIN",
      "SELECT",
      "SET",
      "SELECT",
      "SELECT",
      "SELECT",
      "COMMIT",
      "DISCARD",
    ]);
    // SRV-WITHACTOR-PUTOVANJA: the entry is one round trip, fn's statement
    // one, and the exit check, COMMIT and reset one.
    expect(db.trips()).toEqual([
      ["BEGIN", "SELECT", "SET", "SELECT"],
      ["SELECT"],
      ["SELECT", "COMMIT", "DISCARD"],
    ]);
    // F-018: the exit check must read the catalogue afresh, whatever the
    // connection's default isolation.
    expect(db.sent[0]).toEqual({ text: "BEGIN ISOLATION LEVEL READ COMMITTED", values: undefined });
    // SRV-WITHACTOR-LOG: the raw token is never sent; the key is its SHA-256.
    expect(db.sent[3]!.text).toContain("set_config('app.session_token', '', true)");
    expect(db.sent[3]!.text).toContain("set_config('app.session_token_hash', $1, true)");
    expect(db.sent[3]!.text).toContain("set_config('app.with_actor_tx', $2, true)");
    expect(db.sent[3]!.values?.[0]).toEqual(TOKEN_HASH);
    expect(db.sent[4]).toEqual({ text: "SELECT 1", values: [7], queryMode: "extended" });
    // The exit check compares the marker that the entry set, and the key only
    // by its own SHA-256.
    expect(db.sent[5]!.text).toContain("current_setting('app.with_actor_tx', true)");
    expect(db.sent[5]!.values).toEqual([db.sent[3]!.values?.[1], sha256Hex(TOKEN_HASH)]);
    expect(db.sent[6]!.text).toBe("COMMIT");
    expect(db.sent[7]!.text).toBe("DISCARD ALL");
    expect(db.released).toEqual([undefined]);
  });

  it("never sends the token, in statement text or as a value", async () => {
    const db = fakePool();
    await db.withActor(TOKEN, async (tx) => tx.query("SELECT 1"));
    expect(db.sent.some((q) => q.text.includes(TOKEN))).toBe(false);
    expect(db.sent.some((q) => (q.values ?? []).some((v) => String(v).includes(TOKEN)))).toBe(
      false,
    );
  });

  it("sends the key only in the entry statement, under the entry timeout", async () => {
    const db = fakePool();
    await db.withActor(TOKEN, async (tx) => tx.query("SELECT 1"));
    const carrying = db.sent.filter(
      (q) =>
        q.text.includes(TOKEN_HASH) || (q.values ?? []).some((v) => String(v).includes(TOKEN_HASH)),
    );
    expect(carrying).toEqual([db.sent[3]]);
    // After BEGIN the entry trip saves the timeout in force and sets the entry
    // timeout; the entry statement, last in the trip, gives the saved one back
    // for fn. PostgreSQL starts each statement's timeout afresh, also between
    // statements of one round trip, so the entry runs under ENTER_TIMEOUT_MS.
    expect(db.trips()[0]).toEqual(["BEGIN", "SELECT", "SET", "SELECT"]);
    expect(db.sent[1]!.text).toBe(
      "SELECT pg_catalog.set_config('app.with_actor_timeout', pg_catalog.current_setting('statement_timeout'), true)",
    );
    expect(db.sent[2]!.text).toBe(`SET LOCAL statement_timeout = ${ENTER_TIMEOUT_MS}`);
    expect(db.sent[3]!.text).toContain("set_config('statement_timeout',");
    expect(db.sent[3]!.text).toContain("current_setting('app.with_actor_timeout')");
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["empty", ""],
    ["too short", "t".repeat(42)],
    ["too long", "t".repeat(44)],
    ["trailing space", `${"t".repeat(42)} `],
    ["NUL byte", `${"t".repeat(42)}\u0000`],
    ["a non-string", 12345 as unknown as string],
  ])("treats %s as anonymous and does not send it", async (_name, token) => {
    const db = fakePool();
    await db.withActor(token, async () => undefined);
    expect(db.sent[3]!.values?.[0]).toEqual("");
    // fn runs no statement, so the exit check comes right after the entry.
    expect(db.sent[4]!.values?.[1]).toEqual(sha256Hex(""));
  });

  it("rolls back and rethrows when fn fails", async () => {
    const db = fakePool();
    const failure = new Error("fn failed");
    await expect(db.withActor(TOKEN, async () => Promise.reject(failure))).rejects.toBe(failure);
    expect(db.statements()).toEqual(["BEGIN", "SELECT", "SET", "SELECT", "ROLLBACK", "DISCARD"]);
    // ROLLBACK and the reset go in one round trip.
    expect(db.trips()).toEqual([
      ["BEGIN", "SELECT", "SET", "SELECT"],
      ["ROLLBACK", "DISCARD"],
    ]);
    expect(db.released).toEqual([undefined]);
  });

  it.each([
    ["a role outside ductus_app", [{ token_set: true, app_role: false }]],
    ["an unknown role", [{ token_set: true, app_role: null }]],
    ["no answer", []],
  ])("refuses %s before fn runs", async (_name, rows) => {
    const db = fakePool({ [ENTER]: { rows } });
    const fn = vi.fn(async () => "ran");
    await expect(db.withActor(TOKEN, fn)).rejects.toThrow("not a ductus_app login");
    expect(fn).not.toHaveBeenCalled();
    expect(db.statements()).toEqual(["BEGIN", "SELECT", "SET", "SELECT", "ROLLBACK"]);
    // A connection that failed the lock is closed, not pooled for the next call.
    expect(db.released).toEqual([expect.any(Error)]);
  });

  it.each([
    ["the transaction ended or the token changed inside fn", { same_tx: false, app_role: true }],
    ["the marker is unreadable", { same_tx: null, app_role: true }],
    ["fn changed role", { same_tx: true, app_role: false }],
  ])("does not commit and closes the connection when %s", async (_name, row) => {
    const db = fakePool({ [EXIT]: { rows: [row] } });
    await expect(db.withActor(TOKEN, async () => "saved")).rejects.toThrow("changed inside fn");
    // The exit statement itself fails, so the COMMIT and the reset sent in
    // the same round trip never run.
    expect(db.trips()[1]).toEqual(["SELECT", "COMMIT", "DISCARD"]);
    expect(db.statements()).toEqual(["BEGIN", "SELECT", "SET", "SELECT", "SELECT", "ROLLBACK"]);
    expect(db.released).toEqual([expect.any(Error)]);
  });

  it("refuses also when the exit statement answers a failed check without failing", async () => {
    // Should the database not refuse the COMMIT itself, the answer still
    // decides: nothing is returned and the connection is closed.
    const db = fakePool(
      { [EXIT]: { rows: [{ same_tx: true, app_role: false }] } },
      { guard: false },
    );
    await expect(db.withActor(TOKEN, async () => "saved")).rejects.toThrow("changed inside fn");
    expect(db.released).toEqual([expect.any(Error)]);
  });

  it("does not take a failed exit statement of another kind for a refusal", async () => {
    const lost = new Error("Connection terminated unexpectedly");
    const db = fakePool({ [EXIT]: lost });
    await expect(db.withActor(TOKEN, async () => "saved")).rejects.toBe(lost);
    expect(db.statements()).not.toContain("COMMIT");
  });

  it.each([
    "COMMIT",
    "commit",
    "End",
    "ROLLBACK",
    "abort",
    "BEGIN",
    "start transaction",
    "SAVEPOINT a",
    "release savepoint a",
    "PREPARE TRANSACTION 'x'",
    "prepare q AS SELECT 1",
    "SET app.session_token = 'x'",
    "set local role ductus_auth",
    "SET SESSION AUTHORIZATION DEFAULT",
    "RESET ROLE",
    "reset all",
    "DISCARD ALL",
    "LISTEN channel",
    "DO $$ BEGIN END $$",
    "-- SELECT\nCOMMIT",
    "-- SELECT\rCOMMIT;\nSELECT 1",
    "/* SELECT */ COMMIT; SELECT 1",
    "/* /* SELECT */ */COMMIT",
    "/* unterminated SELECT",
    "-- SELECT",
    "((\n\tcommit",
    "",
    "   ",
    "\u00a0SELECT 1",
  ])("refuses %j before it reaches the database", async (text) => {
    const db = fakePool();
    const statement = text;
    await expect(db.withActor(TOKEN, (tx) => tx.query(statement))).rejects.toThrow(
      "not allowed in a withActor transaction",
    );
    expect(db.statements()).toEqual(["BEGIN", "SELECT", "SET", "SELECT", "ROLLBACK", "DISCARD"]);
  });

  it.each([
    ["SELECT 1", "SELECT"],
    ["  with x AS (SELECT 1) SELECT * FROM x", "WITH"],
    ["-- note\n/* a /* b */ c */ insert INTO t VALUES (1)", "INSERT"],
    ["(SELECT 1) UNION (SELECT 2)", "SELECT"],
    ["update t SET a = 1", "UPDATE"],
    ["DELETE FROM t", "DELETE"],
    ["CALL p()", "CALL"],
  ])("reads the first keyword of %j", async (text, keyword) => {
    const statement = text;
    expect(leadingKeyword(statement)).toBe(keyword);
    const db = fakePool();
    await db.withActor(TOKEN, (tx) => tx.query(statement));
    expect(db.sent[4]).toMatchObject({ text: statement.trim(), queryMode: "extended" });
  });

  it("refuses a nested call and leaves the outer transaction to fail on its own terms", async () => {
    const db = fakePool();
    const inner = vi.fn(async () => "inner");
    await expect(db.withActor(TOKEN, async () => db.withActor(TOKEN, inner))).rejects.toThrow(
      "nested call",
    );
    expect(inner).not.toHaveBeenCalled();
    expect(db.statements()).toEqual(["BEGIN", "SELECT", "SET", "SELECT", "ROLLBACK", "DISCARD"]);
    // Calls side by side are not nested.
    await expect(
      Promise.all([db.withActor(TOKEN, async () => 1), db.withActor(null, async () => 2)]),
    ).resolves.toEqual([1, 2]);
  });

  it("refuses a nested call on another pool too, which would commit apart from the outer one", async () => {
    const outer = fakePool();
    const other = fakePool();
    const inner = vi.fn(async () => "inner");
    await expect(outer.withActor(TOKEN, async () => other.withActor(TOKEN, inner))).rejects.toThrow(
      "nested call",
    );
    expect(inner).not.toHaveBeenCalled();
    expect(other.sent).toEqual([]);
  });

  it.each([
    ["committed", async () => "outer"],
    ["failed", async () => Promise.reject(new Error("outer failed"))],
  ])("lets a call that fn left behind run once the outer call has %s", async (_ending, outcome) => {
    // F-022: the store follows every continuation made inside fn, so a later
    // write scheduled there (a fire-and-forget audit row) would otherwise be
    // refused as nested long after the outer transaction ended.
    const db = fakePool();
    let start!: () => void;
    const started = new Promise<void>((resolve) => (start = resolve));
    let later: Promise<number> | undefined;
    await db
      .withActor(TOKEN, async () => {
        later = started.then(() => db.withActor(TOKEN, async () => 2));
        return outcome();
      })
      .catch(() => undefined);
    start();
    await expect(later).resolves.toBe(2);
    // The later call is a transaction of its own, after the outer one ended.
    expect(db.trips().slice(-2)).toEqual([
      ["BEGIN", "SELECT", "SET", "SELECT"],
      ["SELECT", "COMMIT", "DISCARD"],
    ]);
    expect(db.released).toHaveLength(2);
  });

  it("fails without committing when fn swallowed an error that aborted the transaction", async () => {
    const aborted = Object.assign(new Error("current transaction is aborted"), { code: "25P02" });
    const db = fakePool({ [EXIT]: aborted });
    await expect(db.withActor(TOKEN, async () => "saved")).rejects.toThrow("rolled back");
    expect(db.statements()).toEqual([
      "BEGIN",
      "SELECT",
      "SET",
      "SELECT",
      "SELECT",
      "ROLLBACK",
      "DISCARD",
    ]);
    expect(db.released).toEqual([undefined]);
  });

  it("closes a connection that dropped inside fn and stops listening to it", async () => {
    const db = fakePool();
    const dropped = new Error("Connection terminated unexpectedly");
    await db.withActor(TOKEN, async () => {
      expect(db.client.listeners.size).toBe(1);
      for (const listener of db.client.listeners) listener(dropped);
    });
    expect(db.released).toEqual([dropped]);
    expect(db.client.listeners.size).toBe(0);
  });

  it("closes a connection it cannot reset and keeps the committed result", async () => {
    const resetFailure = new Error("connection lost");
    const db = fakePool({ DISCARD: resetFailure });
    await expect(db.withActor(TOKEN, async () => "saved")).resolves.toBe("saved");
    expect(db.statements()).toEqual([
      "BEGIN",
      "SELECT",
      "SET",
      "SELECT",
      "SELECT",
      "COMMIT",
      "DISCARD",
    ]);
    expect(db.released).toEqual([resetFailure]);

    const failure = new Error("fn failed");
    const failed = fakePool({ DISCARD: resetFailure });
    await expect(failed.withActor(TOKEN, async () => Promise.reject(failure))).rejects.toBe(
      failure,
    );
    expect(failed.released).toEqual([resetFailure]);
  });

  it("does not reset a connection that is closed anyway", async () => {
    const db = fakePool({ [ENTER]: { rows: [{ token_set: true, app_role: false }] } });
    await expect(db.withActor(TOKEN, async () => "ran")).rejects.toThrow("not a ductus_app login");
    expect(db.statements()).not.toContain("DISCARD");
  });

  it("fails when COMMIT answers ROLLBACK (aborted transaction)", async () => {
    const db = fakePool({ COMMIT: { command: "ROLLBACK" } });
    await expect(db.withActor(TOKEN, async () => "saved")).rejects.toThrow("rolled back");
    // The reset already ran after it in the same round trip.
    expect(db.trips()).toHaveLength(2);
    expect(db.released).toEqual([undefined]);
  });

  it("fails without returning when COMMIT fails, and resets the connection", async () => {
    // A deferred constraint fails at COMMIT; the reset behind it never runs.
    const deferred = Object.assign(new Error("duplicate key value"), { code: "23505" });
    const db = fakePool({ COMMIT: deferred });
    await expect(db.withActor(TOKEN, async () => "saved")).rejects.toBe(deferred);
    expect(db.trips()).toEqual([
      ["BEGIN", "SELECT", "SET", "SELECT"],
      ["SELECT", "COMMIT", "DISCARD"],
      ["ROLLBACK", "DISCARD"],
    ]);
    expect(db.statements().slice(-3)).toEqual(["COMMIT", "ROLLBACK", "DISCARD"]);
    expect(db.statements().filter((word) => word === "DISCARD")).toHaveLength(1);
    expect(db.released).toEqual([undefined]);
  });

  it.each([
    ["no statement", 0, 2],
    ["one statement (a student's assignment list)", 1, 3],
    ["six statements (opening the evidence)", 6, 8],
  ])("takes two round trips besides fn's own, for %s", async (_name, statements, trips) => {
    // SRV-WITHACTOR-PUTOVANJA (NAC-F3-1000 3): BEGIN, the entry, the exit
    // check, COMMIT and DISCARD ALL took five round trips of their own.
    const db = fakePool();
    await db.withActor(TOKEN, async (tx) => {
      for (let i = 0; i < statements; i += 1) await tx.query("SELECT 1");
    });
    expect(db.trips()).toHaveLength(trips);
    expect(db.released).toEqual([undefined]);
  });

  it("does not return a connection whose rollback failed to the pool", async () => {
    const rollbackFailure = new Error("connection lost");
    const db = fakePool({ ROLLBACK: rollbackFailure });
    const failure = new Error("fn failed");
    await expect(db.withActor(TOKEN, async () => Promise.reject(failure))).rejects.toBe(failure);
    expect(db.released).toEqual([rollbackFailure]);
    // The reset behind the failed ROLLBACK never runs.
    expect(db.statements()).not.toContain("DISCARD");
  });

  it("refuses a handle that outlived its transaction", async () => {
    const db = fakePool();
    let leaked: ActorTransaction | undefined;
    await db.withActor(TOKEN, async (tx) => void (leaked = tx));
    const before = db.sent.length;
    await expect(leaked?.query("SELECT 1")).rejects.toThrow("transaction has ended");
    expect(db.sent).toHaveLength(before);
  });
});

describe("withActor from the environment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("stays closed without APP_DATABASE_URL", async () => {
    vi.stubEnv("APP_DATABASE_URL", "");
    const { withActor } = await import("./index.ts");
    const fn = vi.fn(async () => "ran");
    await expect(withActor(TOKEN, fn)).rejects.toThrow("APP_DATABASE_URL is not set");
    expect(fn).not.toHaveBeenCalled();
  });

  it("bounds every wait of the application pool", async () => {
    const { appPoolConfig } = await import("./index.ts");
    const config = appPoolConfig("postgres://app.invalid/ductura");
    for (const limit of [
      config.max,
      config.connectionTimeoutMillis,
      config.statement_timeout,
      config.idle_in_transaction_session_timeout,
      config.query_timeout,
    ]) {
      expect(limit).toBeGreaterThan(0);
      expect(Number.isFinite(limit)).toBe(true);
    }
    // A server that answers must cancel a statement before the driver stops waiting for it.
    expect(config.query_timeout).toBeGreaterThan(Number(config.statement_timeout));
    // A nested call must fail on its own wait before the server ends the outer transaction.
    expect(config.idle_in_transaction_session_timeout).toBeGreaterThan(
      config.connectionTimeoutMillis ?? 0,
    );
  });

  it("listens for the failure of every connection and logs its code only", async () => {
    const { handleConnectionErrors } = await import("./index.ts");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const pool = new EventEmitter();
    const client = new EventEmitter();
    handleConnectionErrors(pool as unknown as Pool);
    pool.emit("connect", client);

    // An `error` event without a listener throws; neither of these may.
    const failure = Object.assign(new Error(`statement with ${TOKEN}`), {
      code: "25P03",
      detail: TOKEN,
    });
    client.emit("error", failure);
    client.emit("error", new Error(`dropped while sending ${TOKEN}`));
    pool.emit("error", failure, client);

    expect(logged.mock.calls).toEqual([
      ["database connection failed", "25P03"],
      ["database connection failed", "Error"],
    ]);
    logged.mockRestore();
  });
});
