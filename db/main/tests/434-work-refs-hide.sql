-- ARH-S8c (20261227430000): whether the lists of an assignment show labels to the caller. Personas
-- of institution.inc, all invented: Vesna teaches K1 (Z1) and Marko K2 (Z2); Ana and Dora are
-- students in K1; Lea is of fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Grants: the application only.
SELECT ok(has_function_privilege('ductus_app', 'collaboration.work_refs_hide(uuid)', 'EXECUTE'), 'the app role asks');
SELECT ok(NOT has_function_privilege(r, 'collaboration.work_refs_hide(uuid)', 'EXECUTE'), r || ' cannot ask')
  FROM (VALUES ('ductus_worker'), ('ductus_auth'), ('ductus_evidence'), ('public')) AS u(r);
-- The lists read it in one statement with the rows, so it must share the snapshot of that statement.
SELECT is(provolatile::text, 's', 'it sees the state of the statement that asks') FROM pg_proc
 WHERE oid = 'collaboration.work_refs_hide(uuid)'::regprocedure;

CREATE FUNCTION pg_temp.hides(p_actor text, p_assignment uuid) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.work_refs_hide(%L::uuid)::text', p_assignment))
$$;
CREATE FUNCTION pg_temp.set(p_on boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format('SELECT collaboration.set_anonymous_grading(%L::uuid, %L)::text',
    pg_temp.id('z1'), p_on))
$$;

-- 2. Turned off: hidden or not, the lists answer as they always did.
SAVEPOINT switched_off;
CREATE OR REPLACE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT false $$;
SELECT is(pg_temp.set(true), 'true', 'Vesna hides the names of Z1');
SELECT is(pg_temp.hides(a, pg_temp.id('z1')), 'false', 'switched off, no labels for ' || a)
  FROM (VALUES ('vesna'), ('ana'), ('marko'), ('lea')) AS t(a);
ROLLBACK TO SAVEPOINT switched_off;

-- 3. Switched on, as migrated: every state of the names, for everyone.
SELECT is(pg_temp.hides(a, pg_temp.id('z1')), 'false', 'names never hidden, no labels for ' || a)
  FROM (VALUES ('vesna'), ('ana'), ('marko'), ('lea')) AS t(a);
SELECT is(pg_temp.set(true), 'true', 'Vesna hides the names of Z1');
SELECT is(pg_temp.hides(a, pg_temp.id('z1')), (a = 'vesna')::text, 'names hidden, ' || a)
  FROM (VALUES ('vesna'), ('ana'), ('dora'), ('marko'), ('lea')) AS t(a);
SELECT is(pg_temp.hides('marko', pg_temp.id('z2')), 'false', 'another assignment keeps its ids');
SELECT is(pg_temp.hides('vesna', a), 'false', 'no assignment, no labels')
  FROM (VALUES (NULL::uuid), ('00000000-0000-4000-8000-00000000dead')) AS t(a);
SELECT is(pg_temp.hides('anon', pg_temp.id('z1')), 'ZD401: not authenticated', 'a session is needed');
SELECT is(pg_temp.set(false), 'true', 'Vesna shows the names again');
SELECT is(pg_temp.hides('vesna', pg_temp.id('z1')), 'false', 'and the ids are back');
SELECT is(pg_temp.set(true), 'true', 'Vesna hides them once more');
SELECT is(pg_temp.hides('vesna', pg_temp.id('z1')), 'true', 'and the labels are back');
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.reveal_anonymous_grading(%L::uuid)::text', pg_temp.id('z1'))),
  'true', 'Vesna reveals the names of Z1');
SELECT is(pg_temp.hides('vesna', pg_temp.id('z1')), 'false', 'after the reveal there are no labels');

SELECT * FROM finish();
ROLLBACK;
