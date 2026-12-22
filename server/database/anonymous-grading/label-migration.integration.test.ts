// The key of an anonymous grading period, given by migration 20261227220000 to periods that began
// before it: each `enabled` event gets its own key, a `disabled` event gets none, and a period that
// begins after the migration gets its key from the trigger. Every person and id is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";

const DB = new URL("../../../db/main/", import.meta.url);
const [UP = "", DOWN = ""] = readFileSync(
  new URL("migrations/20261227220000_anonymous_grading_label.sql", DB),
  "utf8",
).split(/^-- migrate:down$/mu);
const PEOPLE = readFileSync(new URL("tests/fixtures/institution.inc", DB), "utf8").replace(
  /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
  "",
);
const Z1 = "00000000-0000-4000-8000-0000000000a1";

const add = (kind: "enabled" | "disabled") =>
  `INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
   VALUES (pg_temp.id('fak_a'), '${Z1}', '${kind}', pg_temp.id('vesna'));`;
// One row per event, in order; `same` says the key names the event's own assignment and institution.
const KEYS = `
  SELECT e.kind, octet_length(k.secret) AS bytes, encode(k.secret, 'hex') AS secret,
         (k.assignment_id, k.institution_id) = (e.assignment_id, e.institution_id) AS same
  FROM collaboration.anonymous_grading_event e
  LEFT JOIN collaboration.anonymous_grading_key k ON k.event_id = e.id
  WHERE e.assignment_id = '${Z1}'
  ORDER BY e.id`;

type Row = { readonly kind: string; readonly bytes: number | null; readonly secret: string | null };

it("gives every period begun before the migration its own key", async () => {
  const db = await createTestDatabase("main");
  try {
    await db.exec(PEOPLE);
    await db.exec(`BEGIN; ${DOWN} COMMIT;`);
    await db.exec(add("enabled") + add("disabled") + add("enabled"));
    await db.exec(`BEGIN; ${UP} COMMIT;`);
    const enabled = { kind: "enabled", bytes: 32, same: true };
    const disabled = { kind: "disabled", bytes: null, secret: null, same: null };
    const { rows: before } = await db.query<Row>(KEYS);
    expect(before).toMatchObject([enabled, disabled, enabled]);

    await db.exec(add("disabled") + add("enabled"));
    const { rows: after } = await db.query<Row>(KEYS);
    expect(after).toMatchObject([enabled, disabled, enabled, disabled, enabled]);
    expect(after.slice(0, 3)).toEqual(before);
    const secrets = after.flatMap(({ secret }) => (secret === null ? [] : [secret]));
    expect(new Set(secrets).size).toBe(3);
  } finally {
    await db.close();
  }
  // Every migration is applied to an empty database first.
}, 60_000);
