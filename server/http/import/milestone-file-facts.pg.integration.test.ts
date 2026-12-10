// PROC-META-SRV on the real database: the port of the file facts over the RPCs of
// 20261221870000 with the facts the real reader takes from an invented DOCX whose metadata
// names an invented person everywhere a program writes one. With the switch of Ana's faculty
// off (the default) nothing is kept; on, Ana keeps and reads the facts of her version before
// she confirms or sends it, Vesna (the teacher) reads the same only once it is sent, and Dora,
// another student, reads not_found. No name, e-mail or rsid value reaches the database. Every
// person, document and text is invented (db/main/tests/fixtures).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";
import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { EMAIL, factsDocx, PERSON, RSID_VALUES } from "../../../test-support/file-facts/index.ts";
import {
  createMilestoneFileFacts,
  createMilestoneVersions,
  type WithActor,
} from "../../database/index.ts";
import { readDocx, readFileFacts } from "../../import/index.ts";

const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`${name}.inc`, fixtures), "utf8");
const M1 = "0c5c2a7e-3f1d-4c8e-9a6b-0000000000e1";
const V1 = "0c5c2a7e-3f1d-4c8e-9a6b-000000000001";

async function setup(db: TestDatabase) {
  await db.exec(
    fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
      fixture("institution"),
    ),
  );
  await db.exec("SET CONSTRAINTS ALL DEFERRED");
  await db.exec(`SET LOCAL ROLE ductus_identity;
    INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title) VALUES
      ('${M1}', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Izmišljena etapa');
    RESET ROLE;`);
}

function actingIn(db: TestDatabase): WithActor {
  return async (actor, read) => {
    const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
      actor,
    ]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      await db.query("SELECT set_config('app.session_token', $1, true)", [rows[0]?.token ?? ""]);
      return await read({
        async query<Row>(sql: string, parameters?: readonly unknown[]) {
          const { rows } = await db.query<Row>(
            sql,
            parameters === undefined ? undefined : [...parameters],
          );
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
}

it("keeps nothing while off; on, the owner and later the teacher read the same facts", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await setup(db);
    const acting = actingIn(db);
    const versions = createMilestoneVersions(acting);
    const facts = createMilestoneFileFacts(acting);
    const bytes = factsDocx();
    const read = readDocx(bytes, IMPORT_READ_LIMITS);
    if (!read.ok) throw new Error(read.code);
    const sha = createHash("sha256").update(read.contentCanonical).digest("hex");
    expect(
      await versions.prepare("ana", {
        documentId: "doc-a",
        milestoneId: M1,
        versionId: V1,
        fileFormat: "docx",
        rawByteLength: bytes.length,
        content: read.contentCanonical,
        contentSha256: sha,
      }),
    ).toMatchObject({ status: "prepared" });
    const stated = readFileFacts(bytes, "docx", IMPORT_READ_LIMITS);

    // Off by default: nothing is kept and nothing is read.
    expect(await facts.enabled("ana", "doc-a")).toEqual({ status: "enabled", enabled: false });
    expect(await facts.record("ana", "doc-a", V1, stated)).toEqual({ status: "off" });
    expect(await facts.read("ana", "doc-a", V1)).toEqual({ status: "read", facts: null });

    await db.exec(`SET LOCAL ROLE ductus_identity;
      INSERT INTO collaboration.import_file_facts_setting (institution_id, enabled)
      VALUES (pg_temp.id('fak_a'), true);
      RESET ROLE;`);
    expect(await facts.enabled("ana", "doc-a")).toEqual({ status: "enabled", enabled: true });
    expect(await facts.enabled("dora", "doc-a")).toEqual({ status: "not_found" });
    expect(await facts.record("dora", "doc-a", V1, stated)).toEqual({ status: "not_found" });
    expect(await facts.record("vesna", "doc-a", V1, stated)).toEqual({ status: "not_found" });
    expect(await facts.record("ana", "doc-a", V1, stated)).toEqual({ status: "recorded" });
    expect(await facts.record("ana", "doc-a", V1, stated)).toEqual({ status: "conflict" });

    // C-4: the owner reads them before confirming or sending; the teacher only once sent.
    expect(await facts.read("ana", "doc-a", V1)).toEqual({ status: "read", facts: stated });
    expect(await facts.read("vesna", "doc-a", V1)).toEqual({ status: "read", facts: null });
    expect(await facts.read("dora", "doc-a", V1)).toEqual({ status: "not_found" });
    await versions.confirm("ana", "doc-a", M1, V1, sha);
    expect(await versions.share("ana", "doc-a", M1, V1)).toMatchObject({ status: "shared" });
    expect(await facts.read("vesna", "doc-a", V1)).toEqual({ status: "read", facts: stated });

    const kept = await db.query("SELECT * FROM collaboration.milestone_file_facts");
    expect(kept.rows).toHaveLength(1);
    const text = JSON.stringify(kept.rows);
    for (const leak of [PERSON, "Lorem", EMAIL, "@", "Seminar", ...RSID_VALUES])
      expect(text).not.toContain(leak);
  } finally {
    await db.close();
  }
}, 60_000);
