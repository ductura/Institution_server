-- FAK-5-SRV (20261227478000_my_home_org.sql): the home organisation of the session's institution,
-- for the unit of GET /api/v1/me when no administrator has set a Lekta profile. Every live session
-- reads its own, whatever the role, and never another institution's.
-- Every person and institution is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(10);

SELECT is(pg_temp.ask('ana', $$ SELECT coalesce(app.my_home_org(), '-') $$), '-',
  'an institution without a home organisation reads none');

UPDATE identity.institution SET aai_home_org = 'fakultet-a.example' WHERE id = pg_temp.id('fak_a');
UPDATE identity.institution SET aai_home_org = 'fakultet-b.example' WHERE id = pg_temp.id('fak_b');

SELECT is(pg_temp.ask(actor, $$ SELECT coalesce(app.my_home_org(), '-') $$), expected, description)
FROM (VALUES ('ana', 'fakultet-a.example', 'a student reads the home organisation of the own institution'),
             ('vesna', 'fakultet-a.example', 'a teacher reads it'),
             ('nina', 'fakultet-a.example', 'an account without a course, mentorship or confirmed role reads it too'),
             ('tomo', 'fakultet-b.example', 'a person of another institution reads only their own')) AS cases(actor, expected, description);
SELECT is(pg_temp.ask('anon', $$ SELECT coalesce(app.my_home_org(), '-') $$), '-', 'anonymous reads none');

SELECT ok(has_function_privilege('ductus_app', 'app.my_home_org()', 'EXECUTE'), 'the application may call it');
SELECT is((SELECT array_agg(p.pronargs) FROM pg_proc p WHERE p.oid::regproc::text = 'app.my_home_org'), ARRAY[0::smallint],
  'it takes no institution or person from the caller, and has no other form');
SELECT is((SELECT count(*)::int FROM pg_proc p, aclexplode(p.proacl) a
            WHERE p.oid = 'app.my_home_org()'::regprocedure AND a.grantee = 0), 0, 'PUBLIC may not');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT count(*)::text FROM identity.institution $$), 1, 5), '42501',
  'the application actor still has no direct read of the institutions');

SELECT * FROM finish();
ROLLBACK;
