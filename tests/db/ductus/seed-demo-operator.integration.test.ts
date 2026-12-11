// SEED-DEMO-OPERATER-SRV (Ductus#2071): the local seed makes demo-operater the
// invented operator of the platform (identity.platform_operator) and, as that
// operator, grants the permission "infrastructure" to demo-mrezni-inzenjer
// through the application function. Without a superuser (staging, step 6 of
// docs/STAGING.md) the block writes nothing. Every check that writes runs in a
// transaction that is rolled back.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { runLocalSql } from "./local-psql.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const seed = readFileSync(new URL("../../../db/main/local/seed.sql", import.meta.url), "utf8");
const operatorBlock = /^DO \$operater\$\n[\s\S]*?^\$operater\$;\n/mu.exec(seed)?.[0];

const ISSUER = "http://localhost:8090";
const HOME_ORG = "demo.ductus.test";
const ACCOUNTS = {
  "demo-operater": ["Oto", "Operić"],
  "demo-mrezni-inzenjer": ["Iva", "Kabelić"],
  "demo-teacher": ["Petar", "Kranjčec"],
} as const;
type Subject = keyof typeof ACCOUNTS;

const sql = (input: string): string[] =>
  runLocalSql(ADMIN_URL, input)
    .split("\n")
    .filter((line) => line !== "");

const accountOf = (subject: Subject): string =>
  `(SELECT u.id FROM identity.user_account u JOIN identity.institution i ON i.id = u.institution_id
     WHERE i.slug = 'demo-fakultet' AND u.oidc_issuer = '${ISSUER}' AND u.oidc_subject = '${subject}')`;

/** The SQLSTATE of the statement under a fresh session of the account, or "ok". Rolled back. */
function asAccount(subject: Subject, statement: string): string {
  const [given, family] = ACCOUNTS[subject];
  const token = randomBytes(32).toString("base64url");
  const [result] = sql(`BEGIN;
SET LOCAL ROLE ductus_auth;
SELECT 1 FROM identity.open_session('${ISSUER}', '${subject}', '${subject}@${HOME_ORG}', '${HOME_ORG}',
  sha256(convert_to('${token}', 'UTF8')), '${given}', '${family}', NULL, 'hrEduPersonAffiliation', NULL, false)
  \\g /dev/null
SET LOCAL ROLE ductus_app;
SELECT set_config('app.session_token', '${token}', true) \\g /dev/null
DO $t$ BEGIN
  PERFORM 1 FROM (${statement}) s;
  PERFORM set_config('seed_operator_test.result', 'ok', true);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('seed_operator_test.result', SQLSTATE, true);
END $t$;
SELECT current_setting('seed_operator_test.result');
ROLLBACK;
`);
  return result ?? "";
}

function counts(): string[] {
  return sql(`SELECT
  (SELECT count(*) FROM identity.platform_operator o WHERE o.user_id = ${accountOf("demo-operater")}
      AND o.revoked_at IS NULL) || '|' ||
  (SELECT count(*) FROM identity.infrastructure_permission) || '|' ||
  (SELECT count(*) FROM audit.infrastructure_permission_event);`);
}

describe("the seed's demo operator (SEED-DEMO-OPERATER-SRV)", () => {
  it("makes demo-operater the operator, which grants infrastructure to the network engineer; a rerun adds nothing", () => {
    runLocalSql(ADMIN_URL, seed);
    const first = counts();
    expect(first[0]?.startsWith("1|")).toBe(true);
    runLocalSql(ADMIN_URL, seed);
    expect(counts()).toEqual(first);

    expect(
      sql(`SELECT u.oidc_subject FROM identity.infrastructure_permission p
             JOIN identity.user_account u ON u.id = p.user_id
            WHERE p.revoked_at IS NULL
              AND p.user_id IN (${accountOf("demo-operater")}, ${accountOf("demo-mrezni-inzenjer")});`),
    ).toEqual(["demo-mrezni-inzenjer"]);
    expect(
      sql(`SELECT e.kind FROM audit.infrastructure_permission_event e
            WHERE e.user_id = ${accountOf("demo-mrezni-inzenjer")}
              AND e.operator_id = ${accountOf("demo-operater")};`),
    ).toEqual(["granted"]);
    expect(
      sql(`SELECT count(*) FROM identity.platform_operator o
            WHERE o.user_id IN (${accountOf("demo-teacher")}, ${accountOf("demo-mrezni-inzenjer")});`),
    ).toEqual(["0"]);
  });

  it("opens the operator's checks and the infrastructure view only to those accounts", () => {
    runLocalSql(ADMIN_URL, seed);
    const holders = "SELECT * FROM app.operator_infrastructure_holders(10)";
    expect(asAccount("demo-operater", holders)).toBe("ok");
    expect(asAccount("demo-teacher", holders)).toBe("ZD403");
    expect(asAccount("demo-mrezni-inzenjer", holders)).toBe("ZD403");

    const mine = "SELECT * FROM app.my_infrastructure_permission()";
    expect(asAccount("demo-mrezni-inzenjer", mine)).toBe("ok");
    expect(asAccount("demo-operater", mine)).toBe("ZD403");
    expect(asAccount("demo-teacher", mine)).toBe("ZD403");
  });

  it("writes the operator row only as a superuser", () => {
    runLocalSql(ADMIN_URL, seed);
    expect(operatorBlock).toBeDefined();
    const run = (role: string): string[] =>
      sql(`BEGIN;
DELETE FROM identity.platform_operator WHERE user_id = ${accountOf("demo-operater")};
${role === "" ? "" : `SET ROLE ${role};`}
SET client_min_messages = warning;
${operatorBlock ?? ""}
RESET ROLE;
SELECT count(*) FROM identity.platform_operator o
 WHERE o.user_id = ${accountOf("demo-operater")} AND o.revoked_at IS NULL;
ROLLBACK;
`);
    expect(run("")).toEqual(["1"]);
    expect(run("ductus_identity")).toEqual(["0"]);
  });
});
