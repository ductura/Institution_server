// POG-MIGRACIJE (M11.2): the release migration's steps over fakes. The real
// migrate-locked.ts and server/backup are covered by their own tests and by
// scripts/operations/migration-drill on a real PostgreSQL.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import { databaseNamed } from "../../db/index.ts";
import { BackupError } from "../../../server/backup/index.ts";
import { AGE_RECIPIENT_ENV } from "../../../server/backup/index.ts";
import { BACKUP_DIR_ENV, RETENTION_ENV } from "../backup/index.ts";
import {
  READY_TIMEOUT_ENV,
  READY_URL_ENV,
  RELEASE_URL_ENV,
  planRelease,
  readConfig,
  releaseMigrateMain,
  restoreCommand,
  runMigrateLocked,
  runRelease,
  waitReady,
  type ReleaseDeps,
} from "./index.ts";

const MAIN = databaseNamed("main");
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const FILES = new Map([
  ["20261201100000_a.sql", Buffer.from("-- migrate:up\nSELECT 1;\n-- migrate:down\n")],
  ["20261201110000_b.sql", Buffer.from("-- migrate:up\nSELECT 2;\n-- migrate:down\n")],
  ["20261201120000_c.sql", Buffer.from("-- migrate:up\nSELECT 3;\n-- migrate:down\n")],
]);
const LEDGER = [...FILES].map(([name, bytes]) => `${sha(bytes.toString())}  ${name}\n`).join("");
const SET = "/srv/kopije/ductura-backup-20261129T031500Z";
const RECIPIENT = `age1${"q".repeat(58)}`;
const ENV = {
  [RELEASE_URL_ENV]:
    "postgres://vlasnik:tajna-lozinka-izmisljena@db.example.invalid:5432/ductura?sslmode=require",
  [READY_URL_ENV]: "https://server.example.invalid/api/v1/ready",
  [BACKUP_DIR_ENV]: "/srv/kopije",
  [AGE_RECIPIENT_ENV]: RECIPIENT,
};

type Calls = string[];
function deps(overrides: Partial<ReleaseDeps> = {}, calls: Calls = []): ReleaseDeps {
  return {
    lock: async () => {
      calls.push("lock");
      return {
        ok: true,
        release: async () => {
          calls.push("release");
        },
      };
    },
    readApplied: async () => {
      calls.push("readApplied");
      return ["20261201100000"];
    },
    backup: async () => {
      calls.push("backup");
      return { set: SET, dbmateVersion: "20261201100000" };
    },
    migrate: async () => {
      calls.push("migrate");
      return 0;
    },
    ready: async () => {
      calls.push("ready");
      return true;
    },
    ...overrides,
  };
}

async function run(d: ReleaseDeps): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await runRelease(
    { database: MAIN, migrations: FILES, ledgerText: LEDGER },
    d,
    (line) => lines.push(line),
  );
  return { code, out: lines.join("\n") };
}

describe("planRelease (preflight)", () => {
  it("lists the versions of the files the database has not applied, in order", () => {
    expect(planRelease(FILES, LEDGER, ["20261201100000"])).toEqual({
      ok: true,
      pending: ["20261201110000", "20261201120000"],
      applied: 1,
      head: "20261201120000",
    });
    expect(
      planRelease(
        FILES,
        LEDGER,
        [...FILES.keys()].map((n) => n.slice(0, 14)),
      ),
    ).toMatchObject({
      ok: true,
      pending: [],
    });
  });

  it("refuses a ledger that does not match the files", () => {
    const changed = new Map(FILES).set(
      "20261201120000_c.sql",
      Buffer.from("-- migrate:up\nDROP x;\n"),
    );
    expect(planRelease(changed, LEDGER, [])).toMatchObject({
      ok: false,
      problem: "ledger_mismatch",
    });
    expect(planRelease(FILES, null, [])).toMatchObject({ ok: false, problem: "ledger_mismatch" });
    const twice = new Map(FILES).set("20261201120000_d.sql", Buffer.from("x"));
    const twiceLedger = LEDGER + `${sha("x")}  20261201120000_d.sql\n`;
    expect(planRelease(twice, twiceLedger, [])).toMatchObject({
      ok: false,
      problem: "ledger_mismatch",
    });
  });

  it("refuses a database without schema_migrations, ahead of the checkout or out of order", () => {
    expect(planRelease(FILES, LEDGER, null)).toMatchObject({
      ok: false,
      problem: "ledger_table_missing",
    });
    expect(planRelease(FILES, LEDGER, ["20261201100000", "20261231000000"])).toEqual({
      ok: false,
      problem: "applied_unknown",
      details: ["20261231000000"],
    });
    expect(planRelease(FILES, LEDGER, ["20261201100000", "20261201120000"])).toEqual({
      ok: false,
      problem: "out_of_order",
      details: ["20261201110000"],
    });
  });
});

describe("runRelease", () => {
  it("runs preflight, backup, migrate and ready in order and prints each outcome", async () => {
    const calls: Calls = [];
    const { code, out } = await run(deps({}, calls));
    expect(code).toBe(0);
    expect(calls).toEqual([
      "lock",
      "readApplied",
      "backup",
      "readApplied",
      "migrate",
      "ready",
      "release",
    ]);
    expect(out).toMatch(/\[1\/4\] preflight: ok, 1 applied, 2 pending/);
    expect(out).toContain(`[2/4] backup: ok, set ${SET}`);
    expect(out).toContain("[3/4] migrate: ok, 2 applied, now at 20261201120000");
    expect(out).toContain("[4/4] ready: ok");
    expect(out).not.toContain("backup:restore");
  });

  it("stops before the backup when preflight refuses, and changes nothing", async () => {
    const calls: Calls = [];
    const refused = await run(
      deps({ readApplied: async () => (calls.push("readApplied"), ["20261299000000"]) }, calls),
    );
    expect(refused.code).toBe(2);
    expect(calls).toEqual(["lock", "readApplied", "release"]);
    expect(refused.out).toContain("refused (applied_unknown)");
    const unreadable = await run(deps({ readApplied: () => Promise.reject(new Error("x")) }));
    expect(unreadable).toMatchObject({ code: 2 });
    expect(unreadable.out).toContain("ledger_unreadable");
  });

  it("takes no backup and migrates nothing when nothing is pending", async () => {
    const calls: Calls = [];
    const all = [...FILES.keys()].map((n) => n.slice(0, 14));
    const { code, out } = await run(
      deps({ readApplied: async () => (calls.push("readApplied"), all) }, calls),
    );
    expect(code).toBe(0);
    expect(calls).toEqual(["lock", "readApplied", "release"]);
    expect(out).toContain("nothing pending");
  });

  it("does not migrate when the backup fails or is not of the state preflight saw", async () => {
    const calls: Calls = [];
    const failed = await run(
      deps({ backup: () => Promise.reject(new BackupError("dump_failed")) }, calls),
    );
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("[2/4] backup: failed (dump_failed); nothing was migrated");
    expect(failed.out).not.toContain("backup:restore");
    const stale = await run(
      deps({ backup: async () => ({ set: SET, dbmateVersion: "20261201110000" }) }, calls),
    );
    expect(stale.code).toBe(1);
    expect(stale.out).toContain("backup_stale");
    expect(calls).not.toContain("migrate");
  });

  it("after a failed migration prints the exact restore command of the copy and never runs it", async () => {
    let reads = 0;
    const calls: Calls = [];
    const { code, out } = await run(
      deps(
        {
          readApplied: async () =>
            (reads += 1) <= 2 ? ["20261201100000"] : ["20261201100000", "20261201110000"],
          migrate: async () => (calls.push("migrate"), 1),
        },
        calls,
      ),
    );
    expect(code).toBe(1);
    expect(calls).toEqual(["lock", "backup", "migrate", "release"]);
    expect(out).toContain("[3/4] migrate: failed (exit 1)");
    expect(out).toContain("applied in this run: 20261201110000");
    expect(out).toContain(restoreCommand(SET, "main"));
    expect(out).toContain(`pnpm backup:restore '${SET}' main --remote`);
    expect(out).toContain("DUCTURA_RESTORE_CONFIRM='<new_empty_database>'");
    expect(out).toContain("this script never runs it");
  });

  it("refuses a second release while the release lock is held, and changes nothing", async () => {
    for (const problem of ["release_running", "lock_unavailable"] as const) {
      const calls: Calls = [];
      const { code, out } = await run(deps({ lock: async () => ({ ok: false, problem }) }, calls));
      expect(code).toBe(2);
      expect(calls).toEqual([]);
      expect(out).toContain(`refused (${problem}); nothing was changed`);
    }
    const thrown = await run(deps({ lock: () => Promise.reject(new Error("x")) }));
    expect(thrown.code).toBe(2);
    expect(thrown.out).toContain("lock_unavailable");
  });

  it("stops before migrating when the ledger changed after preflight", async () => {
    let reads = 0;
    const calls: Calls = [];
    const { code, out } = await run(
      deps(
        {
          readApplied: async () =>
            (reads += 1) === 1 ? ["20261201100000"] : ["20261201100000", "20261201110000"],
        },
        calls,
      ),
    );
    expect(code).toBe(1);
    expect(out).toContain("ledger_changed");
    expect(out).not.toContain("backup:restore");
    expect(calls).not.toContain("migrate");
    expect(calls.at(-1)).toBe("release");
  });

  it("after a server that does not become ready prints the restore command", async () => {
    const { code, out } = await run(deps({ ready: async () => false }));
    expect(code).toBe(1);
    expect(out).toContain("[4/4] ready: failed");
    expect(out).toContain(`pnpm backup:restore '${SET}' main --remote`);
  });

  it("quotes a set path for the shell", () => {
    expect(restoreCommand("/srv/k'o/set", "logs")).toContain(`'/srv/k'\\''o/set' logs --remote`);
  });
});

describe("readConfig", () => {
  it("adds the migrator role for migrate-locked and keeps the password out of every URL", () => {
    const config = readConfig([], ENV);
    if (typeof config === "string") throw new Error(config);
    expect(config.password).toBe("tajna-lozinka-izmisljena");
    expect(config.url).not.toContain("tajna");
    expect(config.migrateUrl).not.toContain("tajna");
    expect(new URL(config.migrateUrl).searchParams.getAll("role")).toEqual(["ductus_migrator"]);
    expect(config.readyTimeoutS).toBe(120);
    expect(config.retentionDays).toBe(30);
    const kept = readConfig([], { ...ENV, [RETENTION_ENV]: "365" });
    expect(typeof kept === "string" ? kept : kept.retentionDays).toBe(365);
    const logs = readConfig(["--database", "logs"], {
      ...ENV,
      [RELEASE_URL_ENV]: "postgres://vlasnik@db.example.invalid/ductus_logs",
    });
    expect(typeof logs === "string" ? logs : logs.migrateUrl).toContain(
      "role=ductus_logs_migrator",
    );
  });

  it.each([
    [["--database", "nema"], {}, "database_unknown"],
    [["--url", "x"], {}, "usage"],
    [[], { [RELEASE_URL_ENV]: "" }, "url_missing"],
    [[], { [RELEASE_URL_ENV]: "postgres://v@db.example.invalid/ductura#?host=x" }, "url_invalid"],
    [
      [],
      { [RELEASE_URL_ENV]: "postgres://v@db.example.invalid/ductura?role=ductus_migrator" },
      "url_invalid",
    ],
    [
      [],
      { [RELEASE_URL_ENV]: "postgres://v@db.example.invalid/ductura?host=other.invalid" },
      "url_invalid",
    ],
    [[], { [RELEASE_URL_ENV]: "postgres://v@db.example.invalid/ductus_logs" }, "url_invalid"],
    [[], { [READY_URL_ENV]: "https://server.example.invalid/api/v1/health" }, "ready_url_invalid"],
    [[], { [READY_URL_ENV]: "ftp://server.example.invalid/api/v1/ready" }, "ready_url_invalid"],
    [[], { [READY_TIMEOUT_ENV]: "0" }, "ready_timeout_invalid"],
    [[], { [READY_TIMEOUT_ENV]: "1.5" }, "ready_timeout_invalid"],
    [[], { [BACKUP_DIR_ENV]: "" }, "directory_missing"],
    [[], { [RETENTION_ENV]: "0" }, "retention_invalid"],
    [[], { [RETENTION_ENV]: "5000" }, "retention_invalid"],
    [[], { [RETENTION_ENV]: "30d" }, "retention_invalid"],
    [[], { [AGE_RECIPIENT_ENV]: "age1short" }, "recipient_invalid"],
  ] as const)("refuses %j %j (%s)", (argv, env, problem) => {
    const result = readConfig(argv, { ...ENV, ...env });
    expect(typeof result).toBe("string");
    expect(result).toContain(problem);
    expect(result).not.toContain("tajna");
  });

  it("main refuses an unusable setting before it starts any process", async () => {
    const started: string[] = [];
    const lines: string[] = [];
    const code = await releaseMigrateMain(
      [],
      { ...ENV, [AGE_RECIPIENT_ENV]: "" },
      (line) => lines.push(line),
      (command) => {
        started.push(command);
        throw new Error("no process may start");
      },
    );
    expect(code).toBe(2);
    expect(started).toEqual([]);
    expect(lines.join("\n")).toContain("nothing was changed");
    expect(lines.join("\n")).not.toContain("tajna");
  });
});

describe("waitReady", () => {
  it("waits through 503 with Retry-After until 200", async () => {
    let clock = 0;
    const answers = [503, 503, 200];
    const waits: number[] = [];
    const ok = await waitReady(
      new URL(ENV.DUCTURA_RELEASE_READY_URL),
      60,
      (async () =>
        new Response(null, {
          status: answers.shift() ?? 500,
          headers: { "retry-after": "5" },
        })) as typeof fetch,
      async (ms) => {
        waits.push(ms);
        clock += ms;
      },
      () => clock,
    );
    expect(ok).toBe(true);
    expect(waits).toEqual([5000, 5000]);
  });

  it("gives up at the deadline, also when the server is not reachable", async () => {
    let clock = 0;
    const ok = await waitReady(
      new URL(ENV.DUCTURA_RELEASE_READY_URL),
      10,
      (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
      async (ms) => {
        clock += ms;
      },
      () => clock,
    );
    expect(ok).toBe(false);
    expect(clock).toBeLessThanOrEqual(10_000);
  });
});

describe("the way back is never run by the script", () => {
  const source = readFileSync(new URL("./release-migrate.ts", import.meta.url), "utf8");
  const code = source
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");

  it("imports no restore and starts no rollback", () => {
    expect(code).not.toMatch(/\brestoreDatabaseBackup\b|\brestoreMain\b|RESTORE_URL_ENV/u);
    expect(code).not.toMatch(/["'`](rollback|down|migrate:down|db:migrate:down)["'`]/u);
    expect(code).not.toMatch(/["'`]pg_restore["'`]/u);
  });
});

describe("docs/OPERATIONS.md runbook", () => {
  const doc = readFileSync(new URL("../../../docs/OPERATIONS.md", import.meta.url), "utf8");

  it("shows the restore command exactly as the script prints it, and every variable", () => {
    expect(doc).toContain(restoreCommand("/srv/kopije/ductura-backup-20261129T031500Z", "main"));
    for (const name of [
      "DUCTURA_RELEASE_URL",
      "DUCTURA_RELEASE_READY_URL",
      "DUCTURA_RELEASE_READY_TIMEOUT_S",
      "DUCTURA_BACKUP_DIR",
      "DUCTURA_BACKUP_AGE_RECIPIENT",
    ]) {
      expect(doc).toContain(`\`${name}\``);
    }
    expect(doc).toMatch(/## 5\. Vraćanje ili forward-fix/u);
  });
});

describe("runMigrateLocked", () => {
  it("passes SIGINT and SIGTERM on to migrate-locked.ts and waits for it", async () => {
    const config = readConfig([], ENV);
    if (typeof config === "string") throw new Error(config);
    const killed: string[] = [];
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: (signal: string) => (killed.push(signal), true),
    });
    let env: Record<string, string> = {};
    const before = process.listenerCount("SIGTERM");
    const done = runMigrateLocked(
      config,
      (_command, args, childEnv) => {
        env = { ...childEnv };
        expect(args.join(" ")).not.toContain("tajna");
        return child;
      },
      () => {},
    );
    process.emit("SIGTERM");
    process.emit("SIGINT");
    expect(killed).toEqual(["SIGTERM", "SIGINT"]);
    child.emit("close", 1);
    expect(await done).toBe(1);
    expect(env).toEqual({ PGPASSWORD: "tajna-lozinka-izmisljena" });
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });
});
