// POG-BACKUP-S3: the offsite copy over real HTTP against the fake S3
// (./fake-s3.ts), which checks every signature with @smithy/signature-v4 and
// refuses a body that differs from its signed SHA-256. Invented data only.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Transform } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import {
  AGE_RECIPIENT_ENV,
  BackupError,
  S3_OFFSITE_ENV,
  s3OffsiteFromEnv,
  uploadBackupSet,
  type Launch,
  type LaunchedProcess,
  type S3OffsiteDestination,
} from "../../../server/backup/index.ts";
import { startFakeS3, type FakeS3, type FakeS3Options } from "./fake-s3.ts";
import { BACKUP_DIR_ENV, main as backup, urlEnvOf } from "./backup.ts";
import { main as upload } from "./upload.ts";

const SECRET = "invented-secret/Key+0123456789";
const KEY_ID = "INVENTEDKEYID0001";
const SET = "ductura-backup-20261129T031500Z";
const NOW = new Date("2026-11-29T03:20:00Z");

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function localSet(name = SET): string {
  const root = mkdtempSync(join(tmpdir(), "offsite-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const set = join(root, name);
  mkdirSync(set);
  const databases = ["main", "logs", "legal"].map((db) => {
    const content = Buffer.from(`invented ciphertext of ${db} `.repeat(200));
    writeFileSync(join(set, `${db}.dump.age`), content);
    return {
      name: db,
      file: `${db}.dump.age`,
      sha256: createHash("sha256").update(content).digest("hex"),
      bytes: content.length,
      dbmateVersion: "20261221090000",
      durationMs: 12,
    };
  });
  const manifest = {
    format: "ductura-backup-v1",
    createdAt: "2026-11-29T03:15:00.000Z",
    encryption: "age",
    databases,
  };
  writeFileSync(join(set, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return set;
}

async function fake(options: Partial<FakeS3Options> = {}): Promise<FakeS3> {
  const s3 = await startFakeS3({
    bucket: "ductura-kopije",
    region: "eu-central-1",
    accessKeyId: KEY_ID,
    secretAccessKey: SECRET,
    ...options,
  });
  cleanup.push(() => s3.close());
  return s3;
}

function env(s3: FakeS3, extra: Record<string, string> = {}): Record<string, string> {
  return {
    [S3_OFFSITE_ENV.endpoint]: s3.endpoint,
    [S3_OFFSITE_ENV.bucket]: "ductura-kopije",
    [S3_OFFSITE_ENV.region]: "eu-central-1",
    [S3_OFFSITE_ENV.accessKeyId]: KEY_ID,
    [S3_OFFSITE_ENV.secretAccessKey]: SECRET,
    ...extra,
  };
}

function destination(s3: FakeS3, extra: Record<string, string> = {}): S3OffsiteDestination {
  const config = s3OffsiteFromEnv(env(s3, extra));
  if (config.state !== "on") throw new Error("expected on");
  return config.destination;
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof BackupError ? error.code : `not a BackupError: ${String(error)}`;
  }
  return "resolved";
}

const FILES = ["main.dump.age", "logs.dump.age", "legal.dump.age", "manifest.json"];

describe("uploadBackupSet", () => {
  it("uploads every object, the manifest last, and reads each one back", async () => {
    const s3 = await fake();
    const set = localSet();
    const result = await uploadBackupSet({
      set,
      destination: destination(s3),
      now: () => NOW,
      retryDelaysMs: [],
    });
    expect(result).toMatchObject({
      location: `ductura/${SET}/`,
      objects: 4,
      verified: true,
      removed: [],
    });
    expect([...s3.objects.keys()].sort()).toEqual(
      FILES.map((file) => `ductura/${SET}/${file}`).sort(),
    );
    const puts = s3.requests.filter((r) => r.method === "PUT").map((r) => r.key);
    expect(puts).toEqual(FILES.map((file) => `ductura/${SET}/${file}`));
    const gets = s3.requests.filter((r) => r.method === "GET" && r.key !== "").map((r) => r.key);
    expect(gets).toEqual(puts);
    // The verify step comes only after every PUT.
    const lastPut = s3.requests.findLastIndex((r) => r.method === "PUT");
    const firstGet = s3.requests.findIndex((r) => r.method === "GET");
    expect(firstGet).toBeGreaterThan(lastPut);
    expect(result.bytes).toBe([...s3.objects.values()].reduce((sum, b) => sum + b.length, 0));
  });

  it("sends the parts of the stored files before the manifest, and nothing when one is changed", async () => {
    const s3 = await fake();
    const set = localSet();
    const content = Buffer.from("invented ciphertext of files");
    const part = {
      file: "files_001.dump.age",
      sha256: createHash("sha256").update(content).digest("hex"),
      bytes: content.length,
      count: 1,
    };
    writeFileSync(join(set, part.file), content);
    const path = join(set, "manifest.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as object;
    const files = { count: 1, parts: [part], durationMs: 3 };
    writeFileSync(path, JSON.stringify({ ...manifest, files }));
    const upload = () =>
      uploadBackupSet({ set, destination: destination(s3), now: () => NOW, retryDelaysMs: [] });
    expect(await upload()).toMatchObject({ objects: 5, verified: true });
    const puts = s3.requests.filter((r) => r.method === "PUT").map((r) => r.key.split("/").at(-1));
    expect(puts.slice(-2)).toEqual([part.file, "manifest.json"]);

    s3.requests.length = 0;
    writeFileSync(join(set, part.file), "changed");
    await expect(upload()).rejects.toMatchObject({ code: "checksum_mismatch" });
    expect(s3.requests.filter((r) => r.method === "PUT")).toEqual([]);
  });

  it("removes only offsite sets older than the retention, page by page", async () => {
    const s3 = await fake({ pageSize: 2 });
    const old = (set: string, prefix = "ductura") => {
      for (const file of ["main.dump.age", "manifest.json"]) {
        s3.objects.set(`${prefix}/${set}/${file}`, Buffer.from("old"));
      }
    };
    old("ductura-backup-20261001T031500Z"); // 59 days: expired
    old("ductura-backup-20261029T031500Z"); // 31 days: expired
    old("ductura-backup-20261030T040000Z"); // under 30 days: kept
    old("ductura-backup-20260101T000000Z", "drugo"); // another prefix: never
    old("ductura-backup-stari"); // not a set name: never
    // A file of another shape inside an expired set is never deleted.
    s3.objects.set("ductura/ductura-backup-20261001T031500Z/biljeska.txt", Buffer.from("x"));
    s3.objects.set("ductura/biljeska.txt", Buffer.from("x"));
    const result = await uploadBackupSet({
      set: localSet(),
      destination: destination(s3),
      now: () => NOW,
      retryDelaysMs: [],
    });
    expect(result.removed).toEqual([
      "ductura-backup-20261001T031500Z",
      "ductura-backup-20261029T031500Z",
    ]);
    expect([...s3.objects.keys()].filter((k) => k.includes("202610")).sort()).toEqual([
      "ductura/ductura-backup-20261001T031500Z/biljeska.txt",
      "ductura/ductura-backup-20261030T040000Z/main.dump.age",
      "ductura/ductura-backup-20261030T040000Z/manifest.json",
    ]);
    expect(s3.objects.has("drugo/ductura-backup-20260101T000000Z/main.dump.age")).toBe(true);
    expect(s3.objects.has("ductura/ductura-backup-stari/main.dump.age")).toBe(true);
    expect(s3.objects.has("ductura/biljeska.txt")).toBe(true);
    expect([...s3.objects.keys()].filter((k) => k.includes("20261001"))).toEqual([
      "ductura/ductura-backup-20261001T031500Z/biljeska.txt",
    ]);
    expect(
      s3.requests
        .filter((r) => r.method === "DELETE")
        .map((r) => r.key)
        .sort(),
    ).toEqual([
      "ductura/ductura-backup-20261001T031500Z/main.dump.age",
      "ductura/ductura-backup-20261001T031500Z/manifest.json",
      "ductura/ductura-backup-20261029T031500Z/main.dump.age",
      "ductura/ductura-backup-20261029T031500Z/manifest.json",
    ]);
    expect(s3.objects.has(`ductura/${SET}/manifest.json`)).toBe(true);
    // Paging used the continuation token of the store.
    expect(s3.requests.some((r) => r.query["continuation-token"] !== undefined)).toBe(true);
  });

  it("keeps a shorter offsite retention of its own", async () => {
    const s3 = await fake();
    s3.objects.set("ductura/ductura-backup-20261120T031500Z/manifest.json", Buffer.from("old"));
    const result = await uploadBackupSet({
      set: localSet(),
      destination: destination(s3, { [S3_OFFSITE_ENV.retentionDays]: "7" }),
      now: () => NOW,
      retryDelaysMs: [],
    });
    expect(result.removed).toEqual(["ductura-backup-20261120T031500Z"]);
  });

  it("with retention off lists nothing and deletes nothing: the bucket's rule expires sets", async () => {
    const s3 = await fake();
    s3.objects.set("ductura/ductura-backup-20261001T031500Z/manifest.json", Buffer.from("old"));
    const result = await uploadBackupSet({
      set: localSet(),
      destination: destination(s3, { [S3_OFFSITE_ENV.retentionDays]: "off" }),
      now: () => NOW,
      retryDelaysMs: [],
    });
    expect(result).toMatchObject({ verified: true, removed: [] });
    expect(s3.objects.has("ductura/ductura-backup-20261001T031500Z/manifest.json")).toBe(true);
    expect(s3.requests.filter((r) => r.method === "DELETE")).toEqual([]);
    expect(s3.requests.filter((r) => r.query["list-type"] !== undefined)).toEqual([]);
  });

  it("fails the check when the store returns other bytes, and removes nothing old", async () => {
    const s3 = await fake({
      store: (key, body) => (key.endsWith("logs.dump.age") ? body.subarray(1) : body),
    });
    s3.objects.set("ductura/ductura-backup-20261001T031500Z/manifest.json", Buffer.from("old"));
    const code = await failure(
      uploadBackupSet({
        set: localSet(),
        destination: destination(s3),
        now: () => NOW,
        retryDelaysMs: [],
      }),
    );
    expect(code).toBe("s3_verify_failed");
    expect(s3.objects.has("ductura/ductura-backup-20261001T031500Z/manifest.json")).toBe(true);
    expect(s3.requests.some((r) => r.method === "DELETE")).toBe(false);
  });

  it("fails the check when an object is missing on read", async () => {
    const s3 = await fake({
      intercept: (r) => (r.method === "GET" && r.key.endsWith("manifest.json") ? 404 : null),
    });
    const code = await failure(
      uploadBackupSet({
        set: localSet(),
        destination: destination(s3),
        now: () => NOW,
        retryDelaysMs: [],
      }),
    );
    expect(code).toBe("s3_verify_failed");
  });

  it("reads a body again when the connection breaks while it is read", async () => {
    let breaks = 1;
    const s3 = await fake({
      breakBody: (r) => r.key.endsWith("main.dump.age") && breaks-- > 0,
    });
    const result = await uploadBackupSet({
      set: localSet(),
      destination: destination(s3),
      now: () => NOW,
      retryDelaysMs: [0, 0],
    });
    expect(result.verified).toBe(true);
    const reads = s3.requests.filter((r) => r.method === "GET" && r.key.endsWith("main.dump.age"));
    expect(reads).toHaveLength(2);
  });

  it("fails the check when every read of a body breaks", async () => {
    const s3 = await fake({ breakBody: (r) => r.key.endsWith("main.dump.age") });
    const code = await failure(
      uploadBackupSet({
        set: localSet(),
        destination: destination(s3),
        now: () => NOW,
        retryDelaysMs: [0],
      }),
    );
    expect(code).toBe("s3_verify_failed");
    expect(
      s3.requests.filter((r) => r.method === "GET" && r.key.endsWith("main.dump.age")),
    ).toHaveLength(2);
  });

  it("retries a 5xx answer and then succeeds", async () => {
    let failures = 2;
    const s3 = await fake({
      intercept: (r) =>
        r.method === "PUT" && r.key.endsWith("main.dump.age") && failures-- > 0 ? 503 : null,
    });
    const result = await uploadBackupSet({
      set: localSet(),
      destination: destination(s3),
      now: () => NOW,
      retryDelaysMs: [0, 0],
    });
    expect(result.verified).toBe(true);
    expect(
      s3.requests.filter((r) => r.method === "PUT" && r.key.endsWith("main.dump.age")),
    ).toHaveLength(3);
  });

  it("gives up after the last retry and never retries a 4xx answer", async () => {
    const always = await fake({ intercept: (r) => (r.method === "PUT" ? 500 : null) });
    expect(
      await failure(
        uploadBackupSet({
          set: localSet(),
          destination: destination(always),
          now: () => NOW,
          retryDelaysMs: [0],
        }),
      ),
    ).toBe("s3_upload_failed");
    expect(always.requests.filter((r) => r.method === "PUT")).toHaveLength(2);
    const denied = await fake({ intercept: (r) => (r.method === "PUT" ? 403 : null) });
    expect(
      await failure(
        uploadBackupSet({
          set: localSet(),
          destination: destination(denied),
          now: () => NOW,
          retryDelaysMs: [0, 0],
        }),
      ),
    ).toBe("s3_upload_failed");
    expect(denied.requests.filter((r) => r.method === "PUT")).toHaveLength(1);
  });

  it("is refused by the store with wrong keys", async () => {
    const s3 = await fake();
    const code = await failure(
      uploadBackupSet({
        set: localSet(),
        destination: destination(s3, { [S3_OFFSITE_ENV.secretAccessKey]: "wrong-invented-secret" }),
        now: () => NOW,
        retryDelaysMs: [],
      }),
    );
    expect(code).toBe("s3_upload_failed");
    expect(s3.objects.size).toBe(0);
  });

  it("never uploads a local file that no longer matches its manifest", async () => {
    const s3 = await fake();
    const set = localSet();
    writeFileSync(join(set, "logs.dump.age"), "changed after the backup");
    expect(
      await failure(
        uploadBackupSet({ set, destination: destination(s3), now: () => NOW, retryDelaysMs: [] }),
      ),
    ).toBe("checksum_mismatch");
    expect(s3.requests).toEqual([]);
  });

  it("refuses a directory that is not a set, before any request", async () => {
    const s3 = await fake();
    const set = localSet("not-a-set");
    expect(
      await failure(uploadBackupSet({ set, destination: destination(s3), retryDelaysMs: [] })),
    ).toBe("manifest_invalid");
    expect(s3.requests).toEqual([]);
  });

  it("reports a listing the store refuses as a retention failure, after a verified upload", async () => {
    const s3 = await fake({ intercept: (r) => (r.query["list-type"] === "2" ? 403 : null) });
    const code = await failure(
      uploadBackupSet({
        set: localSet(),
        destination: destination(s3),
        now: () => NOW,
        retryDelaysMs: [],
      }),
    );
    expect(code).toBe("s3_retention_failed");
    expect(s3.objects.has(`ductura/${SET}/manifest.json`)).toBe(true);
  });
});

describe("backup:upload", () => {
  it("uploads an existing set and prints counts only", async () => {
    const s3 = await fake();
    const lines: string[] = [];
    const code = await upload([localSet()], env(s3), (line) => lines.push(line), {
      now: () => NOW,
      retryDelaysMs: [],
    });
    expect(code).toBe(0);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      ok: true,
      objects: 4,
      verified: true,
      removed: 0,
    });
    expect(lines.join("\n")).not.toContain(SECRET);
    expect(lines.join("\n")).not.toContain(s3.endpoint);
  });

  it("exits 1 with a closed code when the check fails", async () => {
    const s3 = await fake({ store: (_, body) => Buffer.concat([body, Buffer.from("x")]) });
    const lines: string[] = [];
    expect(
      await upload([localSet()], env(s3), (line) => lines.push(line), { retryDelaysMs: [] }),
    ).toBe(1);
    expect(JSON.parse(lines[0] ?? "")).toEqual({ ok: false, problem: "s3_verify_failed" });
  });

  it.each([
    [[], "usage"],
    [["/a", "/b"], "usage"],
    [["/a"], "s3_config_invalid"],
  ])("exits 2 for %j without S3 or set and sends nothing", async (argv, shown) => {
    const lines: string[] = [];
    expect(await upload(argv, {}, (line) => lines.push(line))).toBe(2);
    expect(lines.join("\n")).toContain(shown);
  });
});

// psql answers a dbmate version, pg_dump a dump and age a XOR of its input:
// enough for the whole command without PostgreSQL or age.
const fakeTools: Launch = (command, args) => {
  const child = new EventEmitter() as EventEmitter & LaunchedProcess;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough() });
  stdout.on("end", () => queueMicrotask(() => child.emit("close", 0)));
  if (command === "age") {
    stdin
      .pipe(
        new Transform({
          transform(chunk: Buffer, _encoding, done) {
            done(null, Buffer.from(chunk.map((byte) => byte ^ 0x5a)));
          },
        }),
      )
      .pipe(stdout);
  } else {
    const db = args.find((arg) => arg.startsWith("--dbname="))?.slice(9) ?? "";
    queueMicrotask(() =>
      stdout.end(command === "psql" ? "20261221090000\n" : `PGDMP invented rows of ${db}`),
    );
  }
  return child;
};

describe("backup:create with the offsite copy", () => {
  function createEnv(s3: FakeS3 | null): Record<string, string> {
    const root = mkdtempSync(join(tmpdir(), "offsite-create-"));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    return {
      [BACKUP_DIR_ENV]: join(root, "sets"),
      [AGE_RECIPIENT_ENV]: `age1${"q".repeat(58)}`,
      [urlEnvOf("main")]: "postgres://ductus:secret-main@127.0.0.1:54329/ductura",
      [urlEnvOf("logs")]: "postgres://ductus@127.0.0.1:54330/ductus_logs",
      [urlEnvOf("legal")]: "postgres://ductus@127.0.0.1:54329/ductus_legal",
      ...(s3 === null ? {} : env(s3)),
    };
  }

  it("writes the local set, uploads it and reports the verified offsite copy", async () => {
    const s3 = await fake();
    const lines: string[] = [];
    const environment = createEnv(s3);
    const code = await backup(environment, (line) => lines.push(line), fakeTools, {
      retryDelaysMs: [],
    });
    expect(code).toBe(0);
    const out = JSON.parse(lines[0] ?? "");
    expect(out.ok).toBe(true);
    expect(out.offsite).toMatchObject({ objects: 4, verified: true, removed: 0 });
    const set = readdirSync(environment[BACKUP_DIR_ENV] ?? "")[0] ?? "";
    expect([...s3.objects.keys()].sort()).toEqual(
      FILES.map((file) => `ductura/${set}/${file}`).sort(),
    );
    // Only ciphertext leaves the server.
    for (const body of s3.objects.values()) expect(body.toString()).not.toContain("PGDMP");
    expect(lines.join("\n")).not.toContain(SECRET);
    expect(lines.join("\n")).not.toContain("secret-main");
  });

  it("reports the offsite copy as off without S3 variables", async () => {
    const lines: string[] = [];
    expect(await backup(createEnv(null), (line) => lines.push(line), fakeTools)).toBe(0);
    expect(JSON.parse(lines[0] ?? "").offsite).toBe("off");
  });

  it("exits 1 and keeps the local set when the offsite copy fails", async () => {
    const s3 = await fake({ intercept: (r) => (r.method === "PUT" ? 403 : null) });
    const lines: string[] = [];
    const environment = createEnv(s3);
    expect(
      await backup(environment, (line) => lines.push(line), fakeTools, { retryDelaysMs: [] }),
    ).toBe(1);
    const out = JSON.parse(lines[0] ?? "");
    expect(out).toMatchObject({ ok: false, problem: "s3_upload_failed", local: "kept" });
    expect(existsSync(join(out.set, "manifest.json"))).toBe(true);
  });

  it("exits 2 on a partial S3 configuration before anything starts", async () => {
    const environment: Record<string, string> = {
      ...createEnv(null),
      [S3_OFFSITE_ENV.bucket]: "ductura-kopije",
      [S3_OFFSITE_ENV.secretAccessKey]: SECRET,
    };
    const started: string[] = [];
    const lines: string[] = [];
    const code = await backup(
      environment,
      (line) => lines.push(line),
      (command) => {
        started.push(command);
        throw new Error("no process may start");
      },
    );
    expect(code).toBe(2);
    expect(started).toEqual([]);
    expect(existsSync(environment[BACKUP_DIR_ENV] ?? "")).toBe(false);
    expect(lines[0]).toBe(
      "backup refused: s3_config_invalid (DUCTURA_BACKUP_S3_ENDPOINT, DUCTURA_BACKUP_S3_REGION, DUCTURA_BACKUP_S3_ACCESS_KEY_ID)",
    );
    expect(lines.join("\n")).not.toContain(SECRET);
  });
});
