-- PRISTUP-ROK-SRV (part A, migration 20261224320000): a role at the
-- institution may end on a date, and every check of a role in force asks one
-- predicate, institution.role_in_force. The guard in section 2 reads every
-- function of the database: one that reads institution.institution_role
-- without the predicate must be on the closed list below, with its reason.
-- Every person below is invented (fixtures/institution.inc).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- The commit-time checks run at the end of each statement here.
SET CONSTRAINTS ALL IMMEDIATE;

-- The role rows of a person as "role in-force? closed-at-end-date?", oldest first.
CREATE FUNCTION pg_temp.role_rows(p_name text, p_role text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(institution.role_in_force(r)::text || ' '
                             || (r.revoked_at IS NOT NULL AND r.revoked_at = r.expires_at)::text, ', '
                             ORDER BY r.created_at, r.revoked_at NULLS LAST, r.id), '')
    FROM institution.institution_role r WHERE r.user_id = pg_temp.id(p_name) AND r.role = p_role
$$;

-- 1. Catalogue: the two columns, their checks and the predicate.
SELECT col_type_is('institution', 'institution_role', 'expires_at', 'timestamp with time zone', 'the end date is a timestamptz');
SELECT col_is_null('institution', 'institution_role', 'expires_at', 'a role may have no end date');
SELECT col_type_is('institution', 'institution_role', 'grant_reason', 'text', 'the reason is text');
SELECT col_is_null('institution', 'institution_role', 'grant_reason', 'a role may have no reason');
SELECT has_index('institution', 'institution_role', 'institution_role_holder_idx', ARRAY['institution_id', 'user_id', 'role'],
  'the checks through the predicate have an index of the holder');
SELECT throws_ok(format($$ UPDATE institution.institution_role SET expires_at = confirmed_at
                            WHERE user_id = %L AND role = 'teacher' $$, pg_temp.id('vesna')),
  '23514', NULL, 'an end date is after the confirmation');
SELECT throws_ok(format($$ UPDATE institution.institution_role SET expires_at = now() + interval '1 day'
                            WHERE user_id = %L AND role = 'teacher' $$, pg_temp.id('nina')),
  '23514', NULL, 'a role nobody has confirmed has no end date');
SELECT throws_ok(format($$ UPDATE institution.institution_role SET grant_reason = %L
                            WHERE user_id = %L AND role = 'teacher' $$, v.reason, pg_temp.id('vesna')),
  '23514', NULL, 'the reason is refused: ' || v.what)
FROM (VALUES (1, '', 'empty'), (2, ' Zamjena', 'not trimmed'), (3, 'Zamjena' || chr(10) || 'kolegice', 'a control character'),
             (4, repeat('z', 501), 'longer than 500 characters')) AS v (n, reason, what)
ORDER BY v.n;
SELECT lives_ok(format($$ UPDATE institution.institution_role SET grant_reason = %L
                          WHERE user_id = %L AND role = 'teacher' $$, repeat('ž', 500), pg_temp.id('vesna')),
  'a reason of 500 characters is kept');
UPDATE institution.institution_role SET grant_reason = NULL WHERE user_id = pg_temp.id('vesna');

SELECT is(
  (SELECT format('%s|%s|%s|%s', p.prosecdef::text, p.proowner::regrole, p.provolatile, array_to_string(p.proconfig, ','))
     FROM pg_proc p WHERE p.oid = 'institution.role_in_force(institution.institution_role)'::regprocedure),
  'false|ductus_identity|s|search_path=""',
  'the predicate is a stable invoker function of the identity role with an empty search_path');
SELECT ok(NOT has_function_privilege('ductus_app', 'institution.role_in_force(institution.institution_role)'::regprocedure, 'EXECUTE')
         AND NOT has_function_privilege('public', 'institution.role_in_force(institution.institution_role)'::regprocedure, 'EXECUTE'),
  'only the owner calls the predicate; it is asked inside the owner''s functions');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text || ' ' || r.rolname FROM pg_proc p
      CROSS JOIN (SELECT rolname::text FROM pg_roles WHERE NOT rolsuper UNION ALL SELECT 'public') r
      WHERE p.prosrc ~ 'institution\.role_in_force\(' AND NOT p.prosecdef
        AND p.pronamespace <> pg_my_temp_schema()
        AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')
        AND NOT has_function_privilege(r.rolname, 'institution.role_in_force(institution.institution_role)'::regprocedure,
                                       'EXECUTE') $$,
  'every invoker function that asks the predicate runs only as the owner, so nobody meets a permission error');

-- 2. The guard. Every function of the migrations, in any schema, that reads
-- institution.institution_role asks the predicate, or is on this list:
--   app.action_log_actor_names            names any member of staff, past or
--                                         present, who appears in the log
--   app.institution_exit_sources          names the table as one source of an
--                                         institution's exit: the package holds
--                                         every row, past ones too, and no role
--                                         is decided from it (345)
--   institution.appoint_institution_admin the operator's writer: closes the
--                                         pending row and confirms the open one
--   institution.check_admin_appointment   trigger: the state of the row just
--                                         written, open and confirmed, whatever
--                                         its end date, so that no end date
--                                         lets an administrator in unchecked
--   institution.close_lapsed_role         trigger: closes a lapsed open row
--   institution.confirm_teacher_role      the writer: ON CONFLICT of the open
--                                         row; its gate is actor_has_role
--   institution.roster_import_ineligible  any open administrator row excludes
--                                         an account from a roster, pending
--                                         or lapsed
SELECT bag_eq(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_%'
        AND p.prosrc ~ 'institution\.institution_role\M'
        AND p.prosrc !~ 'institution\.role_in_force\(' $$,
  ARRAY['app.action_log_actor_names(uuid[])', 'app.institution_exit_sources()',
        'institution.appoint_institution_admin(uuid,text)',
        'institution.check_admin_appointment()', 'institution.close_lapsed_role()',
        'institution.confirm_teacher_role(uuid)', 'institution.roster_import_ineligible(uuid,uuid)'],
  'a function that reads institution_role without the predicate is one of the closed list');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_%'
        AND p.prosrc ~ 'institution\.institution_role\M'
        AND p.prosrc ~ '([a-z_]+)\.confirmed_at IS NOT NULL\s+AND\s+\1\.revoked_at IS NULL'
        AND p.oid <> 'institution.check_admin_appointment()'::regprocedure $$,
  'no function that reads institution_role still writes the old check of a role in force out (the appointment check reads the row just written)');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'public') AND n.nspname NOT LIKE 'pg\_%'
        AND p.prosqlbody IS NOT NULL $$,
  'no function of the migrations has a standard SQL body, which prosrc and so the guard cannot read');
SELECT is_empty(
  $$ SELECT c.relname || ' ' || po.polname FROM pg_policy po JOIN pg_class c ON c.oid = po.polrelid
      WHERE coalesce(pg_get_expr(po.polqual, po.polrelid), '') || coalesce(pg_get_expr(po.polwithcheck, po.polrelid), '')
            ~ 'institution_role\M' $$,
  'no policy reads institution_role itself: the policies ask through the functions');
SELECT is_empty(
  $$ SELECT c.oid::regclass::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('v', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND pg_get_viewdef(c.oid) ~ 'institution_role\M' $$,
  'no view reads institution_role');

-- 3. The predicate on the rows of the fixture.
SELECT is(pg_temp.role_rows('vesna', 'teacher'), 'true false', 'Vesna''s confirmed role is in force');
SELECT is(pg_temp.role_rows('nina', 'teacher'), 'false false', 'Nina''s role nobody has confirmed is not');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.actor_has_role('teacher')::text $$), 'true', 'Vesna is a teacher');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.course'), '1', 'Vesna reads her course');

-- A role that ends tomorrow is still in force.
UPDATE institution.institution_role SET expires_at = now() + interval '1 day', grant_reason = 'Zamjena do kraja semestra'
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(pg_temp.role_rows('vesna', 'teacher'), 'true false', 'a role that ends tomorrow is in force');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.actor_has_role('teacher')::text $$), 'true',
  'Vesna is a teacher until her end date');

-- 4. Past its end date, the role is out of force everywhere at once, with no
-- job that closes it.
UPDATE institution.institution_role
   SET confirmed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(pg_temp.role_rows('vesna', 'teacher'), 'false false', 'a role past its end date is not in force and still open');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.actor_has_role('teacher')::text $$), 'false',
  'Vesna is no longer a teacher');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.course'), '0',
  'and no longer reads the course she teaches');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(list, ',') FROM institution.teacher_roles() WHERE user_id = {vesna} $$),
  NULL, 'the administrator does not list her as a confirmed teacher (no eligibility, so no candidate either)');

-- 5. Given again after it lapsed: the lapsed row is closed at its end date and
-- the confirmation is a new row, as after a revocation.
INSERT INTO identity.teacher_eligibility (user_id, institution_id) VALUES (pg_temp.id('vesna'), pg_temp.id('fak_a'));
SELECT is(pg_temp.ask('iva', $$ SELECT list FROM institution.teacher_roles() WHERE user_id = {vesna} $$), 'candidate',
  'with her eligibility, the lapsed teacher is a candidate again');
SELECT is(pg_temp.ask('iva', $$ SELECT 'done' FROM institution.confirm_teacher_role({vesna}) $$), 'done',
  'the administrator confirms her again');
SELECT is(pg_temp.role_rows('vesna', 'teacher'), 'false true, true false',
  'the lapsed row is closed at its end date and the new one is in force');
SELECT is(
  (SELECT count(*) FROM audit.teacher_role_event e JOIN institution.institution_role r ON r.id = e.role_id
    WHERE r.user_id = pg_temp.id('vesna') AND r.revoked_at IS NULL AND e.kind = 'confirmed' AND e.actor_id = pg_temp.id('iva')),
  1::bigint, 'the new confirmation has its own trail row');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.actor_has_role('teacher')::text $$), 'true',
  'Vesna is a teacher again');
SELECT is(
  (SELECT r.expires_at IS NULL AND r.grant_reason IS NULL FROM institution.institution_role r
    WHERE r.user_id = pg_temp.id('vesna') AND r.role = 'teacher' AND r.revoked_at IS NULL),
  true, 'the new row has no end date and no reason of the old one');

-- 6. The last administrator. Iva is the only administrator of fak-a.
SELECT throws_ok(format($$ UPDATE institution.institution_role SET expires_at = now() + interval '1 day'
                            WHERE user_id = %L AND role = 'admin' $$, pg_temp.id('iva')),
  'ZD409', 'last administrator', 'the last administrator is never given an end date');
SELECT is(pg_temp.role_rows('iva', 'admin'), 'true false', 'Iva stays administrator with no end date');

-- Marko is appointed too; an end date for him leaves Iva with none.
SELECT lives_ok($$ SELECT institution.appoint_institution_admin(pg_temp.id('marko'), 'Zahtjev marko/2026') $$,
  'the operator appoints Marko');
SELECT lives_ok(format($$ UPDATE institution.institution_role SET expires_at = now() + interval '1 day',
                            grant_reason = 'Zamjena tijekom dopusta'
                          WHERE user_id = %L AND role = 'admin' $$, pg_temp.id('marko')),
  'an administrator is given an end date while another has none');
SELECT throws_ok(format($$ UPDATE institution.institution_role SET expires_at = now() + interval '2 days'
                            WHERE user_id = %L AND role = 'admin' $$, pg_temp.id('iva')),
  'ZD409', 'last administrator', 'the only administrator with no end date is never given one');
SELECT throws_ok(format($$ UPDATE institution.institution_role SET revoked_at = now()
                            WHERE user_id = %L AND role = 'admin' $$, pg_temp.id('iva')),
  'ZD409', 'last administrator',
  'nor revoked outside the operator''s procedure: one with an end date does not keep the institution');

-- Marko's role lapses and the operator appoints him again: the lapsed row is
-- closed at its end date, which takes no administrator away.
UPDATE institution.institution_role
   SET confirmed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
 WHERE user_id = pg_temp.id('marko') AND role = 'admin';
SELECT is(pg_temp.ask('marko', $$ SELECT institution.actor_has_role('admin')::text $$), 'false',
  'Marko is no longer an administrator');
SELECT is(pg_temp.ask('marko', 'SELECT count(*)::text FROM app.admin_action_log()'), 'ZD403: forbidden',
  'and no longer reads the log of the institution');
SELECT lives_ok($$ SELECT institution.appoint_institution_admin(pg_temp.id('marko'), 'Zahtjev marko-2/2026') $$,
  'the operator appoints him again');
SELECT is(pg_temp.role_rows('marko', 'admin'), 'false true, true false',
  'the lapsed administrator row is closed at its end date and the new one is in force');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.admin_action_log()
                                WHERE action = 'role_revoked' AND subject_role = 'institution_admin' $$), '0',
  'a lapsed row closed at its end date is no revocation by the operator in the log');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.admin_action_log()
                                WHERE action = 'role_confirmed' AND subject_role = 'institution_admin' $$), '3',
  'the log still names the three appointments');

SELECT * FROM finish();
ROLLBACK;
