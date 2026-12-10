// PROC-KT-SRV on the real database: the port of the milestone versions over the RPCs of
// 20261221770000 with the content the real reader builds. Ana uploads two versions of her work
// against milestones of its assignment; Vesna, the teacher of the assignment, sees and compares
// only what Ana sent for review (C-19, D-202); Dora, another student, and a milestone of another
// assignment read not_found. The teacher's read of the contents writes the access log. Every person, document and text is invented (db/main/tests/fixtures).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";
import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createMilestoneVersions, type WithActor } from "../../database/index.ts";
import { blocksOf, diffBlocks } from "../../evidence/index.ts";
import { readDocx } from "../../import/index.ts";

const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`${name}.inc`, fixtures), "utf8");
const M1 = "0c5c2a7e-3f1d-4c8e-9a6b-0000000000e1";
const M3 = "0c5c2a7e-3f1d-4c8e-9a6b-0000000000e3";
const V1 = "0c5c2a7e-3f1d-4c8e-9a6b-000000000001";
const V2 = "0c5c2a7e-3f1d-4c8e-9a6b-000000000002";
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';

function docx(text: string): Uint8Array {
  return zipSync({
    "[Content_Types].xml": strToU8(
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": strToU8(
      `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    ),
  });
}

async function setup(db: TestDatabase) {
  await db.exec(
    fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
      fixture("institution"),
    ),
  );
  await db.exec("SET CONSTRAINTS ALL DEFERRED");
  await db.exec(`SET LOCAL ROLE ductus_identity;
    INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title) VALUES
      ('${M1}', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Izmišljena prva etapa'),
      ('${M3}', pg_temp.id('fak_b'), pg_temp.id('z3'), 1, 'Izmišljena etapa Z3');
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

const read = (text: string) => {
  const bytes = docx(text);
  const result = readDocx(bytes, IMPORT_READ_LIMITS);
  if (!result.ok) throw new Error(result.code);
  const sha = createHash("sha256").update(result.contentCanonical).digest("hex");
  return { bytes, canonical: result.contentCanonical, sha };
};

it("keeps the owner's versions to herself until she sends them, then both compare the same", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await setup(db);
    const versions = createMilestoneVersions(actingIn(db));
    const first = read("Izmišljena prva verzija.");
    const second = read("Izmišljena druga verzija.");
    const prepare = (actor: string, versionId: string, file: typeof first, milestoneId = M1) =>
      versions.prepare(actor, {
        documentId: "doc-a",
        milestoneId,
        versionId,
        fileFormat: "docx",
        rawByteLength: file.bytes.length,
        content: file.canonical,
        contentSha256: file.sha,
      });

    // Another student, the teacher and a milestone of another assignment: one not_found.
    expect(await prepare("dora", V1, first)).toEqual({ status: "not_found" });
    expect(await prepare("vesna", V1, first)).toEqual({ status: "not_found" });
    expect(await prepare("ana", V1, first, M3)).toEqual({ status: "not_found" });

    expect(await prepare("ana", V1, first)).toMatchObject({ status: "prepared" });
    expect(await prepare("ana", V2, second)).toMatchObject({ status: "prepared" });
    expect(await versions.confirm("ana", "doc-a", M1, V1, second.sha)).toEqual({
      status: "rejected",
      code: "MANIFEST_MISMATCH",
    });
    expect(await versions.confirm("ana", "doc-a", M1, V1, first.sha)).toMatchObject({
      status: "confirmed",
    });
    expect(await versions.confirm("ana", "doc-a", M1, V2, second.sha)).toMatchObject({
      status: "confirmed",
    });

    const owner = await versions.list("ana", "doc-a");
    expect(owner.status === "listed" && owner.versions.map((v) => v.versionId).sort()).toEqual([
      V1,
      V2,
    ]);
    // An unsent version is never the teacher's (C-19, D-202).
    expect(await versions.list("vesna", "doc-a")).toEqual({ status: "listed", versions: [] });
    const unsent = await versions.pair("vesna", "doc-a", V1, V2);
    expect(unsent.status === "read" && unsent.contents.size).toBe(0);
    expect(await versions.list("dora", "doc-a")).toEqual({ status: "not_found" });
    expect(await versions.pair("dora", "doc-a", V1, V2)).toEqual({ status: "not_found" });

    expect(await versions.share("vesna", "doc-a", M1, V1)).toEqual({ status: "not_found" });
    expect(await versions.share("ana", "doc-a", M1, V1)).toMatchObject({ status: "shared" });
    expect(await versions.share("ana", "doc-a", M1, V2)).toMatchObject({ status: "shared" });

    const teacher = await versions.list("vesna", "doc-a");
    const again = await versions.list("ana", "doc-a");
    // C-4: the same rows for the owner and the teacher once sent.
    expect(teacher).toEqual(again);
    const logged = () =>
      db.query<{ reader: string; role: string; surface: string }>(
        `SELECT p.name AS reader, l.reader_role AS role, l.surface
           FROM audit.access_log l JOIN person p ON pg_temp.id(p.name) = l.reader_id
          WHERE l.document_id = 'doc-a'`,
      );
    // The owner's reads and the teacher's read without both versions sent wrote nothing.
    expect((await logged()).rows).toEqual([]);
    const pair = await versions.pair("vesna", "doc-a", V1, V2);
    if (pair.status !== "read") throw new Error(pair.status);
    // PRODUCT §5 rule 17: the teacher's read of the contents is logged with the real reader.
    expect((await logged()).rows).toEqual([
      { reader: "vesna", role: "teacher", surface: "replay" },
    ]);
    const blocks = diffBlocks(blocksOf(pair.contents.get(V1)!)!, blocksOf(pair.contents.get(V2)!)!);
    expect(blocks).toEqual([
      { kind: "paragraph", change: "removed", text: "Izmišljena prva verzija." },
      { kind: "paragraph", change: "added", text: "Izmišljena druga verzija." },
    ]);
  } finally {
    await db.close();
  }
}, 60_000);
