// POGON-NEON-PRIPREMA: nothing the server or a migration sends needs a
// session, so the application may use the pooled address of Neon (PgBouncer,
// transaction mode), and the pools can drop the two startup parameters that
// PgBouncer refuses.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DATABASES } from "./databases.ts";
import { sessionStateIn, stringsOf, type SessionState } from "./session-state.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");
const tracked = (...paths: string[]) =>
  execFileSync("git", ["ls-files", "-z", "--", ...paths], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((path) => path !== "");

describe("sessionStateIn", () => {
  it.each<[SessionState, string]>([
    ["listen", "LISTEN jobs"],
    ["listen", "SELECT 1; UNLISTEN *"],
    ["session_lock", "SELECT pg_advisory_lock($1)"],
    ["session_lock", "SELECT pg_catalog.pg_try_advisory_lock_shared(1)"],
    ["session_lock", "SELECT pg_advisory_unlock_all()"],
    ["set", "SET lock_timeout = 5"],
    ["set", "SET search_path TO app"],
    ["set", "SET SESSION statement_timeout = 0"],
    ["set", "SET ROLE ductus_app"],
    ["set", "SET TIME ZONE 'UTC'"],
    ["set", "SELECT 1;\nRESET ROLE"],
    ["set_config", "SELECT set_config('app.x', $1, false)"],
    ["set_config", "SELECT pg_catalog.set_config('app.x', coalesce($1, ''), FALSE)"],
    ["prepare", "PREPARE q AS SELECT 1"],
    ["prepare", "DEALLOCATE ALL"],
    ["hold_cursor", "DECLARE c CURSOR WITH HOLD FOR SELECT 1"],
    ["temporary_table", "CREATE TEMP TABLE t (a int)"],
    ["temporary_table", "CREATE TEMPORARY TABLE t (a int) ON COMMIT DELETE ROWS"],
  ])("finds %s in %s", (kind, sql) => {
    expect(sessionStateIn(sql)).toEqual([kind]);
  });

  it.each([
    "SET LOCAL statement_timeout = 1000",
    "SET CONSTRAINTS ALL DEFERRED",
    "SET TRANSACTION READ ONLY",
    "SELECT set_config('app.x', $1, true)",
    "SELECT pg_advisory_xact_lock(1)",
    "SELECT pg_try_advisory_xact_lock(1)",
    "UPDATE t SET a = 1, b = 2",
    "CREATE TEMP TABLE t (a int) ON COMMIT DROP",
    "-- LISTEN jobs\nSELECT 1 /* pg_advisory_lock(1) */",
    "Set the value to = 1",
    "DISCARD ALL",
  ])("finds nothing in %s", (sql) => {
    expect(sessionStateIn(sql)).toEqual([]);
  });

  it("reads the texts of a TypeScript source, templates and tagged templates included", () => {
    const source =
      'const a = "LISTEN x"; const b = `SET ${name} = 1`; const c = sql`SELECT ${"RESET ROLE"}`;';
    expect(stringsOf(source).flatMap(sessionStateIn)).toEqual(["listen", "set", "set"]);
  });
});

describe("the code that uses the pooled address", () => {
  it("holds no session state in any SQL text of server/", () => {
    // The connection of the migrations: its tool refuses a pooled address (migrate-locked.ts).
    const files = tracked("server/*.ts").filter((path) => !path.endsWith(".test.ts"));
    expect(files).toContain("server/database/with-actor.ts");
    const found = files.flatMap((path) =>
      stringsOf(read(path), path)
        .flatMap(sessionStateIn)
        .map((kind) => `${path}: ${kind}`),
    );
    expect(found).toEqual([]);
    // Parses every source of server/: 2 to 3 s alone, more on a busy runner.
  }, 30_000);

  it("holds none in a function or trigger of a migration", () => {
    for (const { migrationsDir } of DATABASES) {
      const files = tracked(`${migrationsDir}/*.sql`);
      expect(files.length).toBeGreaterThan(0);
      const found = files.flatMap((path) =>
        sessionStateIn(read(path))
          // A migration itself runs on the direct address and may change its role.
          .filter((kind) => kind !== "set")
          .map((kind) => `${path}: ${kind}`),
      );
      expect(found).toEqual([]);
    }
  });

  it("keeps the job queue off LISTEN/NOTIFY, which pg-boss offers as an option", () => {
    expect(read("server/database/queue/job-queue.ts")).not.toMatch(/useListenNotify|notify\s*:/u);
  });
});

describe("the startup parameters of a pool", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** The names in the startup packet the web process sends for `query` in APP_DATABASE_URL. */
  async function startupOf(query: string): Promise<string[]> {
    let packet: Buffer | undefined;
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", (data) => {
        packet = data;
        socket.destroy();
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    vi.stubEnv("APP_DATABASE_URL", `postgres://u:p@127.0.0.1:${port}/ductura?${query}`);
    vi.resetModules();
    const { closePools, withActor } = await import("../../server/database/index.ts");
    try {
      await expect(withActor(null, async (tx) => tx.query("SELECT 1"))).rejects.toThrow();
    } finally {
      await closePools();
      await new Promise((done) => server.close(done));
    }
    // Length and protocol version, then name and value, each ended by a zero byte.
    const fields = packet!.subarray(8).toString("utf8").split("\0");
    return fields.filter((field, at) => at % 2 === 0 && field !== "");
  }

  const LIMITS = ["statement_timeout", "idle_in_transaction_session_timeout"];

  it("carries the two limits, which PgBouncer refuses", async () => {
    expect(await startupOf("sslmode=disable")).toEqual(expect.arrayContaining(LIMITS));
  });

  it("carries only what PgBouncer accepts with the query docs/DEPLOY.md gives", async () => {
    const query = "statement_timeout=&idle_in_transaction_session_timeout=";
    expect(read("docs/DEPLOY.md").includes(`?sslmode=verify-full&${query}`)).toBe(true);
    const names = await startupOf(`sslmode=disable&${query}`);
    expect(names.toSorted()).toEqual(["application_name", "client_encoding", "database", "user"]);
  });
});
