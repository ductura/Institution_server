-- OP-PRAVA-PRIJAVE (20261222050000_problem_report_operator_read_only.sql; plan
-- ductura/.github#176 docs/plan/OPERATER-EKRANI.md, "Odluka o ovlastima"): the
-- operator (network engineer) reads the problem reports that reach him, never
-- who sent them, and never changes their state; the administrator sees what
-- the operator sees and changes it. All people and texts are invented
-- (fixtures/institution.inc). Here Boris is appointed network engineer of
-- fak-a, Vesna (teacher of K1) is appointed network engineer as well, and
-- Iva (administrator) holds a network engineer appointment too, written
-- directly as a fixture row (the RPC does not let her appoint herself).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. The routing helper still has its signature, and only the owner runs it.
-- PIL-PRIJAVA-PROBLEMA-SRV (20261222150000) adds reporter_role, the role when
-- sending from a closed set (pgTAP 122, 339), never a person; only that one
-- column is set aside, every other match still fails.
SELECT ok(regexp_replace(pg_get_function_result('identity.routed_problem_reports()'::regprocedure),
                         ', reporter_role text,', ',') !~* '(user|reporter|actor_id|name)',
  'the read still has no column for the reporter or a person');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
             AND rolname <> 'ductus_identity' UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['identity.problem_report_routed_to(text,uuid,uuid,boolean,boolean)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'the routing helper stays the owner''s alone');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['identity.routed_problem_reports()', 'identity.set_problem_report_status(text,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'the read and the change are still the web role''s alone');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE'),
  'after the migration the owner keeps no CREATE on the schema');

-- 2. Positions.
SELECT is(pg_temp.ask('iva', format('SELECT identity.appoint_network_engineer(%s)::text', p.who)), 'true',
  'Iva appoints ' || p.name || ' network engineer')
FROM (VALUES ('boris', '{boris}'), ('vesna', '{vesna}')) AS p (name, who);
INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('iva'), pg_temp.id('iva'));

-- 3. Reports: Ana a technical one and one about K1; Tomo (fak-b) a technical one.
CREATE FUNCTION pg_temp.report(p_actor text, p_category text, p_text text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT identity.submit_problem_report(%L, %L, NULL, ''1.0.0'', ''other'', NULL, NULL)', p_category, p_text))
$$;
INSERT INTO ref VALUES
  ('t1', pg_temp.report('ana', 'technical', 'Izmišljeni opis: stranica se ne učitava.')),
  ('a1', pg_temp.report('ana', 'account', 'Izmišljeni opis: nema uloge.')),
  ('c1', pg_temp.ask('ana', $$ SELECT identity.submit_course_problem_report({k1}, 'Izmišljeni opis: kolegij K1.',
                                 NULL, '1.0.0', 'other', NULL, NULL) $$)),
  ('tb', pg_temp.report('tomo', 'technical', 'Izmišljeni opis druge ustanove.'));
SELECT ok((SELECT bool_and(val ~ '^PR-[0-9A-F]{10}$') FROM ref WHERE name IN ('t1', 'a1', 'c1', 'tb')),
  'all four reports are accepted');

CREATE FUNCTION pg_temp.seen(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(category || ':' || routed_to, ' | '
                                                         ORDER BY category, routed_to), '')
                                 FROM identity.routed_problem_reports() $q$)
$$;
CREATE FUNCTION pg_temp.mark(p_actor text, p_report text, p_status text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT (identity.set_problem_report_status(%L, %L) IS NOT NULL)::text',
    (SELECT val FROM ref WHERE name = p_report), p_status))
$$;
CREATE FUNCTION pg_temp.state(p_actor text, p_report text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT status || ':' || coalesce(status_changed_by_role, '-') || ':'
                                              || status_changed_by_me
                                         FROM identity.routed_problem_reports() WHERE reference = %L $q$,
                                      (SELECT val FROM ref WHERE name = p_report)))
$$;

-- 4. Who reads what.
SELECT is(pg_temp.seen('boris'), 'technical:network_engineer',
  'the operator reads the technical report of his institution, as network engineer');
SELECT is(pg_temp.seen('iva'), 'account:institution_admin | technical:institution_admin',
  'the administrator who is also network engineer reads the technical report as administrator');
SELECT is(pg_temp.seen('vesna'), 'course:course_teacher | technical:network_engineer',
  'a teacher who is also network engineer reads her course report and the technical one as operator');
SELECT is(pg_temp.seen('lea'), 'technical:institution_admin',
  'the administrator of fak-b reads only the technical report of fak-b');

-- 5. The operator never changes a state.
SELECT is(pg_temp.mark('boris', r.report, r.status), 'ZD403: forbidden', r.what)
FROM (VALUES
  ('t1', 'resolved', 'the operator does not resolve a technical report'),
  ('t1', 'received', 'nor mark it received'),
  ('a1', 'resolved', 'nor change a report that does not reach him'),
  ('tb', 'resolved', 'nor one of another institution')
) AS r (report, status, what);
SELECT is(pg_temp.ask('boris', v.statement), 'ZD403: forbidden', v.what)
FROM (VALUES
  ('an unknown reference is refused the same way, so nothing is learnt about it',
   $$ SELECT identity.set_problem_report_status('PR-0000000000', 'resolved')::text $$),
  ('a malformed request too', $$ SELECT identity.set_problem_report_status('pr-1', 'closed')::text $$)
) AS v (what, statement);
SELECT is(pg_temp.mark('vesna', 't1', 'resolved'), 'ZD403: forbidden',
  'a teacher who is also operator does not change the technical report she reads');
SELECT is((SELECT count(*) FROM identity.problem_report_status_event), 0::bigint, 'none of that recorded anything');
SELECT is(pg_temp.mark('vesna', 'c1', 'resolved'), 'true', 'but she still resolves the report about her course');
SELECT is(pg_temp.mark('vesna', 'tb', 'resolved'), 'ZD404: not found', 'and a report of another institution is not found');

-- 6. The administrator changes the technical report; the operator reads the result.
SELECT is(pg_temp.mark('iva', 't1', 'resolved'), 'true', 'Iva resolves the technical report');
SELECT is((SELECT actor_role FROM identity.problem_report_status_event e
             JOIN identity.problem_report p ON p.id = e.report_id
            WHERE p.reference = (SELECT val FROM ref WHERE name = 't1')),
  'institution_admin', 'the trail records the change with the administrator''s position');
SELECT is(pg_temp.state('boris', 't1'), 'resolved:institution_admin:false',
  'the operator reads it resolved by an administrator, not by him, with no name');
SELECT is(pg_temp.state('iva', 't1'), 'resolved:institution_admin:true', 'Iva reads her own change');
SELECT is(pg_temp.mark('lea', 't1', 'received'), 'ZD404: not found',
  'the administrator of fak-b does not change a report of fak-a');
SELECT is(pg_temp.mark('lea', 'tb', 'resolved'), 'true', 'she resolves the one of her own institution');

-- 7. A revoked operator reads nothing; an account without a reading position is refused.
SELECT is(pg_temp.ask('iva', 'SELECT identity.revoke_network_engineer({boris})::text'), 'true', 'Iva revokes Boris');
SELECT is(pg_temp.seen('boris'), 'ZD403: forbidden', 'Boris reads no reports any more');
SELECT is(pg_temp.mark('boris', 't1', 'received'), 'ZD403: forbidden', 'and changes none');
SELECT is(pg_temp.seen('anon'), 'ZD401: not authenticated', 'no session reads nothing');
SELECT is(pg_temp.mark('anon', 't1', 'received'), 'ZD401: not authenticated', 'and changes nothing');

SELECT * FROM finish();
ROLLBACK;
