// TEH-159: the stored files in a set, with the real tar and a test encryptor.
// Every file is invented.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Transform } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { EventEmitter, once } from "node:events";

import { afterEach, beforeEach, expect, it } from "vitest";

import type { Encryptor, Launch, LaunchedProcess } from "./age-encryptor.ts";
import { createDatabaseBackup } from "./create-database-backup.ts";
import { readManifest } from "./restore-database-backup.ts";
import { dumpStoredFiles, restoreStoredFiles, type FilesEntry } from "./stored-files.ts";

let root: string;
let source: string;
let target: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "stored-files-backup-"));
  source = join(root, "prilozi");
  target = join(root, "vraceno");
  await mkdir(source);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const xor = (): Transform =>
  new Transform({
    transform(chunk: Buffer, _encoding, done) {
      done(null, Buffer.from(chunk.map((byte) => byte ^ 0x5a)));
    },
  });
const encryptor: Encryptor = {
  kind: "test-xor",
  async encrypt(plain, file) {
    await pipeline(plain, xor(), createWriteStream(file, { flags: "wx", mode: 0o600 }));
  },
  async decrypt(file, plain) {
    // Like the age adapter: tar may stop at the end of its archive, before the
    // last padding is written; what is left is dropped.
    const clear = createReadStream(file).pipe(xor());
    const stop = (): void => void clear.unpipe(plain).resume();
    plain.on("error", stop).once("close", stop);
    clear.pipe(plain);
    await finished(clear);
  },
};

function launchTar(args: readonly string[]) {
  return spawn("tar", [...args], {
    env: { PATH: process.env["PATH"] ?? "" },
    stdio: ["pipe", "pipe", "pipe"],
  });
}

/** The real tar; psql and pg_dump are stand-ins that print a fixed answer. */
function tools(started: string[] = []): Launch {
  return (command, args) => {
    started.push(command);
    if (command === "tar") return launchTar(args);
    const child = new EventEmitter() as EventEmitter & LaunchedProcess;
    const stdout = new PassThrough();
    Object.assign(child, { stdin: null, stdout, stderr: new PassThrough() });
    stdout.on("end", () => child.emit("close", 0));
    queueMicrotask(() => stdout.end(command === "psql" ? "20270102220000\n" : "PGDMP"));
    return child;
  };
}

const backup = (extra: { filesPartBytes?: number } = {}, started: string[] = []) =>
  createDatabaseBackup({
    databases: [{ name: "main", url: "postgres://ductus@127.0.0.1:54329/ductura" }],
    directory: join(root, "kopije"),
    filesDirectory: source,
    encryptor,
    launch: tools(started),
    ...extra,
  });
const restore = (set: string, files: FilesEntry) =>
  restoreStoredFiles({ set, files, directory: target, encryptor, launch: tools() });

async function store(text: string): Promise<[string, string]> {
  const ref = randomUUID();
  await writeFile(join(source, ref), text, { mode: 0o600 });
  return [ref, text];
}
const contents = async (directory: string) =>
  Object.fromEntries(
    await Promise.all(
      (await readdir(directory)).map(
        async (name) => [name, await readFile(join(directory, name), "utf8")] as const,
      ),
    ),
  );

it("gives back every stored file as it was, in parts, and nothing else", async () => {
  const stored = Object.fromEntries(
    await Promise.all(["slika", "prilog", "crtež", "", "veća datoteka"].map(store)),
  );
  await writeFile(join(source, `${randomUUID()}.tmp`), "pola datoteke");
  await writeFile(join(source, "biljeske.txt"), "nije prilog");
  await symlink("/etc/hostname", join(source, randomUUID()));

  const started: string[] = [];
  const { set, manifest } = await backup({ filesPartBytes: 8 }, started);
  // The files come after the database, so each row of the dump has its file.
  expect(started.slice(0, 3)).toEqual(["psql", "pg_dump", "tar"]);
  expect(manifest.files?.count).toBe(5);
  expect(manifest.files!.parts.length).toBeGreaterThan(1);
  expect(manifest.files!.parts[0]!.file).toBe("files_001.dump.age");
  expect((await readFile(join(set, "files_001.dump.age"))).includes("prilog")).toBe(false);
  expect(await readManifest(set)).toEqual(manifest);

  expect(await restore(set, manifest.files!)).toMatchObject({ count: 5 });
  expect(await contents(target)).toEqual(stored);
});

it("keeps the archive of a tar that exits before the encryptor reads its output", async () => {
  const [ref, text] = await store("slika");
  const set = join(root, "kopija");
  await mkdir(set);
  let archiveClosed = Promise.resolve();
  const launch: Launch = (_command, args) => {
    const child = launchTar(args);
    archiveClosed = once(child, "close").then(() => undefined);
    return child;
  };
  const files = await dumpStoredFiles({
    directory: source,
    setDir: set,
    launch,
    clock: () => 0,
    encryptor: {
      ...encryptor,
      async encrypt(plain, file) {
        // The small archive fits in the pipe while the encryptor is opening its target.
        await archiveClosed;
        await encryptor.encrypt(plain, file);
      },
    },
  });
  expect(await restore(set, files)).toMatchObject({ count: 1 });
  expect(await contents(target)).toEqual({ [ref]: text });
});

const LARGE_ATTACHMENT = "Ogledni sadržaj velikog priloga. ".repeat(64 * 1024);

it("streams a large stored file through backup and restore", async () => {
  const [ref, text] = await store(LARGE_ATTACHMENT);
  const { set, manifest } = await backup();
  expect(await restore(set, manifest.files!)).toMatchObject({ count: 1 });
  expect(await contents(target)).toEqual({ [ref]: text });
});

it.each([
  [
    "synchronous",
    () => {
      throw new Error("disk full");
    },
  ],
  ["asynchronous", () => Promise.reject(new Error("disk full"))],
] as const)(
  "drains a large tar and removes the set after a %s encryptor failure",
  async (_mode, fail) => {
    await store(LARGE_ATTACHMENT);
    const directory = join(root, "kopije");
    await expect(
      createDatabaseBackup({
        databases: [{ name: "main", url: "postgres://ductus@127.0.0.1:54329/ductura" }],
        directory,
        filesDirectory: source,
        encryptor: {
          ...encryptor,
          encrypt(plain, file) {
            return file.endsWith("main.dump.age") ? encryptor.encrypt(plain, file) : fail();
          },
        },
        launch: tools(),
      }),
    ).rejects.toMatchObject({ code: "encrypt_failed" });
    expect(await readdir(directory)).toEqual([]);
  },
);

it("makes a set of an empty storage and restores it as an empty directory", async () => {
  const { set, manifest } = await backup();
  expect(manifest.files).toMatchObject({ count: 0, parts: [] });
  expect(await restore(set, manifest.files!)).toMatchObject({ count: 0 });
  expect(await readdir(target)).toEqual([]);
});

it("starts nothing when the storage cannot be read", async () => {
  await rm(source, { recursive: true });
  const started: string[] = [];
  await expect(backup({}, started)).rejects.toMatchObject({ code: "files_unreadable" });
  expect(started).toEqual([]);
  expect(await readdir(root)).toEqual([]);
});

it("leaves no set when tar fails", async () => {
  await store("slika");
  const launch: Launch = (command, args, env) =>
    tools()(command, command === "tar" ? ["--no-such-option"] : args, env);
  await expect(
    createDatabaseBackup({
      databases: [{ name: "main", url: "postgres://ductus@127.0.0.1:54329/ductura" }],
      directory: join(root, "kopije"),
      filesDirectory: source,
      encryptor,
      launch,
    }),
  ).rejects.toMatchObject({ code: "files_dump_failed" });
  expect(await readdir(join(root, "kopije"))).toEqual([]);
});

it("restores nothing from a changed part, nor over files that are already there", async () => {
  await store("slika");
  await store("prilog");
  const { set, manifest } = await backup({ filesPartBytes: 1 });
  const files = manifest.files!;
  const part = join(set, files.parts[1]!.file);
  const bytes = await readFile(part);
  bytes[0]! ^= 1;
  await writeFile(part, bytes);
  await expect(restore(set, files)).rejects.toMatchObject({ code: "checksum_mismatch" });
  expect(await readdir(target)).toEqual([]);

  await writeFile(join(target, "zateceno"), "tuđe");
  await expect(restore(set, files)).rejects.toMatchObject({ code: "files_target_not_empty" });
  expect(await contents(target)).toEqual({ zateceno: "tuđe" });
});

it("takes back what it restored when the set holds something that is not a stored file", async () => {
  await store("slika");
  const { set, manifest } = await backup();
  const files = manifest.files!;
  await expect(restore(set, { ...files, count: 2 })).rejects.toMatchObject({
    code: "files_restore_failed",
  });
  expect(await readdir(target)).toEqual([]);
});

it("reads `files` of a manifest field by field", async () => {
  await store("slika");
  const { set, manifest } = await backup();
  const path = join(set, "manifest.json");
  const part = manifest.files!.parts[0]!;
  const older = { ...manifest };
  delete (older as { files?: unknown }).files;
  await writeFile(path, JSON.stringify(older));
  expect(await readManifest(set)).toEqual(older);
  for (const files of [
    null,
    [],
    { ...manifest.files, count: 2 },
    { ...manifest.files, durationMs: "1" },
    { ...manifest.files, parts: [{ ...part, file: "../files_001.dump.age" }] },
    { ...manifest.files, parts: [{ ...part, file: "files_002.dump.age" }] },
    { ...manifest.files, parts: [{ ...part, sha256: "x" }] },
    { ...manifest.files, parts: [null] },
  ]) {
    await writeFile(path, JSON.stringify({ ...manifest, files }));
    await expect(readManifest(set)).rejects.toMatchObject({ code: "manifest_invalid" });
  }
});

it("keeps the names of the files for the files", async () => {
  for (const name of ["files", "files_001"]) {
    await expect(
      createDatabaseBackup({
        databases: [{ name, url: "postgres://ductus@127.0.0.1:54329/ductura" }],
        directory: join(root, "kopije"),
        encryptor,
        launch: tools(),
      }),
    ).rejects.toMatchObject({ code: "database_unknown" });
  }
});
