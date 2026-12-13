-- NF-A-DNEVNIK-IMENA-SRV (orchestrator 6. 12. 2026., Ductus#2064): the log of
-- administrator and operator actions (233-, 240-) names who acted
-- (20261221830000_admin_action_log_actor_name.sql): the name of the acting
-- account from identity.person_name, NULL for the operator and for an
-- account without a name. The subject of an action (the role holder, the
-- student of an export, the work of a hold) is never named. All people and
-- names are invented (fixtures/institution.inc; the names below).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue.
SELECT is(pg_get_function_result('app.admin_action_log()'::regprocedure),
  'TABLE(occurred_at timestamp with time zone, actor_role text, action text, subject_role text, outcome text,'
  ' course_id uuid, enrolled_count integer, already_enrolled_count integer, skipped_count integer, actor_name text,'
  ' recipient_count integer)',
  'the log carries the name of the one who acted, followed only by the number told by an announcement (358-)');
SELECT is(pg_get_function_result('app.legal_hold_trail()'::regprocedure),
  'TABLE(occurred_at timestamp with time zone, action text, by_operator boolean, actor_id uuid)',
  'the trail of holds gives the acting account, still no subject, case or reason');
SELECT ok(NOT has_function_privilege('ductus_app', 'app.legal_hold_trail()', 'EXECUTE'),
  'the web role still cannot read the trail of holds itself');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'after the migration no owner keeps CREATE on app');

-- Invented names, as the provider would release them at login. Ana, Boris and
-- Marko are subjects below; their names must never appear. Lea has none.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT p.id, p.institution_id, n.given_name, n.family_name
FROM (VALUES ('iva', 'Iva', 'Izmišljena'), ('dora', 'Dora', 'Primjerić'), ('ana', 'Ana', 'Studentić'),
             ('boris', 'Boris', 'Mrežić'), ('marko', 'Marko', 'Nastavnić')) AS n (name, given_name, family_name)
JOIN person p USING (name);

-- 2. The actions, each through its own path (as 233-).
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text'), 'true', 'Iva appoints Boris network engineer');
SELECT is(pg_temp.ask('iva', 'SELECT institution.revoke_teacher_role({marko})::text'), 'true', 'Iva revokes Marko''s teacher role');
SELECT is(pg_temp.ask('iva', $$ SELECT institution.publish_faculty_rule_version('essay', 0, 'prohibited', '{}', 'basic', false)::text $$),
  '1', 'Iva publishes a faculty rule');
SELECT is(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('pasted_unknown', 15, 'soft')::text $$), 'true',
  'Iva sets a threshold');
INSERT INTO ref VALUES ('h1', pg_temp.ask('iva', $$ SELECT app.place_legal_hold('assignment', {z1}::text, 'Izmišljeni slučaj 1/2026') $$));
SELECT matches((SELECT val FROM ref WHERE name = 'h1'), '^[0-9a-f-]{36}$', 'Iva places a legal hold');
SELECT ok(evidence.operator_release_legal_hold(pg_temp.id('h1'), 'Izmišljeni zahtjev 2/2026', 'Izmišljeni razlog.') IS NOT NULL,
  'the operator releases it on a request');
SELECT ok(app.appoint_registry_clerk(pg_temp.id('dora'), 'Izmišljeni zahtjev 3/2026') IS NOT NULL,
  'the operator appoints Dora registry clerk');
INSERT INTO ref VALUES ('e1', pg_temp.ask('dora',
  $$ SELECT app.request_student_data_export({ana}, true, 'Izmišljena provjera 4/2026')::text $$));
SELECT matches((SELECT val FROM ref WHERE name = 'e1'), '^[0-9a-f-]{36}$', 'Dora requests the export of Ana''s data');
SELECT is(pg_temp.ask('iva', $$ SELECT (app.approve_student_data_export({e1}, 'izmisljeni-posao-5') IS NOT NULL)::text $$), 'true',
  'Iva approves it');

-- 3. Who acted, per row.
CREATE FUNCTION pg_temp.named(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(actor_role || ' ' || action || coalesce(' ' || subject_role, '')
                                                         || ' by ' || coalesce(actor_name, '-'),
                                                         ' | ' ORDER BY action, actor_role, subject_role), '')
                                 FROM app.admin_action_log() $q$)
$$;
SELECT is(pg_temp.named('iva'),
  'institution_admin export_approved by Iva Izmišljena'
  ' | registry_clerk export_requested by Dora Primjerić'
  ' | institution_admin hold_placed by Iva Izmišljena'
  ' | operator hold_released by -'
  ' | institution_admin role_confirmed network_engineer by Iva Izmišljena'
  ' | institution_admin role_confirmed teacher by -'
  ' | operator role_confirmed institution_admin by -'
  ' | operator role_confirmed registry_clerk by -'
  ' | institution_admin role_revoked teacher by Iva Izmišljena'
  ' | institution_admin rule_published by Iva Izmišljena'
  ' | institution_admin threshold_changed by Iva Izmišljena',
  'every row names the account that acted; the operator is never named (the unnamed teacher row is the operator''s'
  ' appointment of Iva, which audit.teacher_role_event keeps with no acting account)');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.admin_action_log()
                                 WHERE actor_name ~ '(Ana|Studentić|Boris|Mrežić|Marko|Nastavnić)' $$),
  '0', 'nobody an action concerns (Ana, Boris, Marko) is named');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.admin_action_log() l, ref r
                                 WHERE r.val = l.actor_name OR l.actor_name ~* '(slu.aj|zahtjev|provjera|razlog)' $$),
  '0', 'a name is never an id, a case, a request or a reason');

-- 4. Another institution: Lea reads only fak-b and has no name of her own.
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(actor_role || ' ' || action || ' by ' || coalesce(actor_name, '-'), ' | '
                                                   ORDER BY action, actor_role) FROM app.admin_action_log() $$),
  'institution_admin role_confirmed by - | operator role_confirmed by -',
  'no name of fak-a reaches fak-b; an account without a name reads as no name');

-- 5. The name is read, never kept: without it the row stays, unnamed.
DELETE FROM identity.person_name WHERE user_id = pg_temp.id('iva');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.admin_action_log() WHERE actor_name IS NOT NULL $$), '1',
  'once Iva''s name is gone only Dora''s request is named');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.admin_action_log()'), '11', 'and every row is still there');

-- 6. Who reads it is unchanged.
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM app.admin_action_log()'), 'ZD403: forbidden',
  a.name || ' does not read the log')
FROM (VALUES ('vesna'), ('dora'), ('boris')) AS a (name);
SELECT is(pg_temp.ask('anon', 'SELECT count(*)::text FROM app.admin_action_log()'), 'ZD401: not authenticated',
  'no session, no log');

SELECT * FROM finish();
ROLLBACK;
