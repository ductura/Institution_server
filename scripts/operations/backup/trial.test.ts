// TEH-159: the whole way of the stored files through the commands, with the real
// tar; age, psql, pg_dump and pg_restore are stand-ins. Every file is invented.
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Transform } from "node:stream";

import { afterEach, beforeEach, expect, it } from "vitest";

import {
  AGE_IDENTITY_ENV,
  AGE_RECIPIENT_ENV,
  ATTACHMENT_DIRECTORY_ENV,
  type Launch,
  type LaunchedProcess,
} from "../../../server/backup/index.ts";
import type { StoredFileReport } from "../../../server/worker/index.ts";
import { BACKUP_DIR_ENV, main as backup, urlEnvOf } from "./backup.ts";
import { RESTORE_FILES_ENV, RESTORE_URL_ENV, main as restore } from "./restore.ts";
import { main as trial } from "./trial.ts";

const [F1, F2] = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
] as const;
const LOCAL = "postgres://ductus:tajna@127.0.0.1:54329/proba";
let root: string;
let lines: string[];
let started: string[];
const write = (line: string): void => void lines.push(line);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "backup-trial-test-"));
  lines = [];
  started = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

const tools: Launch = (command, args) => {
  started.push(command);
  if (command === "tar") {
    return spawn(command, [...args], {
      env: { PATH: process.env["PATH"] ?? "" },
      stdio: ["pipe", "pipe", "pipe"],
    });
  }
  const child = new EventEmitter() as EventEmitter & LaunchedProcess;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough() });
  stdout.on("end", () => queueMicrotask(() => child.emit("close", 0)));
  if (command === "age") {
    const xor = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        done(null, Buffer.from(chunk.map((byte) => byte ^ 0x5a)));
      },
    });
    stdin.pipe(xor).pipe(stdout);
  } else if (command === "pg_restore") {
    stdin.resume().on("end", () => stdout.end());
  } else {
    queueMicrotask(() => stdout.end(command === "psql" ? "20270102220000\n" : "PGDMP"));
  }
  return child;
};

/** A set made by backup:create; without `directory` the files are not copied. */
async function makeSet(directory?: string): Promise<{ set: string; files: unknown }> {
  const code = await backup(
    {
      // A set is named by the second; a second set of a test gets its own directory.
      [BACKUP_DIR_ENV]: await mkdtemp(join(root, "kopije-")),
      [AGE_RECIPIENT_ENV]: `age1${"q".repeat(58)}`,
      [urlEnvOf("main")]: LOCAL,
      [urlEnvOf("logs")]: LOCAL,
      [urlEnvOf("legal")]: LOCAL,
      ...(directory === undefined ? {} : { [ATTACHMENT_DIRECTORY_ENV]: directory }),
    },
    write,
    tools,
  );
  expect(code).toBe(0);
  started = [];
  return JSON.parse(lines.splice(0)[0] ?? "") as { set: string; files: unknown };
}

async function attachments(): Promise<string> {
  const directory = join(root, "prilozi");
  await mkdir(directory);
  await writeFile(join(directory, F1), "slika");
  await writeFile(join(directory, F2), "podaci");
  return directory;
}

const env = { [RESTORE_URL_ENV]: LOCAL, [AGE_IDENTITY_ENV]: "/keys/id.txt" };
const report = (refs: string[]): StoredFileReport => ({
  checked: 2,
  changed: refs.length,
  missing: 0,
  unreadable: 0,
  refs,
});

it("copies the files with backup:create and gives them back with backup:restore", async () => {
  const { set, files } = await makeSet(await attachments());
  expect(files).toMatchObject({ count: 2, parts: 1, bytes: expect.any(Number) });
  const target = join(root, "vraceno");
  const code = await restore(
    [set, "files"],
    { [RESTORE_FILES_ENV]: target, [AGE_IDENTITY_ENV]: "/keys/id.txt" },
    write,
    tools,
  );
  expect(JSON.parse(lines[0] ?? "")).toEqual({
    ok: true,
    name: "files",
    count: 2,
    durationMs: expect.any(Number),
  });
  expect(code).toBe(0);
  expect((await readdir(target)).sort()).toEqual([F1, F2]);
  expect(await readFile(join(target, F1), "utf8")).toBe("slika");
});

it("restores main and the files, compares them, prints the durations and removes the files", async () => {
  const { set } = await makeSet(await attachments());
  let used = "";
  const code = await trial([set], env, write, tools, async (url, directory) => {
    used = directory;
    expect(url).toBe(LOCAL);
    expect(await readFile(join(directory, F2), "utf8")).toBe("podaci");
    return report([]);
  });
  expect(JSON.parse(lines[0] ?? "")).toMatchObject({
    ok: true,
    main: { dbmateVersion: "20270102220000", durationMs: expect.any(Number) },
    files: { count: 2, durationMs: expect.any(Number) },
    compared: { checked: 2 },
    totalMs: expect.any(Number),
  });
  expect(code).toBe(0);
  await expect(readdir(used)).rejects.toMatchObject({ code: "ENOENT" });
  expect(lines.join("\n")).not.toContain("tajna");
});

it("exits 1 and names the reference when a file is not as recorded", async () => {
  const { set } = await makeSet(await attachments());
  expect(await trial([set], env, write, tools, async () => report([F1]))).toBe(1);
  expect(JSON.parse(lines[0] ?? "")).toMatchObject({ ok: false, refs: [F1] });
});

it("removes the restored files also when the comparison fails", async () => {
  const { set } = await makeSet(await attachments());
  let used = "";
  const code = await trial([set], env, write, tools, async (_url, directory) => {
    used = directory;
    throw new Error("connection lost");
  });
  expect(code).toBe(1);
  await expect(readdir(used)).rejects.toMatchObject({ code: "ENOENT" });
});

it("exits 2 before anything starts for a set without files, a remote target or a missing setting", async () => {
  const { set, files } = await makeSet();
  expect(files).toBe("off");
  const full = (await makeSet(await attachments())).set;
  const remote = { ...env, [RESTORE_URL_ENV]: "postgres://ductus@db.example.com/ductura" };
  for (const [argv, environment, shown] of [
    [[], env, "usage"],
    [["--remote"], env, "usage"],
    [[full, "main"], env, "usage"],
    [[full], { ...env, [RESTORE_URL_ENV]: "" }, "usage"],
    [[full], { ...env, [AGE_IDENTITY_ENV]: "" }, "identity_missing"],
    [[full], { ...env, [RESTORE_URL_ENV]: "nije adresa" }, "target_invalid"],
    [[full], remote, "target_not_local"],
    [[set], env, "files_not_in_set"],
  ] as const) {
    lines = [];
    expect(await trial(argv, environment, write, tools)).toBe(2);
    expect(lines.join("\n")).toContain(shown);
  }
  expect(started).toEqual([]);
});
