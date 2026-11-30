// SRV-SQUAWK-CI (from Ductus squawk-migrations.test.mjs, DAN-319): Squawk lints
// only the forward SQL of new or changed migrations, with a pinned and
// re-verified binary, in a step that cannot pass silently. The real binary
// runs in CI on the two fixtures (the canary in main).
import assert from "node:assert/strict";
import {
  appendFileSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdtempSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import { POSTGRES_MAJOR } from "../ci/index.ts";
import { DATABASES } from "./databases.ts";
import {
  checkCanary,
  EXCLUDED_RULES,
  FIXTURES,
  HINT,
  INLINE_RULES,
  MIGRATION_NAME,
  PG_VERSION,
  pinFor,
  runSquawk,
  selectMigrations,
  sha256,
  SQUAWK,
  squawkArgs,
  upSection,
  verifyBinary,
  type Spawn,
} from "./squawk-migrations.ts";

const CI = readFileSync(".github/workflows/ci.yml", "utf8");
const migration = (up: string, down = "DROP TABLE a;"): string =>
  `-- header\n-- migrate:up\n${up}\n\n-- migrate:down\n${down}\n`;
const files = (entries: Record<string, string>): Map<string, Buffer> =>
  new Map(Object.entries(entries).map(([name, text]) => [name, Buffer.from(text)]));

// dbmate v2.36.0, pkg/dbmate/migration.go: upRegExp and downRegExp; the up
// block is the text from the up directive to the down directive.
const DBMATE_UP = /^--\s*migrate:up(\s*$|\s+\S+)/m;
const DBMATE_DOWN = /^--\s*migrate:down(\s*$|\s+\S+)/m;
const dbmateUp = (text: string): string =>
  text.slice(text.search(DBMATE_UP), text.search(DBMATE_DOWN));

// Migrations already on main that upSection refuses. Migrations are append-only
// (the ledger), and only new or changed ones are linted, so these are never
// linted; the list only keeps a new refusal from hiding here.
const REFUSED_ON_MAIN = [
  "db/main/migrations/20261121107000_submission_effective_due.sql",
  "db/main/migrations/20261201100100_submission_withdrawal.sql",
  "db/main/migrations/20261214140000_comment_revision.sql",
  "db/main/migrations/20261221110000_pgboss_v48.sql",
];

test("the linted part is dbmate's up block, never the down block", () => {
  const text = migration("CREATE TABLE a (id bigint);", "ALTER TABLE b DROP COLUMN c;");
  const forward = upSection(text);
  assert.ok(forward.includes("CREATE TABLE a"));
  assert.ok(!forward.includes("DROP COLUMN"));
  assert.equal(forward.slice(forward.indexOf("-- migrate:up")).trimEnd(), dbmateUp(text).trimEnd());
  // Line numbers stay those of the file: the header is kept as empty lines.
  assert.equal(forward.split("\n")[0], "");
  assert.equal(forward.split("\n")[2], "CREATE TABLE a (id bigint);");
  assert.equal(upSection(text.replaceAll("\n", "\r\n")), forward);
});

test("a header with a bare CR cannot open a block comment that hides the up block", () => {
  const text =
    "-- header\r/*\n-- migrate:up\nALTER TABLE public.t DROP COLUMN c;\n-- */\n-- migrate:down\nSELECT 1;\n";
  const forward = upSection(text);
  assert.ok(!forward.includes("/*"), forward);
  assert.ok(!forward.includes("header"), forward);
  assert.equal(forward, "\n-- migrate:up\nALTER TABLE public.t DROP COLUMN c;\n-- */\n");
});

test("every migration of every database parses as dbmate's up block, but the listed old ones", () => {
  const refused: string[] = [];
  let count = 0;
  for (const { migrationsDir } of DATABASES) {
    for (const name of readdirSync(migrationsDir)) {
      const file = `${migrationsDir}/${name}`;
      const text = readFileSync(file, "utf8");
      count += 1;
      let forward: string;
      try {
        forward = upSection(text);
      } catch {
        refused.push(file);
        continue;
      }
      assert.equal(
        forward.slice(forward.indexOf("-- migrate:up")).trimEnd(),
        dbmateUp(text).trimEnd(),
        file,
      );
    }
  }
  assert.ok(count > 300);
  assert.deepEqual(refused.sort(), REFUSED_ON_MAIN);
});

test("a directive shape where dbmate could differ is refused, never linted as empty", () => {
  const ok = "CREATE TABLE a (id bigint);";
  const shapes: Record<string, string> = {
    "no space": `--migrate:up\n${ok}\n-- migrate:down\n`,
    "upper case": `-- MIGRATE:UP\n${ok}\n-- migrate:down\n`,
    "trailing space": `-- migrate:up \n${ok}\n-- migrate:down\n`,
    "transaction:false": `-- migrate:up transaction:false\n${ok}\n-- migrate:down\n`,
    "up twice": `-- migrate:up\n${ok}\n-- migrate:up\n${ok}\n-- migrate:down\n`,
    "down twice": `-- migrate:up\n${ok}\n-- migrate:down\n-- migrate:down\n`,
    "down first": `-- migrate:down\nDROP TABLE a;\n-- migrate:up\n${ok}\n`,
    "no down": `-- migrate:up\n${ok}\n`,
    "no up": `${ok}\n-- migrate:down\n`,
    "in a $$ body": `-- migrate:up\nCREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$\n-- migrate:down\nSELECT 1 $$;\n-- migrate:down\n`,
    "in a string": `-- migrate:up\nSELECT '-- migrate:down';\n-- migrate:down\n`,
    "statement before up": `CREATE TYPE s AS ENUM ('a');\n-- migrate:up\n${ok}\n-- migrate:down\n`,
  };
  for (const [label, text] of Object.entries(shapes))
    assert.throws(() => upSection(text), Error, label);
});

test("only the listed squawk-ignore form and rules are accepted", () => {
  const drop = "DROP FUNCTION f(bigint);";
  assert.doesNotThrow(() => upSection(migration(`-- squawk-ignore ban-drop-function\n${drop}`)));
  assert.doesNotThrow(() =>
    upSection(
      migration(`    -- squawk-ignore ban-drop-constraint, constraint-missing-not-valid\n${drop}`),
    ),
  );
  const refused: Record<string, string> = {
    "unlisted rule": `-- squawk-ignore adding-field-with-default\n${drop}`,
    "canary rule": `-- squawk-ignore ${FIXTURES.badRule}\n${drop}`,
    "excluded rule inline": `-- squawk-ignore prefer-bigint-over-int\n${drop}`,
    "unlisted second rule": `-- squawk-ignore ban-drop-function, ban-drop-table\n${drop}`,
    "file wide": `-- squawk-ignore-file ban-drop-function\n${drop}`,
    bare: `-- squawk-ignore\n${drop}`,
    "block comment": `/* squawk-ignore ban-drop-function */\n${drop}`,
    "upper case": `-- SQUAWK-IGNORE ban-drop-function\n${drop}`,
    "no space after comma": `-- squawk-ignore ban-drop-function,ban-drop-constraint\n${drop}`,
    "trailing text": `${drop} -- squawk-ignore ban-drop-function`,
    "near miss": `-- squawk-ignore ban-drop-functions\n${drop}`,
    "prototype key": `-- squawk-ignore constructor\n${drop}`,
  };
  for (const [label, up] of Object.entries(refused)) {
    assert.throws(() => upSection(migration(up)), Error, label);
  }
});

test("no Squawk comment directive other than the listed squawk-ignore line is accepted", () => {
  const tx = "BEGIN;\nSELECT 1;\nCOMMIT;";
  const refused: Record<string, string> = {
    "line comment": `-- squawk-disable-assume-in-transaction\n${tx}`,
    "block comment": `/* squawk-disable-assume-in-transaction */\n${tx}`,
    "upper case": `-- SQUAWK-DISABLE-ASSUME-IN-TRANSACTION\n${tx}`,
    "enable counterpart": `-- squawk-enable-assume-in-transaction\n${tx}`,
    "next to a listed ignore": `-- squawk-ignore ban-drop-function\n-- squawk-disable-assume-in-transaction\nDROP FUNCTION f(bigint);`,
    "unknown directive": `-- squawk-whatever\n${tx}`,
  };
  for (const [label, up] of Object.entries(refused)) {
    assert.throws(() => upSection(migration(up)), Error, label);
  }
  assert.doesNotThrow(() => upSection(migration(tx)));
});

test("the exception lists are disjoint, each with a reason, and the canary rule is in neither", () => {
  for (const [rule, reason] of [
    ...Object.entries(EXCLUDED_RULES),
    ...Object.entries(INLINE_RULES),
  ]) {
    assert.match(rule, /^[a-z-]+$/);
    assert.ok(reason.length > 20, rule);
  }
  for (const rule of Object.keys(INLINE_RULES))
    assert.ok(!Object.hasOwn(EXCLUDED_RULES, rule), rule);
  assert.ok(!Object.hasOwn(EXCLUDED_RULES, FIXTURES.badRule));
  assert.ok(!Object.hasOwn(INLINE_RULES, FIXTURES.badRule));
  // Changing what is off for every migration is a reviewed change of this list.
  assert.deepEqual(Object.keys(EXCLUDED_RULES), [
    "require-lock-timeout",
    "require-statement-timeout",
    "prefer-bigint-over-int",
    "prefer-bigint-over-smallint",
  ]);
});

test("the failure hint names the inline form and every inline rule", () => {
  assert.ok(HINT.includes('"-- squawk-ignore <rule>[, <rule>]"'));
  const listed = HINT.split("\n")
    .filter((line) => line.startsWith("  "))
    .map((line) => line.trim());
  assert.deepEqual(listed, Object.keys(INLINE_RULES));
});

test("only migrations the base lacks or that differ from it are selected", () => {
  const base = files({ "20261001000000_a.sql": "a", "20261003000000_c.sql": "c" });
  const head = files({
    "20261001000000_a.sql": "a",
    "20261003000000_c.sql": "c changed",
    "20261002000000_older_than_c.sql": "new",
    "20261004000000_d.sql": "new",
  });
  assert.deepEqual(selectMigrations(head, base), [
    "20261002000000_older_than_c.sql",
    "20261003000000_c.sql",
    "20261004000000_d.sql",
  ]);
  assert.deepEqual(selectMigrations(base, base), []);
});

test("the selected set is the set dbmate applies; any other new file fails", () => {
  for (const name of [
    "20261101000000_a.sql",
    "1.sql",
    "20261101000000 a b.sql",
    "1--config=x.sql",
  ]) {
    assert.ok(MIGRATION_NAME.test(name), name);
    assert.deepEqual(selectMigrations(files({ [name]: "x" }), new Map()), [name]);
  }
  for (const name of ["a.sql", "-1.sql", "1.SQL", "1.sql.bak", "1_a.sql\nx", "README.md"]) {
    assert.ok(!MIGRATION_NAME.test(name), name);
    assert.throws(
      () => selectMigrations(files({ [name]: "x" }), new Map(), "db/logs/migrations"),
      /db\/logs\/migrations\/.* is not a file dbmate applies/s,
      name,
    );
  }
  // The name reaches Squawk only as one --stdin-filepath= argument, never as a path or option.
  const args = squawkArgs("/tmp/empty.toml", "db/main/migrations/1 --exclude=all.sql");
  assert.equal(args.at(-1), "--stdin-filepath=db/main/migrations/1 --exclude=all.sql");
  assert.ok(args.every((arg) => arg.startsWith("--")));
});

test("one pin per platform, refused elsewhere", () => {
  assert.match(SQUAWK.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(Object.keys(SQUAWK.assets), ["linux-x64", "win32-x64"]);
  for (const pin of Object.values(SQUAWK.assets)) assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  assert.equal(pinFor("linux", "x64").asset, "squawk-linux-x64");
  assert.equal(pinFor("win32", "x64").asset, "squawk-windows-x64.exe");
  for (const [platform, arch] of [
    ["darwin", "arm64"],
    ["linux", "arm64"],
    ["constructor", ""],
  ]) {
    assert.throws(() => pinFor(platform, arch), /is pinned for/);
  }
});

test("the binary is checked against the pin before every run", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "squawk-bin-"));
  try {
    const bin = path.join(dir, "squawk");
    writeFileSync(bin, "fake binary");
    const pin = sha256(Buffer.from("fake binary"));
    assert.doesNotThrow(() => verifyBinary(bin, pin));
    let calls = 0;
    const spawn: Spawn = () => ((calls += 1), { status: 0, stdout: "", stderr: "" });
    runSquawk({ binary: bin, sha256: pin, name: "x.sql", sql: "SELECT 1;\n", spawn });
    assert.equal(calls, 1);
    appendFileSync(bin, "\0");
    assert.throws(() => verifyBinary(bin, pin), /is not the pinned/);
    assert.throws(
      () => runSquawk({ binary: bin, sha256: pin, name: "x.sql", sql: "", spawn }),
      /is not the pinned/,
    );
    assert.equal(calls, 1, "a changed binary is never run");
    writeFileSync(bin, "");
    assert.throws(() => verifyBinary(bin, pin), /is not the pinned/);
    assert.throws(() => verifyBinary(path.join(dir, "missing"), pin));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fixed options, explicit empty config, no environment, empty working directory", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "squawk-run-"));
  try {
    const bin = path.join(dir, "squawk");
    writeFileSync(bin, "fake");
    const pin = sha256(Buffer.from("fake"));
    let seen:
      | {
          file: string;
          args: string[];
          env: object;
          input: string;
          config: string;
          cwdFiles: string[];
        }
      | undefined;
    const spawn: Spawn = (file, args, options) => {
      const config =
        args.find((arg) => arg.startsWith("--config="))?.slice("--config=".length) ?? "";
      seen = {
        file,
        args,
        env: options.env,
        input: options.input,
        config: readFileSync(config, "utf8"),
        cwdFiles: readdirSync(options.cwd),
      };
      return { status: 1, stdout: "x.sql:1:0: warning: a-rule\n", stderr: "" };
    };
    const result = runSquawk({
      binary: bin,
      sha256: pin,
      name: "x.sql",
      sql: "SELECT 1;\n",
      spawn,
    });
    assert.deepEqual(result, { status: 1, output: "x.sql:1:0: warning: a-rule\n" });
    assert.ok(seen);
    assert.equal(seen.file, bin);
    assert.deepEqual(seen.env, {});
    assert.equal(seen.input, "SELECT 1;\n");
    assert.equal(seen.config, "");
    assert.deepEqual(seen.cwdFiles, ["empty.squawk.toml"]);
    assert.ok(seen.args.includes("--assume-in-transaction"));
    assert.ok(seen.args.includes(`--pg-version=${PG_VERSION}`));
    assert.ok(seen.args.includes(`--exclude=${Object.keys(EXCLUDED_RULES).join(",")}`));
    assert.ok(!seen.args.some((arg) => /upload-to-github|^--include/.test(arg)));
    // A spawn failure (no binary, a timeout) is an error, not a pass.
    assert.throws(
      () =>
        runSquawk({
          binary: bin,
          sha256: pin,
          name: "x",
          sql: "",
          spawn: () => ({ error: new Error("ENOENT") }),
        }),
      /ENOENT/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(PG_VERSION, `${POSTGRES_MAJOR}.0`);
});

test("the canary passes only for exit 0 on the good fixture and exit 1 naming the rule on the bad one", () => {
  const good = { status: 0, output: "" };
  const bad = { status: 1, output: `bad.sql:5:25: warning: ${FIXTURES.badRule} Adding ...` };
  assert.deepEqual(checkCanary(good, bad), []);
  assert.equal(checkCanary({ status: 1, output: "x" }, bad).length, 1);
  assert.equal(checkCanary(good, { status: 1, output: "error: syntax-error" }).length, 1);
  assert.equal(checkCanary(good, { status: 127, output: FIXTURES.badRule }).length, 1);
  assert.equal(checkCanary(good, { status: 2, output: FIXTURES.badRule }).length, 1);
  assert.equal(checkCanary(good, { status: null, output: FIXTURES.badRule }).length, 1);
  assert.equal(checkCanary({ status: null, output: "" }, bad).length, 1);
});

test("the fixtures are outside what dbmate and pg_prove run, and parse", () => {
  for (const file of [FIXTURES.good, FIXTURES.bad]) {
    assert.ok(!file.startsWith("db/"), file);
    upSection(readFileSync(file, "utf8"));
  }
  const good = readFileSync(FIXTURES.good, "utf8");
  assert.match(good.slice(good.indexOf("-- migrate:down")), /DROP COLUMN/);
  assert.match(upSection(good), /-- squawk-ignore ban-drop-function\nDROP FUNCTION/);
  assert.match(readFileSync(FIXTURES.bad, "utf8"), /ADD COLUMN \w+ text NOT NULL;/);
});

const step = (): { start: number; text: string } => {
  const start = CI.indexOf("- name: Squawk lint novih migracija");
  assert.ok(start > 0, "the Squawk step exists");
  const end = CI.indexOf("\n      - ", start + 1);
  return { start, text: CI.slice(start, end) };
};

test("the step downloads the pinned linux asset, checks it, then runs it by absolute path", () => {
  const { text } = step();
  const pin = pinFor("linux", "x64");
  const url = `https://github.com/sbdchd/squawk/releases/download/v${SQUAWK.version}/${pin.asset}`;
  assert.ok(text.includes(`curl -fsSL --proto '=https' --retry 3 -o "$bin" ${url}\n`));
  assert.ok(text.includes(`echo "${pin.sha256}  $bin" | sha256sum -c -`));
  assert.ok(text.includes(`bin="$RUNNER_TEMP/squawk-${SQUAWK.version}/squawk"`));
  const check = text.indexOf("sha256sum -c");
  assert.ok(check < text.indexOf("chmod +x"));
  assert.ok(check < text.indexOf("node scripts/db/squawk-migrations.ts"));
  assert.equal(
    text.match(/squawk-migrations\.ts --squawk "\$bin" (--base "\$base"|--no-base)\n/g)?.length,
    2,
  );
});

test("no unpinned source, no token, nothing that hides the exit code; on the static leg after the ledger", () => {
  const { start, text } = step();
  assert.ok(text.includes("set -euo pipefail"));
  assert.ok(text.includes("\n        if: matrix.leg == 'provjere'\n"));
  for (const bad of [
    "|| true",
    "|| :",
    "continue-on-error",
    "upload-to-github",
    "secrets.",
    "GITHUB_TOKEN",
    "github.token",
    "| tee",
    "xargs",
    "latest",
    "npx",
    "pip ",
    "cache",
  ]) {
    assert.ok(!text.includes(bad), bad);
  }
  const checks = CI.indexOf("\n  checks:\n");
  assert.ok(checks > 0 && checks < start);
  assert.ok(CI.indexOf("- name: Knjiga migracija (D-91)") < start);
  const next = CI.slice(checks + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  assert.ok(next < 0 || start < checks + 1 + next, "the step is in the checks job");
  // No workflow fetches Squawk another way.
  for (const name of readdirSync(".github/workflows")) {
    if (!/\.ya?ml$/.test(name)) continue;
    const workflow = readFileSync(`.github/workflows/${name}`, "utf8");
    for (const line of workflow.split("\n").filter((l) => /squawk/i.test(l) && !/^\s*#/.test(l))) {
      assert.ok(!/latest|npx|pip|npm|cargo|brew|upload-to-github/i.test(line), `${name}: ${line}`);
    }
  }
});
