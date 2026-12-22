import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { runLocalSql } from "./local-psql.ts";
import { expect, it } from "vitest";

// DEMO-FSB: db/main/local/demo-fsb.sql after the seed, run twice through the
// same psql path inside one transaction that is rolled back, as the DEMO-BOGATO
// test does. It proves the file is idempotent and that studentica 2 belongs to
// the invented institution fsb through her home organisation, not through code.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const read = (file: string): string =>
  readFileSync(new URL(`../../../db/main/local/${file}`, import.meta.url), "utf8");
const authLogin = read("auth-login.sql");
const seed = read("seed.sql");
const fsb = read("demo-fsb.sql");

const SNAPSHOT = `
WITH f AS (SELECT id FROM identity.institution WHERE slug = 'fsb'),
fc AS (SELECT DISTINCT a.course_id AS id FROM institution.assignment a
        WHERE a.request_id::text LIKE 'f5b00000-%'),
her AS (SELECT u.id FROM identity.user_account u, f
         WHERE u.institution_id = f.id AND u.oidc_issuer = 'http://localhost:8090'
           AND u.oidc_subject = 'demo-student-2')
SELECT json_build_object(
  'institutions', (SELECT count(*) FROM f),
  'herAccounts', (SELECT count(*) FROM her),
  'herOtherAccounts', (SELECT count(*) FROM identity.user_account u
                        WHERE u.oidc_subject = 'demo-student-2'
                          AND u.institution_id NOT IN (SELECT id FROM f)),
  'courses', (SELECT count(*) FROM fc),
  'assignments', (SELECT count(*) FROM institution.assignment a WHERE a.course_id IN (SELECT id FROM fc)),
  'herCourses', (SELECT count(*) FROM institution.course_member m
                  WHERE m.course_id IN (SELECT id FROM fc) AND m.role = 'student'
                    AND m.member_to IS NULL AND m.user_id IN (SELECT id FROM her)),
  'examTerms', (SELECT count(*) FROM institution.faculty_exam_term t, f WHERE t.institution_id = f.id),
  'seminarRules', (SELECT count(*) FROM institution.faculty_rule_version v, f
                    WHERE v.institution_id = f.id AND v.work_type = 'seminar_paper'),
  'mentorships', (SELECT count(*) FROM institution.mentorship m, f
                   WHERE m.institution_id = f.id AND m.ended_at IS NULL),
  'domains', (SELECT count(*) FROM evidence.domain d, f WHERE d.institution_id = f.id),
  -- IDE-F1-SRV-USTANOVE-TABLICA: the one row of the seed, still at version 1 after a rerun.
  'facultyContexts', (SELECT count(*) FROM institution.faculty_context c, f
                       WHERE c.institution_id = f.id AND c.home_scope = 'fsb.demo.ductus.test'
                         AND c.faculty_name = 'Fakultet strojarstva i brodogradnje'
                         AND c.lekta_profile_id = 'fsb-opci-akademski-rad' AND c.lekta_profile_version = '1.0.0'
                         AND NOT c.profile_confirmed AND c.version = 1
                         AND c.operator_request_ref = 'lokalni-seed'),
  'otherFacultyContexts', (SELECT count(*) FROM institution.faculty_context c
                            WHERE c.institution_id NOT IN (SELECT id FROM f)),
  'openSessions', (SELECT count(*) FROM identity.session s WHERE s.closed_at IS NULL),
  'sessions', (SELECT count(*) FROM identity.session)
);`;

type Snapshot = Record<string, number>;

it("loads the FSB demo after the seed, and a rerun adds only closed sessions (DEMO-FSB)", () => {
  const input = [
    "BEGIN;",
    `\\set auth_password ${randomBytes(24).toString("hex")}`,
    authLogin,
    seed,
    SNAPSHOT,
    fsb,
    SNAPSHOT,
    fsb,
    SNAPSHOT,
    "ROLLBACK;",
    "",
  ].join("\n");
  const [before, first, second] = runLocalSql(ADMIN_URL, input)
    .split(/\r?\n/)
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Snapshot);
  if (!before || !first || !second) throw new Error("Expected three DEMO-FSB snapshots");

  expect(before).toMatchObject({
    courses: 0,
    mentorships: 0,
    facultyContexts: 0,
    otherFacultyContexts: 0,
  });
  expect(first).toMatchObject({
    institutions: 1,
    herAccounts: 1,
    // She is not a member of any other institution (demo-fakultet has demo-student-12).
    herOtherAccounts: 0,
    courses: 6,
    assignments: 6,
    herCourses: 6,
    examTerms: 4,
    seminarRules: 1,
    mentorships: 1,
    domains: 1,
    facultyContexts: 1,
    otherFacultyContexts: 0,
    openSessions: before.openSessions,
  });
  // Five sign-ins and sign-outs.
  expect(first.sessions).toBe((before.sessions ?? 0) + 5);

  expect({ ...second, sessions: 0 }).toEqual({ ...first, sessions: 0 });
  expect(second.sessions).toBe((first.sessions ?? 0) + 5);
});

it("starts with the psql guard that docs/STAGING.md step 6d strips, as seed.sql does", () => {
  const guard = (sql: string): string =>
    /^\\set ON_ERROR_STOP on\n[\s\S]*?^\\endif\n/mu.exec(sql)?.[0].replace(/'[^']*'/gu, "''") ?? "";
  expect(guard(fsb)).not.toBe("");
  expect(guard(fsb)).toBe(guard(seed));
  // Staging replaces the issuer in both places (docs/STAGING.md step 6d checks for two).
  expect(fsb.match(/'http:\/\/localhost:8090'/gu)).toHaveLength(2);
  // The evidence domain insert the staging command rewrites exists exactly once.
  expect(fsb.match(/INSERT INTO evidence\.domain /gu)).toHaveLength(1);
  // The institution is data: its home organisation is the invented realm.
  expect(fsb).toContain("'fsb.demo.ductus.test'");
});
