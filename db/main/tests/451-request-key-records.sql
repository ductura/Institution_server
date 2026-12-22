-- ARH-S9b: the shared request key (436-request-key.sql) on the actions that leave a second official
-- record of an institution or of the platform (migration 20261227396000): a legal hold, a version of a
-- thesis form, a practice and its journal, a paper sheet of a questionnaire, a calibration sample and
-- the incidents of the platform. The rules are those of 450-request-key-work-evidence.sql. Two open
-- connections are in tests/db/request-key-records-race.integration.test.ts. All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();
\ir fixtures/peer-review.inc

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004510' || lpad(n::text, 2, '0')
  FROM generate_series(1, 20) n;
INSERT INTO ref VALUES
  ('alarm', '00000000-0000-4000-8000-00000000a1a1'), ('ms5', '00000000-0000-4000-8000-0000004510a5');

CREATE FUNCTION pg_temp.count_of(p_table text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  EXECUTE 'SELECT count(*) FROM ' || p_table INTO v_count;
  RETURN v_count;
END $$;

-- 1. Catalogue.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef,
         p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default",
         has_function_privilege('public', p.oid, 'EXECUTE')
    FROM unnest(ARRAY[
      'app.place_legal_hold_with_key(uuid, text, text, text)',
      'app.publish_thesis_form_with_key(uuid, text, text, text[], boolean)',
      'app.open_practice_placement_with_key(uuid, uuid, text, date, date)',
      'app.add_practice_entry_with_key(uuid, uuid, date, numeric, text, uuid)',
      'app.manual_questionnaire_response_with_key(uuid, uuid, jsonb)',
      'app.add_peer_review_calibration_sample_with_key(uuid, uuid, text, text, jsonb)',
      'app.operator_ops_incident_open_with_key(uuid, uuid, uuid, text, text, text)',
      'app.operator_ops_incident_update_with_key(uuid, uuid, text, text, text)',
      'institution.require_open_mentorship(uuid)',
      'institution.require_practice_student(uuid)',
      'institution.ops_incident_of_key(uuid, uuid)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('app.place_legal_hold_with_key(uuid, text, text, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.publish_thesis_form_with_key(uuid, text, text, text[], boolean)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.open_practice_placement_with_key(uuid, uuid, text, date, date)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.add_practice_entry_with_key(uuid, uuid, date, numeric, text, uuid)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.manual_questionnaire_response_with_key(uuid, uuid, jsonb)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.add_peer_review_calibration_sample_with_key(uuid, uuid, text, text, jsonb)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.operator_ops_incident_open_with_key(uuid, uuid, uuid, text, text, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.operator_ops_incident_update_with_key(uuid, uuid, text, text, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.require_open_mentorship(uuid)', 'ductus_identity', false, true, NULL, false),
            ('institution.require_practice_student(uuid)', 'ductus_identity', false, true, NULL, false),
            ('institution.ops_incident_of_key(uuid, uuid)', 'ductus_identity', false, true, NULL, false) $$,
  'the actions are open to the web role alone and the helpers to nobody');

-- 2. What the actions stand on: a round of peer review, two open questionnaires, practices of two
-- mentored students, and Lea as the operator of the platform, with an alarm and two incidents.
SELECT is(pg_temp.set_round('vesna', 2), 'ok', 'the round is set');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher');
SELECT is(pg_temp.set_round('vesna', 2, NULL, '{z2}'), 'ok', 'and one in the second course');
INSERT INTO ref SELECT 'q' || n, pg_temp.ask('vesna', format('SELECT app.create_questionnaire({k1}, %L, %L)', 'Upitnik ' || n,
  '[{"kind": "text", "text": "Što biste promijenili?"}]')) FROM generate_series(1, 2) n;
SELECT is(pg_temp.code('vesna', format('SELECT app.set_questionnaire_state({q%s}, ''open'')', n)), 'ok', 'the questionnaire is open')
  FROM generate_series(1, 2) n;
CREATE FUNCTION pg_temp.sheet(p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object('questionId', id, 'value', p_text))::text
    FROM institution.questionnaire_question WHERE questionnaire_id = pg_temp.id('q1')
$$;
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type, started_at)
VALUES (pg_temp.id('ms5'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('dora'), 'master_thesis', now() - interval '5 days');
SET CONSTRAINTS ALL IMMEDIATE;
INSERT INTO ref SELECT 'pp' || n, pg_temp.ask('marko', format(
  'SELECT app.open_practice_placement({ms1}, %L, current_date - 5, current_date + 5)', 'Udruga ' || n)) FROM generate_series(1, 2) n;
INSERT INTO ref SELECT 'pe' || n, pg_temp.ask('ana', format(
  'SELECT app.add_practice_entry({pp1}, current_date - 1, 4, %L, NULL)', 'Prvi dan ' || n)) FROM generate_series(1, 2) n;
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('lea'), pg_temp.id('fak_b'));
INSERT INTO identity.ops_alarm (id, kind, category, first_raised_at, last_raised_at, raise_count, resolved_at)
VALUES (pg_temp.id('alarm'), 'ready_storage', 'operational', now() - interval '10 minutes', now() - interval '5 minutes', 2, NULL);
INSERT INTO ref SELECT 'inc' || n, pg_temp.ask('lea',
  'SELECT incident_id FROM app.operator_ops_incident_open(NULL, NULL, ''investigating'', ''Interna bilješka'', NULL)') FROM generate_series(1, 2) n;
SELECT ok(val ~ '^[0-9a-f-]{36}$', name || ' exists') FROM ref WHERE name ~ '^(q|pp|pe|inc)[12]$' ORDER BY name;

-- 3. The eight actions. <key> and <what> stand for the key and the content.
CREATE TEMP TABLE act (n int, name text, who text, call text, what text, other text, broken text, stored text);
INSERT INTO act VALUES
  (1, 'a legal hold', 'iva', 'SELECT app.place_legal_hold_with_key(<key>, ''work'', ''doc-a'', <what>)::text',
    '''Predmet 1/2026''', '''Predmet 2/2026''', '''''', 'evidence.legal_hold'),
  (2, 'a version of a thesis form', 'iva',
    'SELECT t::text FROM app.publish_thesis_form_with_key(<key>, ''prijava-teme'', <what>, ''{master_thesis,bachelor_thesis}'', true) t',
    '''Prijava teme''', '''Prijava teme rada''', '''   ''', 'institution.thesis_form'),
  (3, 'a practice', 'marko',
    'SELECT app.open_practice_placement_with_key({ms1}, <key>, <what>, current_date - 5, current_date + 5)::text',
    '''Udruga Kompost''', '''Udruga Vrt''', '''''', 'institution.practice_placement'),
  (4, 'an entry of the journal', 'ana',
    'SELECT app.add_practice_entry_with_key({pp1}, <key>, current_date - 1, 4, <what>, NULL)::text',
    '''Drugi dan.''', '''Treći dan.''', '''''', 'institution.practice_entry'),
  (5, 'a paper sheet', 'vesna', 'SELECT ''entered'' || app.manual_questionnaire_response_with_key({q1}, <key>, <what>)::text',
    quote_literal(pg_temp.sheet('Više kontejnera')), quote_literal(pg_temp.sheet('Manje posla')), '''[]''', 'institution.questionnaire_response'),
  (6, 'a calibration sample', 'vesna',
    'SELECT app.add_peer_review_calibration_sample_with_key({z1}, <key>, <what>, ''Izmišljeni tekst uzorka.'', ''{"r1": 4, "r2": 2}'')::text',
    '''Uzorak A''', '''Uzorak B''', ''' ''', 'institution.peer_review_calibration_sample'),
  (7, 'an incident', 'lea',
    'SELECT concat_ws('' '', incident_id, institution_id, alarm_id, state, public_message, opened_at, resolved_at, operator_id) FROM app.operator_ops_incident_open_with_key(<key>, {fak_a}, {alarm}, ''investigating'', <what>, ''Smetnje u radu'')',
    '''Prva bilješka''', '''Druga bilješka''', '''''', 'identity.ops_incident'),
  (8, 'a change of an incident', 'lea',
    'SELECT concat_ws('' '', incident_id, institution_id, alarm_id, state, public_message, opened_at, resolved_at, operator_id) FROM app.operator_ops_incident_update_with_key({inc1}, <key>, ''monitoring'', <what>, NULL)',
    '''Prva bilješka''', '''Druga bilješka''', '''''', 'audit.ops_journal WHERE kind = ''incident_updated''');
CREATE FUNCTION pg_temp.go(p_n int, p_who text, p_key text, p_what text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, replace(replace(call, '<key>', p_key), '<what>', p_what)) FROM act WHERE n = p_n
$$;
CREATE TEMP TABLE got AS SELECT n, pg_temp.count_of(stored) AS before, NULL::text AS first FROM act;
UPDATE got SET first = pg_temp.go(act.n, who, '{key1}', what) FROM act WHERE act.n = got.n;
SELECT ok(first IS NOT NULL AND first !~ '^[0-9A-Z]{5}: ', name || ' is written: ' || coalesce(left(first, 40), 'NULL')) FROM act JOIN got USING (n) ORDER BY n;
SELECT is(pg_temp.go(n, who, '{key1}', what), first, name || ', repeated, answers the first one') FROM act JOIN got USING (n) ORDER BY n;
SELECT is(pg_temp.count_of(stored), before + 1, name || ' is written once') FROM act JOIN got USING (n) ORDER BY n;
SELECT is(pg_temp.go(n, who, '{key1}', other), 'ZD409: conflict', name || ': other content under the key is refused') FROM act ORDER BY n;
SELECT is(pg_temp.go(n, who, 'NULL', what), 'ZD422: invalid input', name || ': the variant with a key requires one') FROM act ORDER BY n;
SELECT is(pg_temp.go(n, who, '{key2}', broken), 'ZD422: invalid input', name || ' that is refused') FROM act ORDER BY n;
SELECT ok(pg_temp.go(n, who, '{key2}', other) !~ '^[0-9A-Z]{5}: ', name || ' leaves its key free') FROM act ORDER BY n;
SELECT is(pg_temp.count_of(stored), before + 2, name || ' under another key is a second one') FROM act JOIN got USING (n) ORDER BY n;

-- Who may not do the action learns nothing about a used key, as in 450.
CREATE TEMP TABLE outsider AS
  SELECT a.n, w.who, CASE WHEN w.who IN ('anon', 'expired') THEN 'ZD401: not authenticated'
                          WHEN a.n IN (1, 2, 7, 8) THEN 'ZD403: forbidden' ELSE 'ZD404: not found' END AS expected
    FROM act a CROSS JOIN (VALUES ('ana'), ('boris'), ('vesna'), ('marko'), ('iva'), ('lea'), ('petra'), ('tomo'), ('anon'), ('expired')) AS w(who)
   WHERE w.who <> a.who AND NOT (a.n IN (1, 2) AND w.who = 'lea');
SELECT is(pg_temp.go(n, o.who, '{key1}', what), o.expected, name || ' under a used key: ' || o.who || ' is refused')
  FROM act JOIN outsider o USING (n) ORDER BY n, o.who;
SELECT is(pg_temp.go(n, o.who, '{key9}', what), o.expected, name || ': ' || o.who || ' cannot tell a used key from a free one')
  FROM act JOIN outsider o USING (n) ORDER BY n, o.who;
SELECT is(pg_temp.count_of(stored), before + 2, name || ': the refusals wrote nothing') FROM act JOIN got USING (n) ORDER BY n;

-- 4. What a repeat adds beside the record.
SELECT is((SELECT count(*)::integer FROM institution.thesis_form WHERE code = 'prijava-teme'), 2, 'two versions of the form, not four');
SELECT is(pg_temp.ask('lea', $q$ SELECT concat_ws(' ', state, replayed) FROM app.operator_ops_incident_open_with_key(
  {key5}, NULL, NULL, 'investigating', 'Bilješka', NULL) $q$), 'investigating f', 'the first request opens an incident');
INSERT INTO ref SELECT 'inc3', outcome_id::text FROM institution.request_key WHERE request_key = pg_temp.id('key5');
SELECT is(pg_temp.code('lea', $q$ SELECT 1 FROM app.operator_ops_incident_update({inc3}, 'monitoring', 'Bilješka', NULL) $q$), 'ok', 'it moves on');
SELECT is(pg_temp.ask('lea', $q$ SELECT concat_ws(' ', state, replayed) FROM app.operator_ops_incident_open_with_key(
  {key5}, NULL, NULL, 'investigating', 'Bilješka', NULL) $q$), 'monitoring t', 'a repeat answers the incident as it stands now');

-- 5. Every field of the content counts: the same key with only that field changed is a conflict. Each
-- changed value is one the caller has the relation to, so the refusal is the key's.
CREATE FUNCTION pg_temp.with_field(p_actor text, p_call text, p_base jsonb, p_field text, p_value text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(p_call, VARIADIC ARRAY(
    SELECT CASE WHEN b.value->>0 = p_field THEN p_value ELSE b.value->>1 END
      FROM jsonb_array_elements(p_base) WITH ORDINALITY AS b (value, n) ORDER BY b.n)))
$$;
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text LANGUAGE sql AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE TEMP TABLE call (what text, actor text, statement text, base jsonb);
INSERT INTO call VALUES
  ('hold', 'iva', 'SELECT app.place_legal_hold_with_key({key20}, %L, %L, %L)::text',
   '[["subjectType", "work"], ["subject", "doc-a"], ["case", "Predmet 3/2026"]]'),
  ('form', 'iva', 'SELECT t::text FROM app.publish_thesis_form_with_key({key20}, %L, %L, %L, %L) t',
   '[["code", "obrazac"], ["title", "Obrazac"], ["workTypes", "{master_thesis,bachelor_thesis}"], ["active", "true"]]'),
  ('practice', 'marko', 'SELECT app.open_practice_placement_with_key(%L, {key20}, %L, current_date + %L::integer, current_date + %L::integer)::text',
   jsonb_build_array(jsonb_build_array('mentorship', pg_temp.val('ms1')), '["organisation", "Udruga Polje"]'::jsonb,
     '["startsOn", "-3"]'::jsonb, '["endsOn", "3"]'::jsonb)),
  ('entry', 'ana', 'SELECT app.add_practice_entry_with_key(%L, {key20}, current_date + %L::integer, %L, %L, %L)::text',
   jsonb_build_array(jsonb_build_array('placement', pg_temp.val('pp1')), '["date", "-1"]'::jsonb, '["hours", "2.5"]'::jsonb,
     '["text", "Ispravak."]'::jsonb, jsonb_build_array('corrects', pg_temp.val('pe1')))),
  ('sheet', 'vesna', 'SELECT ''entered'' || app.manual_questionnaire_response_with_key(%L, {key20}, %L)::text',
   jsonb_build_array(jsonb_build_array('questionnaire', pg_temp.val('q1')), jsonb_build_array('answers', pg_temp.sheet('Bez promjena')))),
  ('sample', 'vesna', 'SELECT app.add_peer_review_calibration_sample_with_key(%L, {key20}, %L, %L, %L)::text',
   jsonb_build_array(jsonb_build_array('assignment', pg_temp.val('z1')), '["title", "Uzorak C"]'::jsonb, '["text", "Tekst uzorka."]'::jsonb,
     '["levels", "{\"r1\": 4, \"r2\": 2}"]'::jsonb)),
  ('incident', 'lea', 'SELECT incident_id::text FROM app.operator_ops_incident_open_with_key({key20}, %L, %L, %L, %L, %L)',
   jsonb_build_array(jsonb_build_array('institution', pg_temp.val('fak_a')), jsonb_build_array('alarm', pg_temp.val('alarm')),
     '["state", "investigating"]'::jsonb, '["note", "Bilješka"]'::jsonb, '["publicMessage", "Smetnje"]'::jsonb)),
  ('change', 'lea', 'SELECT incident_id::text FROM app.operator_ops_incident_update_with_key(%L, {key20}, %L, %L, %L)',
   jsonb_build_array(jsonb_build_array('incident', pg_temp.val('inc2')), '["state", "monitoring"]'::jsonb,
     '["note", "Bilješka"]'::jsonb, '["publicMessage", null]'::jsonb));
CREATE TEMP TABLE written AS SELECT what, pg_temp.with_field(actor, statement, base, NULL, NULL) AS answer FROM call;
SELECT ok(answer !~ '^[0-9A-Z]{5}: ', what || ': the first request writes') FROM written;
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, f.field, f.value), 'ZD409: conflict', format('%s: another %s under the key', c.what, f.field))
  FROM call c JOIN (VALUES
    ('hold', 'subjectType', 'assignment'), ('hold', 'subject', 'doc-b'), ('hold', 'case', 'Predmet 4/2026'),
    ('form', 'code', 'obrazac-2'), ('form', 'title', 'Drugi obrazac'), ('form', 'workTypes', '{master_thesis}'), ('form', 'active', 'false'),
    ('practice', 'mentorship', pg_temp.val('ms5')), ('practice', 'organisation', 'Udruga Livada'),
    ('practice', 'startsOn', '-2'), ('practice', 'endsOn', '4'),
    ('entry', 'placement', pg_temp.val('pp2')), ('entry', 'date', '-2'), ('entry', 'hours', '3'), ('entry', 'text', 'Drugi ispravak.'),
    ('entry', 'corrects', pg_temp.val('pe2')), ('entry', 'corrects', NULL),
    ('sheet', 'questionnaire', pg_temp.val('q2')), ('sheet', 'answers', pg_temp.sheet('Druga promjena')),
    ('sample', 'assignment', pg_temp.val('z2')), ('sample', 'title', 'Uzorak D'), ('sample', 'text', 'Drugi tekst.'),
    ('sample', 'levels', '{"r1": 4, "r2": 3}'),
    ('incident', 'institution', NULL), ('incident', 'alarm', NULL), ('incident', 'state', 'identified'),
    ('incident', 'note', 'Druga bilješka'), ('incident', 'publicMessage', 'Prekid'), ('incident', 'publicMessage', NULL),
    ('change', 'incident', pg_temp.val('inc1')), ('change', 'state', 'resolved'), ('change', 'note', 'Druga bilješka'),
    ('change', 'publicMessage', 'Smetnje')
  ) f (what, field, value) USING (what);
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, NULL, NULL), w.answer, c.what || ': the first content is still its repeat')
  FROM call c JOIN written w USING (what);
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, f.field, f.value), w.answer, format('%s: %s written another way is the same content', c.what, f.field))
  FROM call c JOIN written w USING (what) JOIN (VALUES
    ('form', 'workTypes', '{bachelor_thesis,master_thesis}'), ('entry', 'hours', '2.50')) f (what, field, value) USING (what);

-- 6. When the relation or the office ends, so does the right to a repeat.
UPDATE institution.mentorship SET ended_at = clock_timestamp() WHERE id = pg_temp.id('ms1');
SELECT is(pg_temp.go(3, 'marko', '{key1}', what), 'ZD404: not found', 'a former mentor learns nothing about the key') FROM act WHERE n = 3;
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.go(n, 'lea', '{key1}', what), 'ZD403: forbidden', name || ': a former operator learns nothing about the key') FROM act WHERE n IN (7, 8);
UPDATE institution.course_member SET member_to = clock_timestamp() WHERE user_id = pg_temp.id('vesna');
SELECT is(pg_temp.go(n, 'vesna', '{key1}', what), 'ZD404: not found', name || ': a former teacher learns nothing about the key') FROM act WHERE n IN (5, 6);

SELECT * FROM finish();
ROLLBACK;
