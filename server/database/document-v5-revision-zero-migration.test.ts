// ED-OGL-POPISI-SRV-2 (docs/contracts/document-schema-v5.md §10): migration
// 20261225440000 holds the v5 revision 0 in the database. Its bytes are the
// domain's REVISION_ZERO_V5_JCS, their hash the written hex of the contract,
// and the migration opens no work from it (app.open_student_work unchanged).
// The pgTAP side is db/main/tests/412-document-v5-revision-zero.sql.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { REVISION_ZERO_V5_JCS, REVISION_ZERO_V5_SHA256 } from "../domain/index.ts";

import { schemaVersionOfRevisionZero } from "./evidence-work-version.ts";

const FILE = "20261225440000_document_v5_revision_zero.sql";
const sql = readFileSync(new URL(`../../db/main/migrations/${FILE}`, import.meta.url), "utf8");
const [up = "", down = ""] = sql.split(/^-- migrate:down$/mu);
const code = (part: string) =>
  part
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

describe(`migration ${FILE}`, () => {
  it("writes the domain's v5 revision 0 byte for byte", () => {
    const literals = [...code(up).matchAll(/SELECT '([^']*)'::text/gu)].map((m) => m[1]);
    expect(literals).toEqual([REVISION_ZERO_V5_JCS]);
  });

  it("whose SHA-256 is the contract's hex, and the server names that hash v5", () => {
    const hash = createHash("sha256").update(REVISION_ZERO_V5_JCS, "utf8").digest("hex");
    expect(hash).toBe("f13ed1c53be800bd11a7d111e386241e95aa31220a9b62d9a5d967899d360cba");
    expect(REVISION_ZERO_V5_SHA256).toBe(hash);
    expect(schemaVersionOfRevisionZero(hash)).toBe(5);
  });

  it("creates only the v5 function, grants it to no one and opens no work from it", () => {
    expect(
      [...code(up).matchAll(/CREATE (?:OR REPLACE )?FUNCTION ([\w.]+)/gu)].map((m) => m[1]),
    ).toEqual(["evidence.revision_zero_document_v5"]);
    expect(code(up)).toMatch(
      /REVOKE ALL ON FUNCTION evidence\.revision_zero_document_v5\(\) FROM PUBLIC;/u,
    );
    expect(code(up)).not.toMatch(/GRANT EXECUTE/iu);
    expect(code(up)).not.toMatch(/open_student_work|CREATE TABLE|ALTER TABLE/iu);
    expect(code(down)).toMatch(/DROP FUNCTION evidence\.revision_zero_document_v5\(\);/u);
  });

  it("revokes the CREATE it grants and ends both parts as the migrator", () => {
    expect(code(up)).toMatch(/GRANT CREATE ON SCHEMA evidence TO ductus_evidence;/u);
    expect(code(up)).toMatch(/REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;/u);
    for (const part of [up, down]) {
      expect(code(part).trimEnd()).toMatch(/RESET ROLE;\nSET LOCAL ROLE ductus_migrator;$/u);
    }
  });
});
