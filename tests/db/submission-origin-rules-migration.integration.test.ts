import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// R-155: the submissions from before the record get the thresholds of their own
// click from the audit trail, once, and only where the trail is complete and
// clear. The others stay without a row and are never given those of today.
// pgTAP sees only the finished schema; here a database of its own is migrated
// up to the one before, given old rows, and then the migration runs in one
// transaction, as dbmate runs it. The rows are written as the compose superuser
// in replica mode, which skips foreign keys and triggers: only the tables the
// migration reads matter. Every identifier is random or invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  ADMIN_URL,
  "The migration test runs only against a loopback database (DATABASE_URL).",
);
const MIGRATIONS = fileURLToPath(new URL("../../db/main/migrations/", import.meta.url));
const TARGET = "20261228190000_submission_origin_rules.sql";

function section(file: string, which: "up" | "down") {
  const text = readFileSync(`${MIGRATIONS}${file}`, "utf8");
  const up = text.indexOf("-- migrate:up");
  const down = text.indexOf("-- migrate:down");
  if (up < 0 || down < 0) throw new Error(`${file} is not a dbmate migration`);
  return which === "up" ? text.slice(0, down) : text.slice(down);
}

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const name = `ductus_pragovi_${randomBytes(6).toString("hex")}`;
let client: pg.Client | undefined;

afterAll(async () => {
  await client?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

// Days before now. Every work is submitted on day 10.
const SUBMITTED = 10;
const SECOND = 1 / 86_400;
type Kind = "pasted_unknown" | "assistant_match" | "unknown_input";
type Work = {
  /** The trail of the institution: [day, kind, percent], null when it was cleared. */
  trail?: [number, Kind, number | null][];
  /** The thresholds the institution has now. */
  now?: [Kind, number][];
  /** What the submission is given: [percent by kind, day of the last change], null for no row. */
  recorded: [Partial<Record<Kind, number>>, number | null] | null;
};
const WORKS: Record<string, Work> = {
  "set before": {
    trail: [[20, "pasted_unknown", 15]],
    now: [["pasted_unknown", 15]],
    recorded: [{ ["pasted_unknown"]: 15 }, 20],
  },
  "changed after": {
    trail: [
      [20, "pasted_unknown", 15],
      [15, "assistant_match", 7.5],
      [5, "pasted_unknown", 5],
    ],
    now: [
      ["pasted_unknown", 5],
      ["assistant_match", 7.5],
    ],
    recorded: [{ ["pasted_unknown"]: 15, ["assistant_match"]: 7.5 }, 15],
  },
  "cleared after": {
    trail: [
      [20, "pasted_unknown", 15],
      [5, "pasted_unknown", null],
    ],
    recorded: [{ ["pasted_unknown"]: 15 }, 20],
  },
  "cleared before": {
    trail: [
      [20, "pasted_unknown", 15],
      [15, "pasted_unknown", null],
    ],
    recorded: [{}, 15],
  },
  "first set after": {
    trail: [[5, "pasted_unknown", 5]],
    now: [["pasted_unknown", 5]],
    recorded: [{}, null],
  },
  "never set": { recorded: [{}, null] },
  // D-343: a kind that holds no threshold any more is no rule of anybody.
  "a kind without a threshold": {
    trail: [[20, "unknown_input", 5]],
    now: [["unknown_input", 5]],
    recorded: [{}, null],
  },
  "a threshold without a trail": { now: [["pasted_unknown", 5]], recorded: null },
  "a trail of another threshold": {
    trail: [[20, "pasted_unknown", 15]],
    now: [["pasted_unknown", 5]],
    recorded: null,
  },
  "changed half a minute before": {
    trail: [[SUBMITTED + 30 * SECOND, "pasted_unknown", 15]],
    now: [["pasted_unknown", 15]],
    recorded: null,
  },
  "changed half a minute after": {
    trail: [[SUBMITTED - 30 * SECOND, "pasted_unknown", 15]],
    now: [["pasted_unknown", 15]],
    recorded: null,
  },
};

describe("the record of thresholds over submissions from before it", () => {
  it("records what the trail says of the click, and nothing where it is not known", async () => {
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
      if (file.endsWith(".sql") && file < TARGET) await run(file, "up");

    const start = Date.now();
    const ago = (day: number) => new Date(start - Math.round(day * 86_400_000));
    await db.query("BEGIN");
    await db.query("SET LOCAL session_replication_role = replica");
    // From before D-343: such a row can no longer be written.
    await db.query(
      "ALTER TABLE institution.origin_threshold DROP CONSTRAINT origin_threshold_kinds_without_one",
    );
    const requests = new Map<string, string>();
    for (const [title, { trail = [], now = [] }] of Object.entries(WORKS)) {
      const [institution, person, request] = [randomUUID(), randomUUID(), randomUUID()];
      requests.set(request, title);
      await db.query(
        `INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id,
                                                  document_id, principal_id, revision, content_hash, requested_at)
         VALUES ($1, $2, $3, 1, 'project', $4, $5, 1, $6, $7)`,
        [
          request,
          institution,
          randomUUID(),
          `doc-${request}`,
          person,
          "d".repeat(64),
          ago(SUBMITTED),
        ],
      );
      for (const [day, kind, percent] of trail)
        await db.query(
          `INSERT INTO audit.origin_threshold_event (institution_id, kind, action, threshold_percent, strictness, actor_id, occurred_at)
           VALUES ($1, $2, CASE WHEN $3::numeric IS NULL THEN 'cleared' ELSE 'set' END, $3,
                   CASE WHEN $3::numeric IS NOT NULL THEN 'soft' END, $4, $5)`,
          [institution, kind, percent, person, ago(day)],
        );
      for (const [kind, percent] of now)
        await db.query(
          `INSERT INTO institution.origin_threshold (institution_id, kind, threshold_percent, strictness, updated_by)
           VALUES ($1, $2, $3, 'soft', $4)`,
          [institution, kind, percent, person],
        );
    }
    await db.query("COMMIT");

    const read = async () => {
      const { rows } = await db.query<{
        id: string;
        thresholds: { kind: string; percent: number; strictness: string }[] | null;
        since: Date | null;
      }>(
        `SELECT q.id::text, r.thresholds, r.in_force_since AS since
           FROM evidence.submission_request q
           LEFT JOIN evidence.submission_request_origin_rules r ON r.request_id = q.id
                AND r.institution_id = q.institution_id AND r.principal_id = q.principal_id`,
      );
      return Object.fromEntries(
        rows.map(({ id, thresholds, since }) => [
          requests.get(id),
          thresholds && [
            Object.fromEntries(thresholds.map((rule) => [rule.kind, rule.percent])),
            since?.getTime() ?? null,
          ],
        ]),
      );
    };
    const expected = Object.fromEntries(
      Object.entries(WORKS).map(([title, { recorded }]) => [
        title,
        recorded && [recorded[0], recorded[1] === null ? null : ago(recorded[1]).getTime()],
      ]),
    );
    await run(TARGET, "up");
    expect(await read()).toEqual(expected);

    // A later change of everything reaches no recorded submission, and none can be rewritten.
    await db.query("UPDATE institution.origin_threshold SET threshold_percent = 99");
    expect(await read()).toEqual(expected);
    await expect(
      db.query("UPDATE evidence.submission_request_origin_rules SET thresholds = '[]'"),
    ).rejects.toThrow("append-only");
    const helper = await db.query("SELECT 1 FROM pg_proc WHERE proname = 'earlier_origin_rules'");
    expect(helper.rows).toEqual([]);

    // Down and up again, as a local rollback does.
    await run(TARGET, "down");
    const gone = await db.query(
      "SELECT to_regclass('evidence.submission_request_origin_rules') AS record, to_regproc('app.work_origin_comparison') AS reader",
    );
    expect(gone.rows).toEqual([{ record: null, reader: null }]);
    await run(TARGET, "up");
    expect(Object.keys(await read())).toHaveLength(Object.keys(WORKS).length);
  });
});
