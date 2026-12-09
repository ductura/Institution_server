import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { runLocalSql } from "./local-psql.ts";
import { expect, it } from "vitest";

// DEMO-BOGATO: db/main/local/demo-bogato.sql after the seed, run twice through
// the same psql path inside one transaction that is rolled back, as the K-3
// demo test does; the counts are the ones the presentation relies on.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const read = (file: string): string =>
  readFileSync(new URL(`../../../db/main/local/${file}`, import.meta.url), "utf8");
const authLogin = read("auth-login.sql");
const seed = read("seed.sql");
const bogato = read("demo-bogato.sql");

const SNAPSHOT = `
WITH f AS (SELECT id FROM identity.institution WHERE slug = 'demo-fakultet'),
big AS (SELECT c.id FROM institution.course c, f
         WHERE c.institution_id = f.id AND c.name = 'Izmišljeni uvod u gradske studije'),
-- The sixteen courses: those of the file's fixed assignment request ids.
bc AS (SELECT DISTINCT a.course_id AS id FROM institution.assignment a
        WHERE a.request_id::text LIKE 'b09a0000-%'),
logins AS (SELECT u.id FROM identity.user_account u, f
            WHERE u.institution_id = f.id AND u.oidc_issuer = 'http://localhost:8090'
              AND u.oidc_subject IN ('demo-student', 'demo-student-2', 'demo-student-8', 'demo-student-9',
                                     'demo-student-10', 'demo-student-11')),
list AS (SELECT u.id FROM identity.user_account u, f
          WHERE u.institution_id = f.id AND u.oidc_subject LIKE 'demo-popis-%')
SELECT json_build_object(
  'courses', (SELECT count(*) FROM bc),
  'listStudents', (SELECT count(*) FROM list),
  'loginStudentCourses', (SELECT count(*) FROM institution.course_member m
                           WHERE m.course_id IN (SELECT id FROM bc) AND m.role = 'student'
                             AND m.member_to IS NULL AND m.user_id IN (SELECT id FROM logins)),
  'bigStudents', (SELECT count(*) FROM institution.course_member m
                   WHERE m.course_id IN (SELECT id FROM big) AND m.role = 'student' AND m.member_to IS NULL),
  'holders', (SELECT count(DISTINCT h.user_id) FROM institution.course_holder h
               WHERE h.course_id IN (SELECT id FROM bc) AND h.valid_to IS NULL),
  'groups', (SELECT count(*) FROM institution.seminar_group g WHERE g.course_id IN (SELECT id FROM big)),
  'groupTeachers', (SELECT count(DISTINCT t.user_id) FROM institution.seminar_group_teacher t
                     JOIN institution.seminar_group g ON g.id = t.group_id WHERE g.course_id IN (SELECT id FROM big)),
  'groupMembers', (SELECT count(*) FROM institution.seminar_group_member s
                    JOIN institution.seminar_group g ON g.id = s.group_id WHERE g.course_id IN (SELECT id FROM big)),
  'assistants', (SELECT count(*) FROM institution.course_assistant a WHERE a.course_id IN (SELECT id FROM bc)),
  'assignments', (SELECT count(*) FROM institution.assignment a WHERE a.course_id IN (SELECT id FROM bc)),
  'examTerms', (SELECT count(*) FROM institution.faculty_exam_term t, f WHERE t.institution_id = f.id),
  'seminarRules', (SELECT count(*) FROM institution.faculty_rule_version v, f
                    WHERE v.institution_id = f.id AND v.work_type = 'seminar_paper'),
  'mentorships', (SELECT count(*) FROM institution.mentorship m, f
                   WHERE m.institution_id = f.id AND m.ended_at IS NULL),
  'mentors', (SELECT count(DISTINCT m.mentor_id) FROM institution.mentorship m, f
               WHERE m.institution_id = f.id AND m.ended_at IS NULL),
  'openRequests', (SELECT count(*) FROM institution.mentorship_request r, f
                    WHERE r.institution_id = f.id AND r.withdrawn_at IS NULL AND r.approved_at IS NULL
                      AND r.declined_at IS NULL),
  'topics', (SELECT count(*) FROM institution.work_thesis_topic_version),
  'decisions', (SELECT count(*) FROM institution.work_thesis_topic_decision),
  'committeeMembers', (SELECT count(*) FROM institution.work_thesis_committee_member),
  'stages', (SELECT count(*) FROM institution.work_thesis_stage_event),
  'activeCodes', (SELECT count(*) FROM institution.course_enrollment_code e
                   WHERE e.course_id IN (SELECT id FROM bc) AND e.active),
  'openSessions', (SELECT count(*) FROM identity.session s WHERE s.closed_at IS NULL),
  'sessions', (SELECT count(*) FROM identity.session)
);`;

type Snapshot = Record<string, number>;

it("loads the rich demo through the RPCs, and a rerun adds only closed sessions (DEMO-BOGATO)", () => {
  const input = [
    "BEGIN;",
    `\\set auth_password ${randomBytes(24).toString("hex")}`,
    authLogin,
    seed,
    SNAPSHOT,
    bogato,
    SNAPSHOT,
    bogato,
    SNAPSHOT,
    "ROLLBACK;",
    "",
  ].join("\n");
  const [before, first, second] = runLocalSql(ADMIN_URL, input)
    .split(/\r?\n/)
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Snapshot);
  if (!before || !first || !second) throw new Error("Expected three DEMO-BOGATO snapshots");

  expect(first).toMatchObject({
    courses: 16,
    listStudents: 80,
    // Six students with a login, each in all sixteen courses.
    loginStudentCourses: 96,
    bigStudents: 86,
    holders: 4,
    groups: 4,
    groupTeachers: 4,
    groupMembers: 86,
    assistants: 3,
    assignments: 17,
    examTerms: before.examTerms + 4,
    // QA-DEMO-CISTO: the faculty rule of the demo seminar paper is published.
    seminarRules: 1,
    mentorships: before.mentorships + 11,
    mentors: 4,
    openRequests: before.openRequests + 2,
    topics: before.topics + 6,
    decisions: before.decisions + 4,
    committeeMembers: before.committeeMembers + 9,
    stages: before.stages + 4,
    activeCodes: 0,
    openSessions: before.openSessions,
  });
  // 92 sign-ins and sign-outs.
  expect(first.sessions).toBe((before.sessions ?? 0) + 92);

  expect({ ...second, sessions: 0 }).toEqual({ ...first, sessions: 0 });
  expect(second.sessions).toBe((first.sessions ?? 0) + 92);
});

it("starts with the psql guard that docs/STAGING.md step 6c strips, as seed.sql does", () => {
  const guard = (sql: string): string =>
    /^\\set ON_ERROR_STOP on\n[\s\S]*?^\\endif\n/mu.exec(sql)?.[0].replace(/'[^']*'/gu, "''") ?? "";
  expect(guard(bogato)).not.toBe("");
  expect(guard(bogato)).toBe(guard(seed));
  // The issuer the staging command replaces is written once, as in seed.sql.
  expect(bogato.match(/'http:\/\/localhost:8090'/gu)).toHaveLength(1);
});
