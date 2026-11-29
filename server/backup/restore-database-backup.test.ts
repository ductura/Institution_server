// POG-BACKUP: the restore order (target, manifest, checksum, then decryption
// and pg_restore) with a fake pg_restore and a test encryptor.
import { EventEmitter } from "node:events";
import {
  createReadStream,
  createWriteStream,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { afterEach, describe, expect, it } from "vitest";

import type { Encryptor, Launch, LaunchedProcess } from "./age-encryptor.ts";
import { createDatabaseBackup } from "./create-database-backup.ts";
import { restoreDatabaseBackup, restoreTargetProblem } from "./restore-database-backup.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const xor = (): Transform =>
  new Transform({
    transform(chunk: Buffer, _encoding, done) {
      done(null, Buffer.from(chunk.map((byte) => byte ^ 0x5a)));
    },
  });
const encryptor: Encryptor = {
  kind: "test-xor",
  async encrypt(plain, target) {
    await pipeline(plain, xor(), createWriteStream(target, { flags: "wx", mode: 0o600 }));
  },
  async decrypt(source, plain) {
    await pipeline(createReadStream(source), xor(), plain);
  },
};

type Call = { command: string; args: readonly string[]; env: Readonly<Record<string, string>> };

/** psql prints a version, pg_dump a fake dump, pg_restore records what it reads. */
function fakePg(calls: Call[], restored: string[], restoreCode = 0): Launch {
  return (command, args, env) => {
    calls.push({ command, args, env });
    const child = new EventEmitter() as EventEmitter & LaunchedProcess;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    Object.assign(child, { stdin, stdout, stderr: new PassThrough() });
    if (command === "pg_restore") {
      const chunks: Buffer[] = [];
      stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
      stdin.on("finish", () => {
        restored.push(Buffer.concat(chunks).toString());
        stdout.end();
        child.emit("close", restoreCode);
      });
      return child;
    }
    stdout.on("end", () => child.emit("close", 0));
    queueMicrotask(() => stdout.end(command === "psql" ? "20261221090000\n" : `PGDMP ${command}`));
    return child;
  };
}

async function makeSet(): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "restore-backup-"));
  dirs.push(directory);
  const result = await createDatabaseBackup({
    databases: [
      { name: "main", url: "postgres://ductus@127.0.0.1:54329/ductura" },
      { name: "logs", url: "postgres://ductus@127.0.0.1:54330/ductus_logs" },
    ],
    directory,
    encryptor,
    launch: fakePg([], []),
  });
  return result.set;
}

const LOCAL = "postgres://ductus@127.0.0.1:54329/restore_target";

describe("restoreTargetProblem", () => {
  it.each([
    ["postgres://u@localhost/db", null],
    ["postgresql://u@127.0.0.1:5432/db", null],
    ["postgres://u@[::1]:5432/db", null],
    ["postgres://u@db.test/db", null],
    ["postgres://u@stage.localhost/db", null],
    ["postgres://u@restore.invalid/db", null],
    ["postgres://u@db.example.com/db", "target_not_local"],
    ["postgres://u@10.0.0.5/db", "target_not_local"],
    ["postgres://u@localhost.example.com/db", "target_not_local"],
    ["postgres://u@localhost/db?host=db.example.com", "target_not_local"],
    ["postgres://u@localhost/db?hostaddr=10.0.0.5", "target_not_local"],
    ["postgres://u@localhost/db?service=prod", "target_not_local"],
    ["postgres://u:pw@localhost/db", "target_invalid"],
    ["postgres://u@localhost/db?password=pw", "target_invalid"],
    ["postgres://u@localhost/scratch?dbname=production", "target_invalid"],
    ["postgres://u@db.example.com/scratch?dbname=production", "target_invalid"],
    ["postgres://u@localhost/", "target_invalid"],
    ["postgres://u@localhost/a%2Fb", "target_invalid"],
    ["mysql://u@localhost/db", "target_invalid"],
    ["not a url", "target_invalid"],
    // libpq reads host and dbname after a `#`; URL keeps them in `hash` (Codex P1 on #1083).
    ["postgres://u@localhost/scratch#?host=prod.example.com&dbname=production", "target_invalid"],
    ["postgres://u@localhost/scratch?sslmode=disable#&hostaddr=10.0.0.5", "target_invalid"],
    ["postgres://u@localhost/scratch#", "target_invalid"],
  ])("%s → %s", (url, problem) => {
    expect(restoreTargetProblem(url)).toBe(problem);
  });

  it("lets a remote target through only with --remote and its own name confirmed", () => {
    const remote = "postgres://u@db.example.com:5432/ductura";
    expect(restoreTargetProblem(remote, { requested: false, confirmation: "ductura" })).toBe(
      "target_not_local",
    );
    expect(restoreTargetProblem(remote, { requested: true, confirmation: undefined })).toBe(
      "remote_not_confirmed",
    );
    expect(restoreTargetProblem(remote, { requested: true, confirmation: "ductus_logs" })).toBe(
      "remote_not_confirmed",
    );
    expect(restoreTargetProblem(remote, { requested: true, confirmation: "DUCTURA" })).toBe(
      "remote_not_confirmed",
    );
    expect(restoreTargetProblem(remote, { requested: true, confirmation: "ductura" })).toBeNull();
    // libpq would take dbname over the path: refused even when confirmed (Codex P2 on #1075).
    expect(
      restoreTargetProblem("postgres://u@db.example.com/scratch?dbname=production", {
        requested: true,
        confirmation: "scratch",
      }),
    ).toBe("target_invalid");
    // A confirmed name is of the path; a fragment could point libpq elsewhere.
    expect(
      restoreTargetProblem("postgres://u@db.example.com/scratch#?dbname=production", {
        requested: true,
        confirmation: "scratch",
      }),
    ).toBe("target_invalid");
  });
});

describe("restoreDatabaseBackup", () => {
  it("decrypts the checked file into pg_restore of the target", async () => {
    const set = await makeSet();
    const calls: Call[] = [];
    const restored: string[] = [];
    const result = await restoreDatabaseBackup({
      set,
      name: "main",
      targetUrl: LOCAL,
      targetPassword: "pw-target",
      encryptor,
      launch: fakePg(calls, restored),
    });
    expect(result.name).toBe("main");
    expect(result.dbmateVersion).toBe("20261221090000");
    expect(restored).toEqual(["PGDMP pg_dump"]);
    expect(calls).toEqual([
      {
        command: "pg_restore",
        args: ["--single-transaction", "--exit-on-error", "--no-password", `--dbname=${LOCAL}`],
        env: { PGPASSWORD: "pw-target" },
      },
    ]);
  });

  it("refuses a remote target without confirmation before reading anything", async () => {
    const calls: Call[] = [];
    await expect(
      restoreDatabaseBackup({
        set: "/nonexistent",
        name: "main",
        targetUrl: "postgres://u@db.example.com/ductura",
        encryptor,
        launch: fakePg(calls, []),
        remote: { requested: true, confirmation: "wrong" },
      }),
    ).rejects.toMatchObject({ code: "remote_not_confirmed" });
    expect(calls).toEqual([]);
  });

  it("refuses a changed file and starts nothing", async () => {
    const set = await makeSet();
    const file = join(set, "main.dump.age");
    const bytes = readFileSync(file);
    bytes[0] = bytes[0]! ^ 1;
    writeFileSync(file, bytes);
    const calls: Call[] = [];
    await expect(
      restoreDatabaseBackup({
        set,
        name: "main",
        targetUrl: LOCAL,
        encryptor,
        launch: fakePg(calls, []),
      }),
    ).rejects.toMatchObject({ code: "checksum_mismatch" });
    writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from("x")]));
    await expect(
      restoreDatabaseBackup({
        set,
        name: "main",
        targetUrl: LOCAL,
        encryptor,
        launch: fakePg(calls, []),
      }),
    ).rejects.toMatchObject({ code: "checksum_mismatch" });
    rmSync(file);
    await expect(
      restoreDatabaseBackup({
        set,
        name: "main",
        targetUrl: LOCAL,
        encryptor,
        launch: fakePg(calls, []),
      }),
    ).rejects.toMatchObject({ code: "checksum_mismatch" });
    expect(calls).toEqual([]);
  });

  it.each([
    ["not json", "manifest_invalid"],
    [JSON.stringify({ format: "other" }), "manifest_invalid"],
    [
      JSON.stringify({
        format: "ductura-backup-v1",
        createdAt: "2026-11-29T03:15:07.000Z",
        encryption: "test-xor",
        databases: [
          {
            name: "main",
            file: "../../etc/passwd",
            sha256: "0".repeat(64),
            bytes: 1,
            dbmateVersion: "1",
            durationMs: 1,
          },
        ],
      }),
      "manifest_invalid",
    ],
  ])("refuses manifest %s", async (text, code) => {
    const set = await makeSet();
    writeFileSync(join(set, "manifest.json"), text);
    await expect(
      restoreDatabaseBackup({
        set,
        name: "main",
        targetUrl: LOCAL,
        encryptor,
        launch: fakePg([], []),
      }),
    ).rejects.toMatchObject({ code });
  });

  it("refuses an unknown name and a set of another encryption", async () => {
    const set = await makeSet();
    await expect(
      restoreDatabaseBackup({
        set,
        name: "legal",
        targetUrl: LOCAL,
        encryptor,
        launch: fakePg([], []),
      }),
    ).rejects.toMatchObject({ code: "database_unknown" });
    await expect(
      restoreDatabaseBackup({
        set,
        name: "main",
        targetUrl: LOCAL,
        encryptor: { ...encryptor, kind: "age" },
        launch: fakePg([], []),
      }),
    ).rejects.toMatchObject({ code: "encryption_mismatch" });
  });

  it("reports a failed pg_restore and a failed decryption without hanging", async () => {
    const set = await makeSet();
    await expect(
      restoreDatabaseBackup({
        set,
        name: "main",
        targetUrl: LOCAL,
        encryptor,
        launch: fakePg([], [], 1),
      }),
    ).rejects.toMatchObject({ code: "restore_failed" });
    const broken: Encryptor = { ...encryptor, decrypt: () => Promise.reject(new Error("bad key")) };
    const restored: string[] = [];
    await expect(
      restoreDatabaseBackup({
        set,
        name: "main",
        targetUrl: LOCAL,
        encryptor: broken,
        launch: fakePg([], restored),
      }),
    ).rejects.toMatchObject({ code: "decrypt_failed" });
    expect(restored).toEqual([""]);
  });
});
