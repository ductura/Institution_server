-- FAK-5-SRV (20261227478000_my_home_org.sql): the home organisation of the session's institution,
-- for the unit of GET /api/v1/me when no administrator has set a Lekta profile. Every live session
-- reads its own, whatever the role, and never another institution's. A profile that is set hides it
-- (20261227492000_my_home_org_without_profile.sql).
-- Every person and institution is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(19);

SELECT unalike(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text'), '_____: %',
  'Iva appoints Boris network engineer');

SELECT is(pg_temp.ask('ana', $$ SELECT coalesce(app.my_home_org(), '-') $$), '-',
  'an institution without a home organisation reads none');

UPDATE identity.institution SET aai_home_org = 'fakultet-a.example' WHERE id = pg_temp.id('fak_a');
UPDATE identity.institution SET aai_home_org = 'fakultet-b.example' WHERE id = pg_temp.id('fak_b');

SELECT is(pg_temp.ask(actor, $$ SELECT coalesce(app.my_home_org(), '-') $$), expected, description)
FROM (VALUES ('ana', 'fakultet-a.example', 'a student reads the home organisation of the own institution'),
             ('vesna', 'fakultet-a.example', 'a teacher reads it'),
             ('iva', 'fakultet-a.example', 'an administrator reads it'),
             ('boris', 'fakultet-a.example', 'a network engineer reads it'),
             ('nina', 'fakultet-a.example', 'an account without a course, mentorship or confirmed role reads it too'),
             ('tomo', 'fakultet-b.example', 'a person of another institution reads only their own')) AS cases(actor, expected, description);
SELECT is(pg_temp.ask(actor, $$ SELECT coalesce(app.my_home_org(), '-') $$), '-', actor || ': no live session, reads none')
FROM (VALUES ('anon'), ('unknown'), ('expired'), ('closed')) AS cases(actor);

SELECT ok(has_function_privilege('ductus_app', 'app.my_home_org()', 'EXECUTE'), 'the application may call it');
SELECT is((SELECT array_agg(p.pronargs) FROM pg_proc p WHERE p.oid::regproc::text = 'app.my_home_org'), ARRAY[0::smallint],
  'it takes no institution or person from the caller, and has no other form');
SELECT is((SELECT count(*)::int FROM pg_proc p, aclexplode(p.proacl) a
            WHERE p.oid = 'app.my_home_org()'::regprocedure AND a.grantee = 0), 0, 'PUBLIC may not');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT count(*)::text FROM identity.institution $$), 1, 5), '42501',
  'the application actor still has no direct read of the institutions');

-- With a profile set the domain names no faculty, to one who reads the profile and to one who may not.
INSERT INTO settings.value (level, institution_id, key, value)
VALUES ('institution', pg_temp.id('fak_a'), 'lekta.profile', '"izmisljeni-fakultet-zavrsni"');
SELECT is(pg_temp.ask(actor, $$ SELECT coalesce(app.my_home_org(), '-') $$), expected, description)
FROM (VALUES ('ana', '-', 'a student of an institution with a profile reads no home organisation'),
             ('nina', '-', 'nor does an account that may not read the profile'),
             ('tomo', 'fakultet-b.example', 'the profile of one institution hides nothing of another')) AS cases(actor, expected, description);

SELECT * FROM finish();
ROLLBACK;
