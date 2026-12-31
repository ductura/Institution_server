// POG-MIGRACIJE (M11.2): the pure parts of the migration drill and its
// refusals, which start nothing. The drill itself runs on a real PostgreSQL in
// migration-drill.pg.integration.test.ts.
import { readdirSync, readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createDatabaseBackup,
  restoreDatabaseBackup,
  type Launch,
} from "../../../server/backup/index.ts";
import { processLaunch } from "../backup/index.ts";
import {
  DRILL_URL_ENV,
  HEAD_MIGRATIONS_DIR,
  ephemeralEncryptor,
  isLocalCluster,
  migrationDrillMain,
  migrationsUpTo,
  runMigrationDrill,
  schemaChanges,
  versionProblem,
} from "./index.ts";

const NAMES = ["20261201100000_a.sql", "20261201110000_b.sql", "20261201120000_c.sql"];

describe("migration drill, pure parts", () => {
  it("accepts only a loopback cluster with at most sslmode in the query", () => {
    expect(isLocalCluster("postgres://ductus:x@127.0.0.1:54329/postgres")).toBe(true);
    expect(isLocalCluster("postgresql://ductus@localhost/postgres?sslmode=disable")).toBe(true);
    expect(isLocalCluster("postgres://ductus@[::1]:5432/postgres")).toBe(true);
    for (const url of [
      "postgres://ductus@db.example.invalid/postgres",
      "postgres://ductus@10.0.0.5/postgres",
      "postgres://ductus@127.0.0.1/postgres?host=db.example.invalid",
      "postgres://ductus@127.0.0.1/postgres#?host=db.example.invalid",
      "https://127.0.0.1/postgres",
      "not a url",
    ]) {
      expect(isLocalCluster(url)).toBe(false);
    }
  });

  it("keeps the migrations up to and including X", () => {
    expect(migrationsUpTo(NAMES, "20261201110000")).toEqual(NAMES.slice(0, 2));
    expect(migrationsUpTo([...NAMES, "README.md"], "20261201120000")).toEqual(NAMES);
  });

  it("takes as X only a known version below HEAD", () => {
    expect(versionProblem(NAMES, "20261201110000")).toBeNull();
    expect(versionProblem(NAMES, "2026120111")).toBe("version_invalid");
    expect(versionProblem(NAMES, "20261201110001")).toBe("version_unknown");
    expect(versionProblem(NAMES, "20261201120000")).toBe("version_not_older");
  });

  it("lists the schema lines one state has and the other does not", () => {
    expect(schemaChanges(["a", "b"], ["a", "b"])).toEqual([]);
    expect(schemaChanges(["a", "b"], ["a", "c"])).toEqual(["c"]);
  });

  it("encrypts with a key only this process holds, and decrypts it back", async () => {
    const directory = mkdtempSync(join(tmpdir(), "drill-encryptor-"));
    try {
      const encryptor = ephemeralEncryptor();
      const plain = new PassThrough();
      const written = encryptor.encrypt(plain, join(directory, "x.age"));
      plain.end(Buffer.from("izmišljeni sadržaj probe"));
      await written;
      const out = new PassThrough();
      const chunks: Buffer[] = [];
      out.on("data", (chunk: Buffer) => chunks.push(chunk));
      await encryptor.decrypt(join(directory, "x.age"), out);
      expect(Buffer.concat(chunks).toString()).toBe("izmišljeni sadržaj probe");
      const other = new PassThrough();
      const otherChunks: Buffer[] = [];
      other.on("data", (chunk: Buffer) => otherChunks.push(chunk));
      await ephemeralEncryptor().decrypt(join(directory, "x.age"), other);
      expect(Buffer.concat(otherChunks).toString()).not.toBe("izmišljeni sadržaj probe");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports restore_failed when pg_restore stops before it has read the copy", async () => {
    const directory = mkdtempSync(join(tmpdir(), "drill-encryptor-"));
    try {
      // Real processes, so the closed pipe is real too; the copy is larger than a pipe holds.
      const start = processLaunch(process.env["PATH"]);
      const scripts = new Map([
        ["psql", 'process.stdout.write("20261221090000\\n")'],
        ["pg_dump", "process.stdout.write(Buffer.alloc(5_000_000))"],
        ["pg_restore", "process.exit(1)"],
      ]);
      const launch: Launch = (command, _args, env) =>
        start(process.execPath, ["-e", scripts.get(command) ?? "process.exit(9)"], env);
      const encryptor = ephemeralEncryptor();
      const url = "postgres://ductus@127.0.0.1:54329/drill";
      const { set } = await createDatabaseBackup({
        databases: [{ name: "main", url }],
        directory,
        encryptor,
        launch,
      });
      await expect(
        restoreDatabaseBackup({ set, name: "main", targetUrl: url, encryptor, launch }),
      ).rejects.toMatchObject({ code: "restore_failed" });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("still rejects a copy it cannot read, and ends the output", async () => {
    const out = new PassThrough();
    out.resume();
    const ended = new Promise((resolve) => out.once("finish", resolve));
    const missing = join(tmpdir(), "drill-encryptor-missing", "x.age");
    await expect(ephemeralEncryptor().decrypt(missing, out)).rejects.toThrow("ENOENT");
    await ended;
  });
});

describe("migration drill refusals", () => {
  const before = readdirSync(tmpdir()).filter((name) => name.startsWith("migration-drill-")).length;

  it("refuses a cluster that is not loopback before anything is created", async () => {
    expect(
      await runMigrationDrill({
        clusterUrl: "postgres://ductus:x@db.example.invalid:5432/postgres",
        version: "20261221110000",
      }),
    ).toEqual({ ok: false, problem: "target_not_local" });
    const lines: string[] = [];
    const code = await migrationDrillMain(
      ["20261221110000"],
      {
        [DRILL_URL_ENV]: "postgres://ductus:tajna-izmisljena@db.example.invalid/postgres",
      },
      (line) => lines.push(line),
    );
    expect(code).toBe(2);
    expect(lines.join("\n")).not.toContain("tajna");
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith("migration-drill-")).length).toBe(
      before,
    );
  });

  it("refuses HEAD, an unknown version and a missing argument", async () => {
    const head = readdirSync(HEAD_MIGRATIONS_DIR).sort().at(-1)?.slice(0, 14) ?? "";
    for (const [argv, problem] of [
      [[head], "version_not_older"],
      [["19990101000000"], "version_unknown"],
      [["latest"], "version_invalid"],
    ] as const) {
      const lines: string[] = [];
      expect(await migrationDrillMain(argv, {}, (line) => lines.push(line))).toBe(2);
      expect(lines.at(-1)).toContain(problem);
    }
    expect(await migrationDrillMain([], {}, () => {})).toBe(2);
  });
});

describe("package.json commands of the way back", () => {
  const scripts = (
    JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
      scripts: Record<string, string>;
    }
  ).scripts;

  it("db:migrate:down rolls back only the local stack's main database", () => {
    const down = scripts["db:migrate:down"] ?? "";
    const urls = [...down.matchAll(/postgres:\/\/[^"\s\\]+/gu)].map((match) => new URL(match[0]));
    expect(urls).toHaveLength(1);
    expect(urls[0]?.hostname).toBe("127.0.0.1");
    expect(urls[0]?.port).toBe("54329");
    expect(down).toMatch(/ rollback$/u);
    expect(down).not.toMatch(/\$|DATABASE_URL|RELEASE_URL/u);
  });

  it("no other command rolls back, and release:migrate and the drill are wired", () => {
    const rollbacks = Object.entries(scripts).filter(([, command]) =>
      /\brollback\b|\bdown\b/u.test(command),
    );
    expect(rollbacks.map(([name]) => name)).toEqual(["db:migrate:down"]);
    expect(scripts["release:migrate"]).toBe(
      "node scripts/operations/release-migrate/release-migrate.ts",
    );
    expect(scripts["db:migration-drill"]).toBe("node scripts/operations/migration-drill/cli.ts");
  });
});
