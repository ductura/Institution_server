// POG-BACKUP: the age adapter with a fake launcher; no age binary is started.
// The fake "age" reverses the bytes, so a written file never equals its input.
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import {
  AGE_IDENTITY_ENV,
  AGE_RECIPIENT_ENV,
  BackupError,
  ageEncryptor,
  ageEncryptorFromEnv,
  type Launch,
  type LaunchedProcess,
} from "./age-encryptor.ts";

const RECIPIENT = `age1${"q".repeat(58)}`;
const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "age-encryptor-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Call = { command: string; args: readonly string[]; env: Readonly<Record<string, string>> };

/** A process that reads stdin whole, then writes `transform(input)` and exits with `code`. */
function fakeLaunch(
  calls: Call[],
  behave: { code?: number; fail?: Error; transform?: (input: Buffer) => Buffer } = {},
): Launch {
  return (command, args, env) => {
    calls.push({ command, args, env });
    const child = new EventEmitter() as EventEmitter & LaunchedProcess;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(child, { stdin, stdout, stderr });
    if (behave.fail) {
      queueMicrotask(() => {
        stdout.end();
        child.emit("error", behave.fail);
      });
      return child;
    }
    const chunks: Buffer[] = [];
    stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    stdin.on("end", () => {
      const input = Buffer.concat(chunks);
      stderr.end("secret diagnostics");
      stdout.end((behave.transform ?? ((b: Buffer) => Buffer.from(b).reverse()))(input));
      stdout.on("end", () => child.emit("close", behave.code ?? 0));
    });
    return child;
  };
}

describe("ageEncryptor", () => {
  it("encrypts through `age --encrypt --recipient` into a new 0600 file", async () => {
    const calls: Call[] = [];
    const target = join(temp(), "main.dump.age");
    const encryptor = ageEncryptor({ launch: fakeLaunch(calls), recipient: RECIPIENT });
    await encryptor.encrypt(Readable.from([Buffer.from("PGDMP plain")]), target);
    expect(calls).toEqual([
      { command: "age", args: ["--encrypt", "--recipient", RECIPIENT], env: {} },
    ]);
    expect(readFileSync(target, "utf8")).toBe("nialp PMDGP");
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(encryptor.kind).toBe("age");
  });

  it.each([
    [undefined, "recipient_missing"],
    ["", "recipient_missing"],
    ["age1short", "recipient_invalid"],
    [`AGE1${"q".repeat(58)}`, "recipient_invalid"],
    [`age1${"b".repeat(58)}`, "recipient_invalid"],
    [`${RECIPIENT} -o /etc/passwd`, "recipient_invalid"],
  ])(
    "refuses recipient %j with %s before starting anything or writing a file",
    async (recipient, code) => {
      const calls: Call[] = [];
      const target = join(temp(), "main.dump.age");
      const encryptor = ageEncryptor({ launch: fakeLaunch(calls), recipient });
      await expect(encryptor.encrypt(Readable.from(["plain"]), target)).rejects.toMatchObject({
        code,
      });
      expect(calls).toEqual([]);
      expect(existsSync(target)).toBe(false);
    },
  );

  it("removes the file when age exits non-zero", async () => {
    const target = join(temp(), "main.dump.age");
    const encryptor = ageEncryptor({ launch: fakeLaunch([], { code: 1 }), recipient: RECIPIENT });
    await expect(encryptor.encrypt(Readable.from(["plain"]), target)).rejects.toEqual(
      new BackupError("encrypt_failed"),
    );
    expect(existsSync(target)).toBe(false);
  });

  it("removes the file when age cannot start", async () => {
    const target = join(temp(), "main.dump.age");
    const launch = fakeLaunch([], { fail: new Error("spawn age ENOENT") });
    const encryptor = ageEncryptor({ launch, recipient: RECIPIENT });
    await expect(encryptor.encrypt(Readable.from(["plain"]), target)).rejects.toMatchObject({
      code: "encrypt_failed",
    });
    expect(existsSync(target)).toBe(false);
  });

  it("never overwrites or removes an existing file", async () => {
    const calls: Call[] = [];
    const target = join(temp(), "main.dump.age");
    writeFileSync(target, "older copy");
    const encryptor = ageEncryptor({ launch: fakeLaunch(calls), recipient: RECIPIENT });
    await expect(encryptor.encrypt(Readable.from(["plain"]), target)).rejects.toMatchObject({
      code: "encrypt_failed",
    });
    expect(calls).toEqual([]);
    expect(readFileSync(target, "utf8")).toBe("older copy");
  });

  it("decrypts through `age --decrypt --identity` into the given stream", async () => {
    const calls: Call[] = [];
    const dir = temp();
    writeFileSync(join(dir, "main.dump.age"), "nialp");
    const encryptor = ageEncryptor({ launch: fakeLaunch(calls), identityFile: "/keys/backup.txt" });
    const out = new PassThrough();
    const read: Buffer[] = [];
    out.on("data", (chunk: Buffer) => read.push(chunk));
    await encryptor.decrypt(join(dir, "main.dump.age"), out);
    expect(Buffer.concat(read).toString()).toBe("plain");
    expect(calls).toEqual([
      { command: "age", args: ["--decrypt", "--identity", "/keys/backup.txt"], env: {} },
    ]);
  });

  it("settles when the destination closes early on a large output (Codex P1 on #1075)", async () => {
    const dir = temp();
    writeFileSync(join(dir, "big.age"), "x");
    // age answers 16 MiB and exits only when all of it has been read.
    const big = Buffer.alloc(16 * 1024 * 1024, 1);
    const encryptor = ageEncryptor({
      launch: fakeLaunch([], { transform: () => big }),
      identityFile: "/k",
    });
    // pg_restore that exits after its first chunk: its stdin closes.
    const restore = new PassThrough({ highWaterMark: 1024 });
    restore.once("data", () => restore.destroy());
    restore.on("error", () => {});
    await expect(encryptor.decrypt(join(dir, "big.age"), restore)).resolves.toBeUndefined();
  });

  it("refuses to decrypt without an identity and fails on a non-zero exit", async () => {
    const dir = temp();
    writeFileSync(join(dir, "f"), "x");
    const calls: Call[] = [];
    await expect(
      ageEncryptor({ launch: fakeLaunch(calls) }).decrypt(join(dir, "f"), new PassThrough()),
    ).rejects.toMatchObject({ code: "identity_missing" });
    expect(calls).toEqual([]);
    const failing = ageEncryptor({ launch: fakeLaunch([], { code: 1 }), identityFile: "/k" });
    await expect(failing.decrypt(join(dir, "f"), new PassThrough())).rejects.toMatchObject({
      code: "decrypt_failed",
    });
  });

  it("reads recipient and identity from the environment by name", async () => {
    const calls: Call[] = [];
    const encryptor = ageEncryptorFromEnv(
      { [AGE_RECIPIENT_ENV]: RECIPIENT, [AGE_IDENTITY_ENV]: "/keys/id.txt" },
      fakeLaunch(calls),
    );
    await encryptor.encrypt(Readable.from(["x"]), join(temp(), "a"));
    const dir = temp();
    writeFileSync(join(dir, "b"), "x");
    await encryptor.decrypt(join(dir, "b"), new PassThrough().resume());
    expect(calls.map((call) => call.args.at(-1))).toEqual([RECIPIENT, "/keys/id.txt"]);
    await expect(
      ageEncryptorFromEnv({}, fakeLaunch([])).encrypt(Readable.from(["x"]), join(temp(), "c")),
    ).rejects.toMatchObject({ code: "recipient_missing" });
  });
});
