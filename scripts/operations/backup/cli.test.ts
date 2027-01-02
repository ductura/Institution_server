// POG-BACKUP: the backup and restore commands refuse unusable settings with
// exit 2 before any process starts or any file is written.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import {
  AGE_IDENTITY_ENV,
  AGE_RECIPIENT_ENV,
  ATTACHMENT_DIRECTORY_ENV,
  RESTORE_CONFIRM_ENV,
  S3_OFFSITE_ENV,
  ageEncryptor,
  type Launch,
  type LaunchedProcess,
} from "../../../server/backup/index.ts";
import {
  BACKUP_DIR_ENV,
  backupEncryptor,
  main as backup,
  parseAgeRecipients,
  REQUIRE_OFFSITE_ARG,
  urlEnvOf,
} from "./backup.ts";
import { splitPassword } from "./launch.ts";
import { RESTORE_FILES_ENV, RESTORE_URL_ENV, main as restore } from "./restore.ts";

const RECIPIENT = `age1${"q".repeat(58)}`;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(): { launch: Launch; started: string[]; lines: string[]; write: (l: string) => void } {
  const started: string[] = [];
  const lines: string[] = [];
  return {
    started,
    lines,
    write: (line) => lines.push(line),
    launch: (command) => {
      started.push(command);
      throw new Error("no process may start");
    },
  };
}

function backupEnv(directory: string): Record<string, string> {
  return {
    [BACKUP_DIR_ENV]: directory,
    [AGE_RECIPIENT_ENV]: RECIPIENT,
    [urlEnvOf("main")]: "postgres://ductus:secret-main@127.0.0.1:54329/ductura",
    [urlEnvOf("logs")]: "postgres://ductus@127.0.0.1:54330/ductus_logs",
    [urlEnvOf("legal")]: "postgres://ductus@127.0.0.1:54329/ductus_legal",
  };
}

describe("backup:create", () => {
  it("refuses a pooled address before anything starts, naming only the variable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "backup-cli-"));
    dirs.push(dir);
    const { launch, started, lines, write } = run();
    const env = {
      ...backupEnv(dir),
      [urlEnvOf("logs")]: "postgres://b:tajna@ep-x-pooler.eu-central-1.aws.neon.tech/ductus_logs",
    };
    expect(await backup(env, write, launch)).toBe(2);
    expect(lines).toEqual(["backup refused: url_pooled (DUCTURA_BACKUP_URL_LOGS)"]);
    expect(started).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("names one URL variable per database of scripts/db/databases.ts", () => {
    expect(["main", "logs", "legal"].map(urlEnvOf)).toEqual([
      "DUCTURA_BACKUP_URL_MAIN",
      "DUCTURA_BACKUP_URL_LOGS",
      "DUCTURA_BACKUP_URL_LEGAL",
    ]);
  });

  it.each([
    ["DUCTURA_BACKUP_AGE_RECIPIENT", undefined],
    ["DUCTURA_BACKUP_AGE_RECIPIENT", ""],
    ["DUCTURA_BACKUP_AGE_RECIPIENT", "age1short"],
    ["DUCTURA_BACKUP_AGE_RECIPIENT", " , "],
    ["DUCTURA_BACKUP_AGE_RECIPIENT", `${RECIPIENT},age1short`],
    ["DUCTURA_BACKUP_AGE_RECIPIENT", `${RECIPIENT},`],
    ["DUCTURA_BACKUP_AGE_RECIPIENT", `${RECIPIENT},,${RECIPIENT.replace(/q$/, "p")}`],
    ["DUCTURA_BACKUP_AGE_RECIPIENT", `${RECIPIENT}, ${RECIPIENT}`],
    ["DUCTURA_BACKUP_AGE_RECIPIENT", `${RECIPIENT};${RECIPIENT.replace(/q$/, "p")}`],
    ["DUCTURA_BACKUP_DIR", undefined],
    ["DUCTURA_BACKUP_URL_LOGS", undefined],
    ["DUCTURA_BACKUP_URL_MAIN", "not a url"],
    ["DUCTURA_BACKUP_URL_MAIN", "mysql://u@localhost/db"],
    ["DUCTURA_BACKUP_RETENTION_DAYS", "0"],
    ["DUCTURA_BACKUP_RETENTION_DAYS", "7 days"],
    ["DUCTURA_BACKUP_S3_RETENTION_DAYS", "never"],
    ["DUCTURA_BACKUP_S3_RETENTION_DAYS", "Off"],
  ])("exits 2 with %s=%j, starts nothing and writes nothing", async (name, value) => {
    const directory = join(mkdtempSync(join(tmpdir(), "backup-cli-")), "sets");
    dirs.push(directory);
    const env: Record<string, string | undefined> = { ...backupEnv(directory), [name]: value };
    const r = run();
    expect(await backup(env, r.write, r.launch)).toBe(2);
    expect(r.started).toEqual([]);
    expect(existsSync(directory)).toBe(false);
    expect(r.lines.join("\n")).not.toContain("secret-main");
  });

  // POGON-BACKUP-RASPORED: the Render cron job's disk is gone after the run.
  it("exits 2 under --require-offsite without an offsite destination", async () => {
    const directory = join(mkdtempSync(join(tmpdir(), "backup-cli-")), "sets");
    dirs.push(directory);
    const r = run();
    expect(await backup(backupEnv(directory), r.write, r.launch, {}, [REQUIRE_OFFSITE_ARG])).toBe(
      2,
    );
    expect(REQUIRE_OFFSITE_ARG).toBe("--require-offsite");
    expect(r.lines).toEqual([
      "backup refused: offsite_missing (DUCTURA_BACKUP_S3_ENDPOINT and the rest)",
    ]);
    expect(r.started).toEqual([]);
    expect(existsSync(directory)).toBe(false);
  });

  it("exits 2 when the attachment directory cannot be read, before anything starts (TEH-159)", async () => {
    const directory = mkdtempSync(join(tmpdir(), "backup-cli-"));
    dirs.push(directory);
    const sets = join(directory, "sets");
    const r = run();
    const env = { ...backupEnv(sets), [ATTACHMENT_DIRECTORY_ENV]: join(directory, "nema") };
    expect(await backup(env, r.write, r.launch)).toBe(2);
    expect(r.started).toEqual([]);
    expect(existsSync(sets)).toBe(false);
    expect(r.lines.join("\n")).toContain("files_unreadable");
    expect(r.lines.join("\n")).not.toContain("secret");
  });

  it("exits 2 on an argument it does not know", async () => {
    const directory = join(mkdtempSync(join(tmpdir(), "backup-cli-")), "sets");
    dirs.push(directory);
    const r = run();
    expect(await backup(backupEnv(directory), r.write, r.launch, {}, ["--require-ofsite"])).toBe(2);
    expect(r.lines).toEqual(["backup refused: argument_invalid"]);
    expect(r.started).toEqual([]);
  });

  it("goes past the offsite check under --require-offsite with a destination, retention off logged", async () => {
    const directory = join(mkdtempSync(join(tmpdir(), "backup-cli-")), "sets");
    dirs.push(directory);
    const r = run();
    // Built from pairs: the names are environment variables (naming-convention).
    const env = {
      ...backupEnv(directory),
      ...Object.fromEntries([
        [S3_OFFSITE_ENV.endpoint, "https://s3.eu-central-1.example.invalid"],
        [S3_OFFSITE_ENV.bucket, "ductura-kopije"],
        [S3_OFFSITE_ENV.region, "eu-central-1"],
        [S3_OFFSITE_ENV.accessKeyId, "INVENTEDKEYID0001"],
        [S3_OFFSITE_ENV.secretAccessKey, "invented-secret-value"],
        [S3_OFFSITE_ENV.retentionDays, "off"],
      ]),
    };
    // The launch refuses every process, so the run stops at the first dump (exit 1).
    expect(await backup(env, r.write, r.launch, {}, [REQUIRE_OFFSITE_ARG])).toBe(1);
    expect(r.lines[0]).toBe("backup offsite retention: off (left to the bucket's lifecycle rule)");
    expect(r.started.length).toBeGreaterThan(0);
    expect(r.lines.join("\n")).not.toContain("invented-secret-value");
  });
});

// POGON-BACKUP-DVA-PRIMATELJA: a minimal age v1 (X25519) over node:crypto, so
// the round trip runs where no age binary is installed (CI). Keys are made in
// the test; none is stored in the repository.
const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bech32Polymod(values: readonly number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= gen[i] ?? 0;
  }
  return chk >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const codes = [...hrp].map((c) => c.charCodeAt(0));
  return [...codes.map((c) => c >> 5), 0, ...codes.map((c) => c & 31)];
}

function convertBits(data: Iterable<number>, from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const value of data) {
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & ((1 << to) - 1));
    }
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & ((1 << to) - 1));
  return out;
}

function bech32Encode(hrp: string, bytes: Buffer): string {
  const words = convertBits(bytes, 8, 5, true);
  const mod = bech32Polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...checksum].map((w) => BECH32[w]).join("")}`;
}

function bech32Decode(text: string, hrp: string): Buffer {
  const lower = text.toLowerCase();
  if (!lower.startsWith(`${hrp}1`)) throw new Error("wrong bech32 prefix");
  const words = [...lower.slice(hrp.length + 1)].map((c) => BECH32.indexOf(c));
  if (words.includes(-1) || bech32Polymod([...hrpExpand(hrp), ...words]) !== 1) {
    throw new Error("bad bech32");
  }
  return Buffer.from(convertBits(words.slice(0, -6), 5, 8, false));
}

const PKCS8_X25519 = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI_X25519 = Buffer.from("302a300506032b656e032100", "hex");
const privateOf = (raw: Buffer): KeyObject =>
  createPrivateKey({ key: Buffer.concat([PKCS8_X25519, raw]), format: "der", type: "pkcs8" });
const publicOf = (raw: Buffer): KeyObject =>
  createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: "der", type: "spki" });
const rawPublic = (key: KeyObject): Buffer =>
  Buffer.from(createPublicKey(key).export({ format: "der", type: "spki" })).subarray(12);
const rawPrivate = (key: KeyObject): Buffer =>
  Buffer.from(key.export({ format: "der", type: "pkcs8" })).subarray(16);
const hkdf = (ikm: Buffer, salt: Buffer, info: string): Buffer =>
  Buffer.from(hkdfSync("sha256", ikm, salt, info, 32));
const b64 = (bytes: Buffer): string => bytes.toString("base64").replace(/=+$/, "");

function seal(key: Buffer, nonce: Buffer, plain: Buffer): Buffer {
  const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function open(key: Buffer, nonce: Buffer, sealed: Buffer): Buffer {
  const decipher = createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
  decipher.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
}

const X25519_INFO = "age-encryption.org/v1/X25519";
const CHUNK = 64 * 1024;
const chunkNonce = (i: number, last: boolean): Buffer => {
  const nonce = Buffer.alloc(12);
  nonce.writeUIntBE(i, 5, 6);
  nonce[11] = last ? 1 : 0;
  return nonce;
};

/** A test identity: the AGE-SECRET-KEY-1… line and its age1… recipient. */
function newIdentity(): { identity: string; recipient: string } {
  const { privateKey } = generateKeyPairSync("x25519");
  return {
    identity: bech32Encode("age-secret-key-", rawPrivate(privateKey)).toUpperCase(),
    recipient: bech32Encode("age", rawPublic(privateKey)),
  };
}

function ageEncrypt(recipients: readonly string[], plain: Buffer): Buffer {
  const fileKey = randomBytes(16);
  let header = "age-encryption.org/v1\n";
  for (const recipient of recipients) {
    const theirs = bech32Decode(recipient, "age");
    const { privateKey } = generateKeyPairSync("x25519");
    const share = rawPublic(privateKey);
    const shared = diffieHellman({ privateKey, publicKey: publicOf(theirs) });
    const wrapKey = hkdf(shared, Buffer.concat([share, theirs]), X25519_INFO);
    header += `-> X25519 ${b64(share)}\n${b64(seal(wrapKey, Buffer.alloc(12), fileKey))}\n`;
  }
  header += "---";
  const mac = createHmac("sha256", hkdf(fileKey, Buffer.alloc(0), "header")).update(header);
  const nonce = randomBytes(16);
  const payloadKey = hkdf(fileKey, nonce, "payload");
  const chunks: Buffer[] = [];
  const count = Math.max(1, Math.ceil(plain.length / CHUNK));
  for (let i = 0; i < count; i++) {
    const part = plain.subarray(i * CHUNK, (i + 1) * CHUNK);
    chunks.push(seal(payloadKey, chunkNonce(i, i === count - 1), part));
  }
  return Buffer.concat([Buffer.from(`${header} ${b64(mac.digest())}\n`), nonce, ...chunks]);
}

function ageDecrypt(identity: string, file: Buffer): Buffer {
  const mine = bech32Decode(identity, "age-secret-key-");
  const privateKey = privateOf(mine);
  const ownPublic = rawPublic(privateKey);
  const end = file.indexOf("\n---") + 4;
  const header = file.subarray(0, end).toString("latin1");
  const macEnd = file.indexOf("\n", end);
  const lines = header.split("\n");
  let fileKey: Buffer | null = null;
  for (let i = 1; i < lines.length - 1; i += 2) {
    const [arrow, type, share] = (lines[i] ?? "").split(" ");
    if (arrow !== "->" || type !== "X25519" || share === undefined) continue;
    const theirs = Buffer.from(share, "base64");
    const shared = diffieHellman({ privateKey, publicKey: publicOf(theirs) });
    const wrapKey = hkdf(shared, Buffer.concat([theirs, ownPublic]), X25519_INFO);
    try {
      fileKey = open(wrapKey, Buffer.alloc(12), Buffer.from(lines[i + 1] ?? "", "base64"));
      break;
    } catch {
      // not this recipient
    }
  }
  if (fileKey === null) throw new Error("no identity matched");
  const mac = createHmac("sha256", hkdf(fileKey, Buffer.alloc(0), "header")).update(header);
  if (b64(mac.digest()) !== file.subarray(end + 1, macEnd).toString("latin1")) {
    throw new Error("header MAC mismatch");
  }
  const nonce = file.subarray(macEnd + 1, macEnd + 17);
  const body = file.subarray(macEnd + 17);
  const payloadKey = hkdf(fileKey, nonce, "payload");
  const parts: Buffer[] = [];
  const count = Math.max(1, Math.ceil(body.length / (CHUNK + 16)));
  for (let i = 0; i < count; i++) {
    const sealed = body.subarray(i * (CHUNK + 16), (i + 1) * (CHUNK + 16));
    parts.push(open(payloadKey, chunkNonce(i, i === count - 1), sealed));
  }
  return Buffer.concat(parts);
}

/** An `age` process for the Launch: `--encrypt --recipient …` and `--decrypt --identity`. */
function testAge(calls: (readonly string[])[]): Launch {
  return (_command, args) => {
    calls.push(args);
    const child = new EventEmitter() as EventEmitter & LaunchedProcess;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(child, { stdin, stdout, stderr });
    const chunks: Buffer[] = [];
    stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    stdin.on("end", () => {
      const input = Buffer.concat(chunks);
      let output: Buffer;
      let code = 0;
      try {
        if (args[0] === "--encrypt") {
          const recipients = args.filter((_, i) => args[i - 1] === "--recipient");
          if (args.length !== 1 + 2 * recipients.length) throw new Error("bad arguments");
          output = ageEncrypt(recipients, input);
        } else {
          const identity = readFileSync(args[2] ?? "", "utf8").trim();
          output = ageDecrypt(identity, input);
        }
      } catch {
        output = Buffer.alloc(0);
        code = 1;
      }
      stderr.end();
      stdout.end(output);
      stdout.on("end", () => child.emit("close", code));
    });
    return child;
  };
}

function collect(): { sink: PassThrough; bytes: () => Buffer } {
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on("data", (chunk: Buffer) => chunks.push(chunk));
  return { sink, bytes: () => Buffer.concat(chunks) };
}

describe("backup:create with several age recipients (POGON-BACKUP-DVA-PRIMATELJA)", () => {
  it("reads one or more comma-separated keys and refuses any bad, empty or repeated one", () => {
    const a = newIdentity().recipient;
    const b = newIdentity().recipient;
    expect(parseAgeRecipients(a)).toEqual([a]);
    expect(parseAgeRecipients(`${a},${b}`)).toEqual([a, b]);
    expect(parseAgeRecipients(` ${a} ,\t${b} `)).toEqual([a, b]);
    for (const bad of [`${a},`, `,${a}`, `${a},${a}`, `${a} ${b}`, `${a},${b.toUpperCase()}`]) {
      expect(parseAgeRecipients(bad)).toBeNull();
    }
  });

  it("goes past the recipient check with two valid keys", async () => {
    const r = run();
    const env = {
      ...backupEnv("/unused"),
      [BACKUP_DIR_ENV]: undefined,
      [AGE_RECIPIENT_ENV]: `${newIdentity().recipient},${newIdentity().recipient}`,
    };
    expect(await backup(env, r.write, r.launch)).toBe(2);
    expect(r.lines).toEqual([`backup refused: directory_missing (${BACKUP_DIR_ENV})`]);
    expect(r.started).toEqual([]);
  });

  it("encrypts one copy that each of the two private keys restores on its own", async () => {
    const dir = mkdtempSync(join(tmpdir(), "backup-two-"));
    dirs.push(dir);
    const owner = newIdentity();
    const emergency = newIdentity();
    const stranger = newIdentity();
    const files = { owner, emergency, stranger };
    for (const [name, id] of Object.entries(files)) {
      writeFileSync(join(dir, `${name}.txt`), `${id.identity}\n`, { mode: 0o600 });
    }
    const recipients = parseAgeRecipients(`${owner.recipient}, ${emergency.recipient}`);
    expect(recipients).not.toBeNull();
    const calls: (readonly string[])[] = [];
    const launch = testAge(calls);
    // More than one payload chunk, so the stream is exercised past 64 KiB.
    const plain = Buffer.concat([
      Buffer.from("izmisljena kopija demo-baze\n"),
      randomBytes(70_000),
    ]);
    const target = join(dir, "main.dump.age");
    await backupEncryptor(launch, recipients ?? []).encrypt(Readable.from([plain]), target);
    expect(calls).toEqual([
      ["--encrypt", "--recipient", owner.recipient, "--recipient", emergency.recipient],
    ]);
    expect(readFileSync(target).includes(plain.subarray(0, 24))).toBe(false);

    for (const name of ["owner", "emergency"]) {
      const out = collect();
      await ageEncryptor({ launch, identityFile: join(dir, `${name}.txt`) }).decrypt(
        target,
        out.sink,
      );
      expect(out.bytes().equals(plain)).toBe(true);
    }
    const out = collect();
    await expect(
      ageEncryptor({ launch, identityFile: join(dir, "stranger.txt") }).decrypt(target, out.sink),
    ).rejects.toMatchObject({ code: "decrypt_failed" });
  });

  it("keeps the single-key call unchanged", async () => {
    const dir = mkdtempSync(join(tmpdir(), "backup-one-"));
    dirs.push(dir);
    const only = newIdentity();
    const calls: (readonly string[])[] = [];
    await backupEncryptor(testAge(calls), [only.recipient]).encrypt(
      Readable.from([Buffer.from("x")]),
      join(dir, "c"),
    );
    expect(calls).toEqual([["--encrypt", "--recipient", only.recipient]]);
  });
});

describe("backup:restore", () => {
  const env = {
    [RESTORE_URL_ENV]: "postgres://ductus:secret@db.example.com:5432/ductura",
    [AGE_IDENTITY_ENV]: "/keys/id.txt",
  };

  it.each([
    [[], env],
    [["/sets/a"], env],
    [["/sets/a", "main", "extra"], env],
    [["/sets/a", "main", "--force"], env],
    [["/sets/a", "main"], { ...env, [RESTORE_URL_ENV]: undefined }],
    [["/sets/a", "main"], { ...env, [AGE_IDENTITY_ENV]: undefined }],
  ])("exits 2 for %j", async (argv, environment) => {
    const r = run();
    expect(await restore(argv, environment, r.write, r.launch)).toBe(2);
    expect(r.started).toEqual([]);
  });

  it("refuses a remote target without --remote and confirmation, with exit 2", async () => {
    for (const [argv, confirm, problem] of [
      [["/sets/a", "main"], "ductura", "target_not_local"],
      [["/sets/a", "main", "--remote"], undefined, "remote_not_confirmed"],
      [["/sets/a", "main", "--remote"], "ductus_logs", "remote_not_confirmed"],
    ] as const) {
      const r = run();
      const code = await restore(
        argv,
        { ...env, [RESTORE_CONFIRM_ENV]: confirm },
        r.write,
        r.launch,
      );
      expect(code).toBe(2);
      expect(r.started).toEqual([]);
      expect(JSON.parse(r.lines[0] ?? "")).toEqual({ ok: false, problem });
      expect(r.lines.join("\n")).not.toContain("secret");
    }
  });
});

describe("backup:restore of the stored files (TEH-159)", () => {
  const files = { [RESTORE_FILES_ENV]: "/vraceno", [AGE_IDENTITY_ENV]: "/keys/id.txt" };
  it.each([
    [["/sets/a", "files"], { ...files, [RESTORE_FILES_ENV]: undefined }, "usage"],
    // A database URL is not a place for files.
    [["/sets/a", "files"], { [RESTORE_URL_ENV]: "postgres://localhost/x" }, "usage"],
    [["/sets/a", "files", "--remote"], files, "usage"],
    [["/sets/a", "files"], { ...files, [AGE_IDENTITY_ENV]: undefined }, "identity_missing"],
    [["/sets/a", "files"], files, "manifest_invalid"],
  ])("exits 2 for %j with %j: %s", async (argv, environment, shown) => {
    const r = run();
    expect(await restore(argv, environment, r.write, r.launch)).toBe(2);
    expect(r.started).toEqual([]);
    expect(r.lines.join("\n")).toContain(shown);
  });
});

describe("splitPassword", () => {
  it("takes the decoded password out of the URL", () => {
    expect(splitPassword("postgres://u:p%40ss%2Bw@localhost:5432/db?sslmode=disable")).toEqual({
      url: "postgres://u@localhost:5432/db?sslmode=disable",
      password: "p@ss+w",
    });
    expect(splitPassword("postgres://u@localhost/db")).toEqual({
      url: "postgres://u@localhost/db",
      password: undefined,
    });
    // libpq also reads ?password= (Codex P2 on #1075): it never stays in the URL.
    expect(splitPassword("postgres://u@localhost/db?password=s%40cret&sslmode=disable")).toEqual({
      url: "postgres://u@localhost/db?sslmode=disable",
      password: "s@cret",
    });
    expect(splitPassword("postgres://u:a@localhost/db?password=b")).toBeNull();
    expect(splitPassword("nope")).toBeNull();
    expect(splitPassword("postgres://u:%E0%A4%A@localhost/db")).toBeNull();
  });

  // libpq percent-decodes the query only; URLSearchParams would read `+` as a
  // space and re-encode the other parameters (Codex P2 on #1083).
  it("keeps a plus in a query password and the other parameters as written", () => {
    expect(splitPassword("postgres://u@localhost/db?password=a+b")).toEqual({
      url: "postgres://u@localhost/db",
      password: "a+b",
    });
    expect(
      splitPassword(
        "postgres://u@localhost/db?options=-c%20statement_timeout%3D5000&password=p%2Bq&sslmode=disable",
      ),
    ).toEqual({
      url: "postgres://u@localhost/db?options=-c%20statement_timeout%3D5000&sslmode=disable",
      password: "p+q",
    });
    expect(splitPassword("postgres://u@localhost/db?options=-c%20a%3Db+c")).toEqual({
      url: "postgres://u@localhost/db?options=-c%20a%3Db+c",
      password: undefined,
    });
    expect(splitPassword("postgres://u@localhost/db?pass%77ord=x")).toEqual({
      url: "postgres://u@localhost/db",
      password: "x",
    });
    expect(splitPassword("postgres://u@localhost/db?password=a&password=b")).toBeNull();
    expect(splitPassword("postgres://u@localhost/db?password=%E0%A4%A")).toBeNull();
  });

  it("refuses a URL with a fragment, which libpq would read as parameters", () => {
    expect(splitPassword("postgres://u@localhost/db#?host=prod.example.com")).toBeNull();
    expect(splitPassword("postgres://u@localhost/db?password=x#")).toBeNull();
  });
});
