// POG-BACKUP: the backup set with fake pg_dump and psql and a test encryptor
// (XOR); integration with a real PostgreSQL is tests/db/backup-restore.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createReadStream, createWriteStream } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { Encryptor, Launch, LaunchedProcess } from "./age-encryptor.ts";
import { BackupError } from "./age-encryptor.ts";
import { connection, createDatabaseBackup, type BackupDatabase } from "./create-database-backup.ts";

const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "create-backup-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const xor = (): Transform =>
  new Transform({
    transform(chunk: Buffer, _encoding, done) {
      done(null, Buffer.from(chunk.map((byte) => byte ^ 0x5a)));
    },
  });

const testEncryptor: Encryptor = {
  kind: "test-xor",
  async encrypt(plain, target) {
    await pipeline(plain, xor(), createWriteStream(target, { flags: "wx", mode: 0o600 }));
  },
  async decrypt(source, plain) {
    await pipeline(createReadStream(source), xor(), plain);
  },
};

type Call = { command: string; args: readonly string[]; env: Readonly<Record<string, string>> };
type Behaviour = { dumpCode?: number; version?: string; versionCode?: number };

function fakePg(calls: Call[], behave: Behaviour = {}): Launch {
  return (command, args, env) => {
    calls.push({ command, args, env });
    const child = new EventEmitter() as EventEmitter & LaunchedProcess;
    const stdout = new PassThrough();
    Object.assign(child, { stdin: new PassThrough(), stdout, stderr: new PassThrough() });
    const db = args.find((arg) => arg.startsWith("--dbname="))?.slice("--dbname=".length) ?? "";
    const tool = command.split("/").at(-1);
    const [output, code] =
      tool === "psql"
        ? [`${behave.version ?? "20261221090000"}\n`, behave.versionCode ?? 0]
        : [`PGDMP plain rows of ${db}`, behave.dumpCode ?? 0];
    stdout.on("end", () => child.emit("close", code));
    queueMicrotask(() => stdout.end(output));
    return child;
  };
}

const DATABASES: BackupDatabase[] = [
  { name: "main", url: "postgres://ductus@127.0.0.1:54329/ductura", password: "pw-main" },
  { name: "logs", url: "postgres://ductus@127.0.0.1:54330/ductus_logs", password: "pw-logs" },
  { name: "legal", url: "postgres://ductus@127.0.0.1:54329/ductus_legal" },
];
const NOW = new Date("2026-11-29T03:15:07.123Z");

describe("createDatabaseBackup", () => {
  it("dumps each database encrypted and writes the manifest", async () => {
    const calls: Call[] = [];
    const directory = temp();
    let tick = 0;
    const result = await createDatabaseBackup({
      databases: DATABASES,
      directory,
      encryptor: testEncryptor,
      launch: fakePg(calls),
      pgBinDir: "/pg/17/bin",
      now: () => NOW,
      clock: () => (tick += 10),
    });
    expect(result.set).toBe(join(directory, "ductura-backup-20261129T031507Z"));
    expect(readdirSync(result.set).sort()).toEqual([
      "legal.dump.age",
      "logs.dump.age",
      "main.dump.age",
      "manifest.json",
    ]);
    const manifest = JSON.parse(readFileSync(join(result.set, "manifest.json"), "utf8"));
    expect(manifest).toEqual(result.manifest);
    expect(manifest.format).toBe("ductura-backup-v1");
    expect(manifest.createdAt).toBe(NOW.toISOString());
    expect(manifest.encryption).toBe("test-xor");
    for (const entry of manifest.databases) {
      const bytes = readFileSync(join(result.set, entry.file));
      expect(entry.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(entry.bytes).toBe(bytes.length);
      expect(entry.dbmateVersion).toBe("20261221090000");
      expect(entry.durationMs).toBeGreaterThan(0);
      // Never the plain dump on disk.
      expect(bytes.toString()).not.toContain("PGDMP");
      expect(statSync(join(result.set, entry.file)).mode & 0o777).toBe(0o600);
    }
    expect(manifest.databases.map((entry: { name: string }) => entry.name)).toEqual([
      "main",
      "logs",
      "legal",
    ]);
    expect(statSync(result.set).mode & 0o777).toBe(0o700);
  });

  it("never puts a password in argv and runs the tools from pgBinDir", async () => {
    const calls: Call[] = [];
    await createDatabaseBackup({
      databases: DATABASES,
      directory: temp(),
      encryptor: testEncryptor,
      launch: fakePg(calls),
      pgBinDir: "/pg/17/bin",
      now: () => NOW,
    });
    expect(calls.map((call) => call.command)).toEqual([
      "/pg/17/bin/psql",
      "/pg/17/bin/pg_dump",
      "/pg/17/bin/psql",
      "/pg/17/bin/pg_dump",
      "/pg/17/bin/psql",
      "/pg/17/bin/pg_dump",
    ]);
    expect(calls[1]).toEqual({
      command: "/pg/17/bin/pg_dump",
      args: [
        "--format=custom",
        "--no-password",
        "--dbname=postgres://ductus@127.0.0.1:54329/ductura",
      ],
      env: { PGPASSWORD: "pw-main" },
    });
    expect(calls[5]?.env).toEqual({});
    expect(JSON.stringify(calls.map((call) => call.args))).not.toContain("pw-");
  });

  it.each([
    "postgres://ductus:pw@127.0.0.1:54329/ductura",
    "postgres://ductus@127.0.0.1:54329/ductura?password=pw",
  ])("refuses URL %s that carries a password, before anything starts", async (url) => {
    const calls: Call[] = [];
    const directory = join(temp(), "sets");
    await expect(
      createDatabaseBackup({
        databases: [{ name: "main", url }],
        directory,
        encryptor: testEncryptor,
        launch: fakePg(calls),
      }),
    ).rejects.toMatchObject({ code: "target_invalid" });
    expect(calls).toEqual([]);
    expect(existsSync(directory)).toBe(false);
  });

  it.each([0, -1, 1.5, 3651, Number.NaN])("refuses retention %s", async (retentionDays) => {
    await expect(
      createDatabaseBackup({
        databases: DATABASES,
        directory: temp(),
        encryptor: testEncryptor,
        launch: fakePg([]),
        retentionDays,
      }),
    ).rejects.toMatchObject({ code: "retention_invalid" });
  });

  it.each([[[]], [[DATABASES[0]!, DATABASES[0]!]], [[{ name: "../x", url: DATABASES[0]!.url }]]])(
    "refuses database list %j",
    async (databases) => {
      await expect(
        createDatabaseBackup({
          databases,
          directory: temp(),
          encryptor: testEncryptor,
          launch: fakePg([]),
        }),
      ).rejects.toMatchObject({ code: "database_unknown" });
    },
  );

  it("removes only expired sets, and only after a complete new one", async () => {
    const directory = temp();
    for (const name of [
      "ductura-backup-20261028T031507Z", // 32 days: expired
      "ductura-backup-20261030T031506Z", // just over 30 days: expired
      "ductura-backup-20261030T031508Z", // just under 30 days: kept
      "ductura-backup-20261128T031507Z",
      "something-else-20200101T000000Z",
      "ductura-backup-2020",
    ]) {
      mkdirSync(join(directory, name));
    }
    const result = await createDatabaseBackup({
      databases: DATABASES,
      directory,
      encryptor: testEncryptor,
      launch: fakePg([]),
      now: () => NOW,
    });
    expect(result.removed).toEqual([
      "ductura-backup-20261028T031507Z",
      "ductura-backup-20261030T031506Z",
    ]);
    expect(readdirSync(directory).sort()).toEqual([
      "ductura-backup-2020",
      "ductura-backup-20261030T031508Z",
      "ductura-backup-20261128T031507Z",
      "ductura-backup-20261129T031507Z",
      "something-else-20200101T000000Z",
    ]);
  });

  it.each([
    [{ dumpCode: 1 }, "dump_failed"],
    [{ versionCode: 2 }, "version_unreadable"],
    [{ version: "" }, "version_unreadable"],
    [{ version: "20261221090000; DROP" }, "version_unreadable"],
  ])("on %j removes the new set whole and keeps every old one (%s)", async (behave, code) => {
    const directory = temp();
    mkdirSync(join(directory, "ductura-backup-20200101T000000Z"));
    await expect(
      createDatabaseBackup({
        databases: DATABASES,
        directory,
        encryptor: testEncryptor,
        launch: fakePg([], behave),
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code });
    expect(readdirSync(directory)).toEqual(["ductura-backup-20200101T000000Z"]);
  });

  it("removes the new set when the encryptor fails", async () => {
    const directory = temp();
    const failing: Encryptor = {
      kind: "broken",
      encrypt: () => Promise.reject(new Error("disk full")),
      decrypt: () => Promise.reject(new Error("unused")),
    };
    await expect(
      createDatabaseBackup({
        databases: DATABASES,
        directory,
        encryptor: failing,
        launch: fakePg([]),
        now: () => NOW,
      }),
    ).rejects.toMatchObject({ code: "encrypt_failed" });
    expect(readdirSync(directory)).toEqual([]);
  });

  it("never replaces a set of the same second", async () => {
    const directory = temp();
    const options = {
      databases: DATABASES,
      directory,
      encryptor: testEncryptor,
      launch: fakePg([]),
      now: () => NOW,
    };
    await createDatabaseBackup(options);
    await expect(createDatabaseBackup(options)).rejects.toMatchObject({ code: "set_exists" });
    expect(readdirSync(join(directory, "ductura-backup-20261129T031507Z"))).toHaveLength(4);
  });
});

describe("connection", () => {
  it("refuses a URL with a fragment, which libpq would read as parameters", () => {
    // Codex P1 on #1083: `#?host=...` is outside URL's query but not libpq's.
    expect(() => connection("postgres://u@localhost/db#?host=prod.example.com", undefined)).toThrow(
      new BackupError("target_invalid"),
    );
    expect(connection("postgres://u@localhost/db?sslmode=disable", "p")).toEqual({
      url: "postgres://u@localhost/db?sslmode=disable",
      env: { PGPASSWORD: "p" },
    });
  });
});
