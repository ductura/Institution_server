import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671; attack plan Ductus#2082, 7): the
// submissions from before the record get the profile of their own moment, once.
// pgTAP sees only the finished schema; here a database of its own is migrated
// up to the one before, given old rows, and then the two migrations run, each in
// one transaction, as dbmate runs them. The rows are written as the compose
// superuser in replica mode, which skips foreign keys and triggers: only the
// tables the migration reads matter. Every identifier is random or invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  ADMIN_URL,
  "The migration test runs only against a loopback database (DATABASE_URL).",
);
const MIGRATIONS = fileURLToPath(new URL("../../db/main/migrations/", import.meta.url));
const TARGETS = [
  "20261227520000_submission_format_rules.sql",
  "20261227530000_submission_format_rules_earlier.sql",
] as const;

function section(file: string, which: "up" | "down") {
  const text = readFileSync(`${MIGRATIONS}${file}`, "utf8");
  const up = text.indexOf("-- migrate:up");
  const down = text.indexOf("-- migrate:down");
  if (up < 0 || down < 0) throw new Error(`${file} is not a dbmate migration`);
  return which === "up" ? text.slice(0, down) : text.slice(down);
}

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const name = `ductus_pravila_${randomBytes(6).toString("hex")}`;
let client: pg.Client | undefined;

afterAll(async () => {
  await client?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

// Days before now. Every work is submitted on day 10.
type Work = {
  /** Changes of the institution's profile: [day, old, new]. */
  history?: [number, string | null, string | null][];
  /** The profile the institution has now, and the day it was written. */
  now?: [number, string];
  /** The student's choice as it stands, and the day it was last written. */
  choice?: [number, "unit" | "other" | "free", string | null];
  recorded: [string | null, "history" | "found"];
};
const WORKS: Record<string, Work> = {
  "set before": {
    history: [[20, null, "stari"]],
    now: [20, "stari"],
    recorded: ["stari", "history"],
  },
  "changed after": {
    history: [
      [20, null, "stari"],
      [5, "stari", "novi"],
    ],
    now: [5, "novi"],
    recorded: ["stari", "history"],
  },
  "first set after": {
    history: [[5, null, "novi"]],
    now: [5, "novi"],
    recorded: [null, "history"],
  },
  "removed after": {
    history: [
      [20, null, "stari"],
      [5, "stari", null],
    ],
    recorded: ["stari", "history"],
  },
  "never set": { recorded: [null, "history"] },
  "without a history": { now: [20, "stari"], recorded: ["stari", "history"] },
  "without a history, written after": { now: [5, "novi"], recorded: ["novi", "found"] },
  "chosen before": {
    now: [5, "novi"],
    choice: [15, "other", "izabrani"],
    recorded: ["izabrani", "history"],
  },
  "chosen free": { now: [20, "stari"], choice: [15, "free", null], recorded: [null, "history"] },
  "back to the unit": {
    now: [20, "stari"],
    choice: [15, "unit", null],
    recorded: ["stari", "history"],
  },
  "chosen after": {
    now: [20, "stari"],
    choice: [5, "other", "izabrani"],
    recorded: ["izabrani", "found"],
  },
};

describe("the record of rules over submissions from before it", () => {
  it("records what held at the click, marks what it can only find, and once", async () => {
    await admin.query(`CREATE DATABASE ${name} OWNER ductus_migrator`);
    const url = new URL(ADMIN_URL);
    url.pathname = `/${name}`;
    const db = (client = new pg.Client({ connectionString: url.href }));
    await db.connect();
    const run = async (file: string, which: "up" | "down") => {
      await db.query("SET ROLE ductus_migrator");
      await db.query(`BEGIN;\n${section(file, which)}\nCOMMIT;`);
      await db.query("RESET ROLE");
    };
    for (const file of readdirSync(MIGRATIONS).sort())
      if (file.endsWith(".sql") && file < TARGETS[0]) await run(file, "up");

    const ago = (day: number) => new Date(Date.now() - day * 86_400_000);
    await db.query("BEGIN");
    await db.query("SET LOCAL session_replication_role = replica");
    const requests = new Map<string, string>();
    for (const [title, { history = [], now, choice }] of Object.entries(WORKS)) {
      const [institution, assignment, student, request] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      requests.set(request, title);
      await db.query(
        `INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id,
                                                  document_id, principal_id, revision, content_hash, requested_at)
         VALUES ($1, $2, $3, 1, 'project', $4, $5, 1, $6, $7)`,
        [request, institution, assignment, `doc-${request}`, student, "d".repeat(64), ago(10)],
      );
      for (const [day, before, after] of history)
        await db.query(
          `INSERT INTO settings.change (level, institution_id, key, old_value, new_value, cause, changed_by,
                                        changed_by_institution, changed_at)
           VALUES ('institution', $1, 'lekta.profile', to_jsonb($2::text), to_jsonb($3::text), 'set', $4, $1, $5)`,
          [institution, before, after, student, ago(day)],
        );
      if (now !== undefined)
        await db.query(
          `INSERT INTO settings.value (level, institution_id, key, value, updated_at)
           VALUES ('institution', $1, 'lekta.profile', to_jsonb($2::text), $3)`,
          [institution, now[1], ago(now[0])],
        );
      if (choice !== undefined)
        await db.query(
          `INSERT INTO institution.work_rules_choice (institution_id, assignment_id, student_id, mode, profile_id, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [institution, assignment, student, choice[1], choice[2], ago(choice[0])],
        );
    }
    await db.query("COMMIT");

    const read = async () => {
      const { rows } = await db.query<{
        id: string;
        release: string;
        profile: string;
        source: string;
      }>(
        `SELECT id::text, lekta_release AS release, rules_profile_id AS profile, rules_source AS source
           FROM evidence.submission_request`,
      );
      return Object.fromEntries(
        rows.map((row) => [requests.get(row.id), [row.release, row.profile, row.source]]),
      );
    };
    const expected = Object.fromEntries(
      Object.entries(WORKS).map(([title, { recorded }]) => [title, ["272ea0f90c42", ...recorded]]),
    );
    for (const file of TARGETS) await run(file, "up");
    expect(await read()).toEqual(expected);

    // A later change of everything reaches no recorded submission, and none can be rewritten.
    await db.query("UPDATE settings.value SET value = '\"kasniji\"'");
    await db.query("UPDATE institution.work_rules_choice SET mode = 'free', profile_id = NULL");
    expect(await read()).toEqual(expected);
    await expect(
      db.query("UPDATE evidence.submission_request SET rules_profile_id = 'kasniji'"),
    ).rejects.toThrow("append-only");
    const helper = await db.query("SELECT 1 FROM pg_proc WHERE proname = 'earlier_work_rules'");
    expect(helper.rows).toEqual([]);

    // Down and up again, as a local rollback does.
    for (const file of [...TARGETS].reverse()) await run(file, "down");
    const { rows } = await db.query("SELECT * FROM evidence.submission_request LIMIT 1");
    expect(Object.keys(rows[0] as object)).not.toContain("rules_source");
    for (const file of TARGETS) await run(file, "up");
    expect(Object.keys(await read())).toHaveLength(Object.keys(WORKS).length);
  });
});
