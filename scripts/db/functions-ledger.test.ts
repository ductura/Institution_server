// ARH-S7: db/main/functions.sum makes two branches that change the same
// function collide in git, and names the functions whose bodies must be compared.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import {
  checkApplied,
  checkConflict,
  checkFunctions,
  compareFunctions,
  FUNCTIONS_LEDGER,
  type FunctionRows,
  migrationsNaming,
  parseFunctions,
  readConflict,
  renderFunctions,
} from "./index.ts";

const script = path.resolve("scripts/db/functions-ledger.ts");
const row = (digit: string, rights = "ductus_app", owner = "ductus_migrator"): string =>
  `${digit.repeat(64)}  ${owner}  ${rights}`;
const FIRST = "app.assign_group_teacher(uuid, uuid)";
const SECOND = "app.assign_group_teacher(uuid, uuid, text)";
const THIRD = "app.zeta()";
const base: FunctionRows = new Map([
  [THIRD, row("3")],
  [FIRST, row("1")],
  [SECOND, row("2")],
]);
const withRow = (signature: string, value: string): FunctionRows =>
  new Map([...base, [signature, value]]);
const migrations = new Map(
  Object.entries({
    "20260101000000_a.sql": "CREATE FUNCTION app.assign_group_teacher(a uuid, b uuid)",
    "20260102000000_b.sql": "CREATE FUNCTION app.assign_group_teacher_all()",
    "20260103000000_c.sql": "SELECT 'app.assign_group_teacher(uuid, uuid)'::regprocedure",
  }).map(([name, text]) => [name, Buffer.from(text)] as const),
);

/** Merges two versions of the ledger with git; returns the merged text and whether git conflicted. */
function mergeLedgers(ours: FunctionRows, theirs: FunctionRows): { text: string; clean: boolean } {
  const directory = mkdtempSync(path.join(tmpdir(), "functions-ledger-"));
  try {
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: directory, stdio: "pipe" },
      );
    const ledger = path.join(directory, "functions.sum");
    const commit = (functions: FunctionRows): void => {
      writeFileSync(ledger, renderFunctions(functions));
      git("add", "functions.sum");
      git("commit", "-q", "-m", "ledger");
    };
    git("init", "-q", "-b", "main");
    commit(base);
    git("checkout", "-q", "-b", "theirs");
    commit(theirs);
    git("checkout", "-q", "main");
    commit(ours);
    const merge = spawnSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "merge",
        "-q",
        "--no-edit",
        "theirs",
      ],
      { cwd: directory },
    );
    return { text: readFileSync(ledger, "utf8"), clean: merge.status === 0 };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("the ledger lists the functions by signature and reads back the same", () => {
  const text = renderFunctions(base);
  const { rows, errors } = parseFunctions(text);
  assert.deepEqual(errors, []);
  assert.deepEqual([...rows.keys()], [FIRST, SECOND, THIRD]);
  assert.deepEqual(new Map(rows), new Map(base));
  assert.deepEqual(checkFunctions(text, base, migrations), []);
});

test("a changed, a missing and an extra function are each named", () => {
  const database: FunctionRows = new Map([
    [FIRST, row("9")],
    [SECOND, row("2", "PUBLIC", "ductus_identity")],
    ["app.new()", row("4")],
  ]);
  assert.deepEqual(
    [...compareFunctions(base, database)],
    [
      [FIRST, "changed: definition"],
      [SECOND, "changed: owner, rights"],
      ["app.new()", "not in the ledger"],
      [THIRD, "not in the database"],
    ],
  );
});

test("the message asks to compare the bodies and names the migrations that hold them", () => {
  const errors = checkFunctions(renderFunctions(base), withRow(FIRST, row("9")), migrations);
  assert.equal(
    errors[0],
    `${FIRST}: changed: definition; named in 20260101000000_a.sql, 20260103000000_c.sql`,
  );
  assert.match(errors.at(-1) as string, /Compare the bodies before you touch/);
  assert.match(errors.at(-1) as string, /hides exactly the loss/);
});

test("the migrations of a function do not include those of a longer name", () => {
  assert.deepEqual(migrationsNaming(FIRST, migrations), [
    "20260101000000_a.sql",
    "20260103000000_c.sql",
  ]);
  assert.deepEqual(migrationsNaming(FIRST, migrations, 1), ["20260103000000_c.sql"]);
});

test("a missing ledger, a malformed row, a repeated row and a hand-edited order fail", () => {
  assert.match(checkFunctions(null, base, migrations)[0] as string, /is missing/);
  const text = renderFunctions(base);
  assert.match(
    checkFunctions(`${text}app.x() 12\n`, base, migrations)[0] as string,
    /line \d+ is not/,
  );
  assert.match(
    checkFunctions(`${text}\n${THIRD}  ${row("3")}\n`, base, migrations)[0] as string,
    /listed twice/,
  );
  assert.match(checkFunctions(`${text}\n`, base, migrations)[0] as string, /is not written as/);
});

test("two branches that change the same function get a git conflict on its row", () => {
  const { text, clean } = mergeLedgers(withRow(FIRST, row("a")), withRow(FIRST, row("b")));
  assert.equal(clean, false);
  assert.deepEqual(readConflict(text), { open: true, both: [FIRST] });
  const errors = checkConflict(text, migrations);
  assert.match(errors[0] as string, /open merge conflict/);
  assert.match(errors[1] as string, /changed on both sides; named in/);
  assert.match(errors[2] as string, /Compare the bodies/);
  assert.deepEqual(checkFunctions(text, base, migrations), errors);
});

test("two branches that change neighbouring functions merge without a conflict", () => {
  const { text, clean } = mergeLedgers(withRow(FIRST, row("a")), withRow(SECOND, row("b")));
  assert.equal(clean, true);
  assert.equal(text, renderFunctions(new Map([...base, [FIRST, row("a")], [SECOND, row("b")]])));
});

// The second half of the protection: when the later migration restores the
// very body of the common base, only one side changes the row and git is silent.
test("a migration that restores the body of the common base fails the comparison", () => {
  const { text, clean } = mergeLedgers(withRow(FIRST, row("a")), withRow(THIRD, row("c")));
  assert.equal(clean, true);
  const errors = checkFunctions(text, withRow(THIRD, row("c")), migrations);
  assert.match(errors[0] as string, /assign_group_teacher\(uuid, uuid\): changed: definition/);
});

test("only a database with exactly the migrations of the checkout is compared", () => {
  const applied = ["20260101000000", "20260102000000", "20260103000000"];
  assert.deepEqual(checkApplied(applied, migrations), []);
  assert.deepEqual(checkApplied([...applied.slice(1), "20260104000000"], migrations), [
    "migration 20260101000000 is not applied to the database",
    "the database has migration 20260104000000, which is not in db/main/migrations",
  ]);
});

test("--write does not write over an open conflict", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "functions-ledger-"));
  try {
    mkdirSync(path.join(directory, "db/main/migrations"), { recursive: true });
    const { text } = mergeLedgers(withRow(FIRST, row("a")), withRow(FIRST, row("b")));
    writeFileSync(path.join(directory, FUNCTIONS_LEDGER), text);
    const run = spawnSync(process.execPath, [script, "--write"], {
      cwd: directory,
      encoding: "utf8",
      // Nothing listens there: the conflict is refused before the database.
      env: { ...process.env, DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" },
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /open merge conflict/);
    assert.equal(readFileSync(path.join(directory, FUNCTIONS_LEDGER), "utf8"), text);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the committed ledger is well formed and checked out with LF", () => {
  const text = readFileSync(FUNCTIONS_LEDGER, "utf8");
  const { rows, errors } = parseFunctions(text);
  assert.deepEqual(errors, []);
  assert.equal(text, renderFunctions(rows));
  const attributes = execFileSync("git", ["check-attr", "eol", "--", FUNCTIONS_LEDGER], {
    encoding: "utf8",
  });
  assert.match(attributes, /: eol: lf$/m);
});
