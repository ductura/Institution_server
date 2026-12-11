// PROC-DRIVE-SRV, independent review of #1411: the port over the migrated database imports two
// cloud versions in one transaction. Each prepare is its own statement, so PostgreSQL's
// statement_timestamp() gives each version its own prepare time; the port keeps both versions
// and gives back each time as stored, which is the time confirm counts the 60 minutes from.
// Fixture people only; the work, milestone and texts are invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import { createMilestoneCloudSources } from "./index.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../db/main/tests/fixtures/${name}`, import.meta.url), "utf8");
const MILESTONE = "0c5c2a7e-3f1d-4c8e-9a6b-0000000000f1";
const VERSIONS = ["0c5c2a7e-3f1d-4c8e-9a6b-0000000000b1", "0c5c2a7e-3f1d-4c8e-9a6b-0000000000b2"];
const ANA = "D".repeat(43);
const DORA = "E".repeat(43);
const doc = (text: string) =>
  JSON.stringify({
    nodes: [{ children: [{ marks: [], text, type: "text" }], id: "n1", type: "paragraph" }],
    schemaVersion: 2,
    sources: [],
  });
const version = (versionId: string, text: string, savedAt: string) => {
  const content = doc(text);
  return {
    versionId,
    fileFormat: "docx" as const,
    rawByteLength: 4821,
    content,
    contentSha256: createHash("sha256").update(content, "utf8").digest("hex"),
    providerSavedAt: savedAt,
  };
};

it("imports two cloud versions, each with its own prepare time, only for the owner", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(fixture("institution.inc"));
    // The shared evidence rows without the psql include on its second line.
    await db.exec(fixture("evidence-acceptance.inc").replace(/^\\ir .*$/mu, ""));
    await db.exec("SET LOCAL ROLE ductus_identity");
    await db.query(
      `INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
       VALUES ($1, '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000a1', 1, 'Izmišljena etapa')`,
      [MILESTONE],
    );
    await db.exec("RESET ROLE");
    const withActor: WithActor = async (token, run) => {
      // The postgres engine runs each call after a savepoint, inside the test's one transaction.
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(text: string, values?: readonly unknown[]) {
            const { rows } = await db.query<Row>(text, [...(values ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const port = createMilestoneCloudSources(withActor);
    const input = {
      documentId: "doc-a",
      milestoneId: MILESTONE,
      provider: "google" as const,
      versions: [
        version(VERSIONS[0]!, "Druga verzija iz oblaka", "2026-11-20T10:15:00.000Z"),
        version(VERSIONS[1]!, "Prva verzija iz oblaka", "2026-11-18T09:00:00.000Z"),
      ],
    };

    // Another student of the course reaches nothing, and nothing is kept.
    expect(await port.prepareAll(DORA, input)).toEqual({ status: "not_found" });

    const prepared = await port.prepareAll(ANA, input);
    expect(prepared).toMatchObject({ status: "prepared" });
    if (prepared.status !== "prepared") throw new Error("the fixture versions were not prepared");
    expect(prepared.preparedAt).toHaveLength(2);

    // Each time given back is the stored prepare time of that version, in the order asked.
    const { rows } = await db.query<{ id: string; at: Date | string }>(
      `SELECT version_id::text AS id, prepared_at AS at FROM collaboration.milestone_version
        WHERE version_id = ANY ($1::uuid[])`,
      [VERSIONS],
    );
    const stored = new Map(rows.map((row) => [row.id, new Date(row.at).toISOString()]));
    expect(prepared.preparedAt).toEqual(VERSIONS.map((id) => stored.get(id)));
    // The two prepares are two statements, so the database keeps two different times: the
    // case a single time for the whole transaction refused.
    const distinct = await db.query<{ n: number }>(
      `SELECT count(DISTINCT prepared_at)::int AS n FROM collaboration.milestone_version
        WHERE version_id = ANY ($1::uuid[])`,
      [VERSIONS],
    );
    expect(distinct.rows[0]!.n).toBe(2);
  } finally {
    await db.close();
  }
});
