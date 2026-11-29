// POG-BACKUP: the backup and restore commands refuse unusable settings with
// exit 2 before any process starts or any file is written.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  AGE_IDENTITY_ENV,
  AGE_RECIPIENT_ENV,
  RESTORE_CONFIRM_ENV,
  type Launch,
} from "../../../server/backup/index.ts";
import { BACKUP_DIR_ENV, main as backup, urlEnvOf } from "./backup.ts";
import { splitPassword } from "./launch.ts";
import { RESTORE_URL_ENV, main as restore } from "./restore.ts";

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
    ["DUCTURA_BACKUP_DIR", undefined],
    ["DUCTURA_BACKUP_URL_LOGS", undefined],
    ["DUCTURA_BACKUP_URL_MAIN", "not a url"],
    ["DUCTURA_BACKUP_URL_MAIN", "mysql://u@localhost/db"],
    ["DUCTURA_BACKUP_RETENTION_DAYS", "0"],
    ["DUCTURA_BACKUP_RETENTION_DAYS", "7 days"],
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
