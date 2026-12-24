-- FAK-10-SRV, part 1 (20261227550000; D-340, D-341, attack plan Ductus#2086): what a faculty itself
-- writes about the use of AI, in versions, and the version an assignment is bound to. The numbers in
-- brackets are those of the plan. Everything is invented; the shapes are those of the documents of
-- Croatian faculties (a scale or none, a rule and a recommendation in one document, two provisions of
-- one document that do not agree, a document that names no body and no date).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Alfa has a scale, Beta none; Delta is the one faculty of the other institution.
INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
  ('delta-test', 'Fakultet Delta (test)', 'jedna.example', false);
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('iva'), pg_temp.id('fak_a'), 'Iva', 'Primjer');
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_a');
UPDATE identity.institution SET aai_home_org = 'jedna.example' WHERE id = pg_temp.id('fak_b');

CREATE FUNCTION pg_temp.doc(p_over jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('name', 'Smjernice (test)', 'body', 'Vijeće (test)', 'dated', '2026-02-19',
                            'url', 'https://alfa.example/smjernice.pdf') || p_over $$;
CREATE FUNCTION pg_temp.item(p_over jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('topic', 'allowed', 'applies', 'all', 'force', 'required', 'quote', false, 'level', NULL,
                            'heading', NULL, 'text', 'Jezična provjera vlastitog teksta.', 'document', 0, 'place', 't. 5') || p_over $$;
CREATE FUNCTION pg_temp.record(p_items jsonb, p_documents jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('documents', coalesce(p_documents, jsonb_build_array(pg_temp.doc())), 'items', p_items) $$;
-- A record whose one text tells the versions apart.
CREATE FUNCTION pg_temp.says(p_text text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.record(jsonb_build_array(pg_temp.item(jsonb_build_object('text', p_text)))) $$;
CREATE FUNCTION pg_temp.put(p_actor text, p_unit text, p_expected integer, p_content jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_publish_faculty_ai_record(%L, %L, %L)', p_unit, p_expected, p_content)) $$;
CREATE FUNCTION pg_temp.look(p_actor text, p_unit text, p_version integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_check_faculty_ai_record(%L, %L) IS NOT NULL', p_unit, p_version)) $$;
CREATE FUNCTION pg_temp.latest(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT string_agg(concat_ws(' ', unit_id, coalesce(version_no::text, 'none'),
      content #>> '{items,0,text}', published_by_name, checked_by_name, checked_at >= published_at), ', ')
    FROM institution.admin_faculty_ai_records() $q$) $$;
CREATE FUNCTION pg_temp.rows() RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM institution.faculty_ai_record) || ' ' || (SELECT count(*) FROM institution.faculty_ai_record_check) $$;

-- 1. Catalogue (7.4, 7.6).
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
          AND NOT EXISTS (SELECT 1 FROM pg_roles r
                           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence')
                             AND has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')),
          c.oid::regclass || ' has forced RLS, the identity owner and no privilege for a runtime role')
  FROM pg_class c WHERE c.oid IN ('institution.faculty_ai_record'::regclass, 'institution.faculty_ai_record_check'::regclass);
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || p.proname
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'institution'
       CROSS JOIN (SELECT 'public' AS rolname UNION ALL SELECT unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
                                                                            'ductus_auth', 'ductus_evidence'])) r
      WHERE p.proname ~ '(_ai_record|plain_paragraph)' AND has_function_privilege(r.rolname, p.oid, 'EXECUTE') $$,
  ARRAY['ductus_app admin_faculty_ai_records', 'ductus_app admin_publish_faculty_ai_record', 'ductus_app admin_check_faculty_ai_record'],
  'only the web role calls the three functions of the administrator, and nobody the helpers');
SELECT ok(NOT has_schema_privilege('ductus_identity', s, 'CREATE'), 'no CREATE is left on ' || s)
  FROM unnest(ARRAY['institution', 'app']) s;
SELECT bag_eq(
  $$ SELECT source || ' ' || data_class FROM app.institution_exit_sources() WHERE source ~ 'faculty_ai_record' $$,
  ARRAY['institution.faculty_ai_record 10', 'institution.faculty_ai_record_check 10'], 'both tables leave with the institution');

-- 2. Who may (5.2).
SELECT is(x.got, x.refusal, x.what)
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS w (a, refusal)
  CROSS JOIN LATERAL (VALUES
    (pg_temp.latest(w.a), w.refusal, w.a || ' does not read the records'),
    (pg_temp.put(w.a, 'alfa-test', 0, pg_temp.says('A')), w.refusal, w.a || ' publishes none'),
    (pg_temp.put(w.a, 'alfa-test', 0, '{}'), w.refusal, w.a || ' does not learn that the input is wrong'),
    (pg_temp.look(w.a, 'alfa-test', 1), w.refusal, w.a || ' confirms no source')) AS x (got, refusal, what);

-- 3. Only a known faculty of the institution (3.2, 3.3). Nothing is proposed.
SELECT is(pg_temp.latest('iva'), 'alfa-test none, beta-test none', 'two faculties without a record, and no row for the rest');
SELECT is(pg_temp.put('iva', u, 0, pg_temp.says('A')), 'ZD422: invalid input', 'no record for ' || coalesce('"' || u || '"', 'what no faculty runs'))
  FROM unnest(ARRAY['delta-test', 'nema-test', '', ' alfa-test', NULL]) u;
SELECT is(pg_temp.look('iva', 'delta-test', 1), 'ZD422: invalid input', 'nor is a source of another institution confirmed');
SELECT is(pg_temp.look('iva', 'alfa-test', v), 'ZD409: conflict', 'no source to confirm without a record')
  FROM unnest(ARRAY[0, 1, NULL]) v;

-- 4. What is a record (6.1, 6.3, 6.6 to 6.8, 6.14).
SELECT is(pg_temp.put('iva', 'alfa-test', 0, c), 'ZD422: invalid input', what)
  FROM (VALUES
    (NULL::jsonb, 'nothing'), ('null', 'null'), ('[]', 'a list'), ('{}', 'an empty object'),
    (pg_temp.says('A') || '{"note": "x"}', 'an unknown field'),
    (pg_temp.says('A') - 'documents', 'no documents'),
    (pg_temp.record('[]'), 'no items'), (pg_temp.record('{}'), 'items that are no list'), (pg_temp.record('[1]'), 'an item that is a number'),
    (pg_temp.record(jsonb_build_array(pg_temp.item()), '[]'), 'an empty list of documents'),
    (pg_temp.record((SELECT jsonb_agg(pg_temp.item()) FROM generate_series(1, 101))), 'more than 100 items'),
    (pg_temp.record(jsonb_build_array(pg_temp.item()), (SELECT jsonb_agg(pg_temp.doc()) FROM generate_series(1, 6))), 'more than five documents')
  ) AS x (c, what);
SELECT is(pg_temp.put('iva', 'alfa-test', 0, pg_temp.record(jsonb_build_array(pg_temp.item()), jsonb_build_array(d))), 'ZD422: invalid input', 'a document with ' || what)
  FROM (VALUES
    (pg_temp.doc('{"name": null}'), 'no name'), (pg_temp.doc('{"name": ""}'), 'an empty name'), (pg_temp.doc() - 'name', 'the name left out'),
    (pg_temp.doc() - 'body', 'the body left out and not said to be missing'), (pg_temp.doc() - 'dated', 'the day left out and not said to be missing'),
    (pg_temp.doc('{"body": " "}'), 'a blank body'),
    (pg_temp.doc('{"dated": "2026-02-30"}'), 'a day that does not exist'), (pg_temp.doc('{"dated": "19. 2. 2026."}'), 'a day in another form'),
    (pg_temp.doc(jsonb_build_object('dated', to_char(now() AT TIME ZONE 'Europe/Zagreb' + interval '2 days', 'YYYY-MM-DD'))), 'a day to come'),
    (pg_temp.doc('{"url": null}'), 'no address'), (pg_temp.doc('{"url": "http://alfa.example/a.pdf"}'), 'an address that is not https'),
    (pg_temp.doc('{"url": "javascript:alert(1)"}'), 'an address that is a script'), (pg_temp.doc('{"url": "https://alfa.example/a b"}'), 'a space in the address'),
    (pg_temp.doc('{"url": "https://korisnik@alfa.example/"}'), 'a user in the address'), (pg_temp.doc('{"url": "https://alfa/"}'), 'an address without a domain'),
    (pg_temp.doc(jsonb_build_object('url', 'https://alfa.example/' || repeat('a', 2048))), 'too long an address'),
    (pg_temp.doc('{"pages": 5}'), 'an unknown field'), (pg_temp.doc('{"name": 5}'), 'a number for a name')
  ) AS x (d, what);
SELECT is(pg_temp.put('iva', 'alfa-test', 0, pg_temp.record(jsonb_build_array(i))), 'ZD422: invalid input', 'an item with ' || what)
  FROM (VALUES
    (pg_temp.item('{"topic": "opinion"}'), 'an unknown topic'), (pg_temp.item('{"applies": "exam"}'), 'an unknown kind of work'),
    (pg_temp.item('{"force": "must"}'), 'an unknown force'), (pg_temp.item('{"force": null}'), 'no force'), (pg_temp.item() - 'force', 'the force left out'),
    (pg_temp.item('{"quote": "yes"}'), 'a quote that is a text'), (pg_temp.item() - 'quote', 'the mark of a quote left out'),
    (pg_temp.item('{"quote": true, "place": null}'), 'a quote without its place'), (pg_temp.item('{"place": null}'), 'no place'),
    (pg_temp.item('{"place": ""}'), 'an empty place'), (pg_temp.item() - 'place', 'the place left out'),
    (pg_temp.item('{"document": 1}'), 'a document that is not there'), (pg_temp.item('{"document": -1}'), 'a negative document'),
    (pg_temp.item('{"document": 0.5}'), 'half a document'), (pg_temp.item('{"document": "0"}'), 'a document as a text'),
    (pg_temp.item('{"text": ""}'), 'no text'), (pg_temp.item('{"text": "   "}'), 'a text of spaces'), (pg_temp.item('{"text": " A"}'), 'a space before the text'),
    (pg_temp.item(jsonb_build_object('text', repeat('a', 2001))), 'too long a text'), (pg_temp.item('{"text": "<b>A</b>"}'), 'markup'),
    (pg_temp.item(jsonb_build_object('text', E'A\nB')), 'a line break'), (pg_temp.item(jsonb_build_object('text', U&'A\00A0B')), 'a space that is not the ordinary one'),
    (pg_temp.item(jsonb_build_object('text', U&'A\202EB')), 'a mark of direction'), (pg_temp.item(jsonb_build_object('text', U&'A\200BB')), 'an invisible character'),
    (pg_temp.item('{"level": 3}'), 'a level the record does not define'), (pg_temp.item('{"topic": "default", "level": 1}'), 'a default level the record does not define'),
    (pg_temp.item('{"topic": "level", "heading": "Razina"}'), 'a level without a number'), (pg_temp.item('{"topic": "level", "level": 1}'), 'a level without a name'),
    (pg_temp.item('{"topic": "level", "level": 1.5, "heading": "Razina"}'), 'a level and a half'),
    (pg_temp.item('{"topic": "level", "level": 10, "heading": "Razina"}'), 'a level above nine'), (pg_temp.item('{"note": "x"}'), 'an unknown field')
  ) AS x (i, what);
SELECT is(pg_temp.put('iva', 'alfa-test', 0, pg_temp.record(jsonb_build_array(
    pg_temp.item('{"topic": "level", "level": 1, "heading": "Prva"}'), pg_temp.item('{"topic": "level", "level": 1, "heading": "Druga"}')))),
  'ZD422: invalid input', 'one level defined twice');
SELECT is(pg_temp.put('iva', 'alfa-test', NULL, pg_temp.says('A')), 'ZD422: invalid input', 'without saying which version was seen');
SELECT is(pg_temp.rows(), '0 0', 'no refusal left a version or a check');

-- 5. Each shape is kept letter by letter (6.1 to 6.4, 6.7 to 6.12).
CREATE TEMP TABLE shape AS SELECT * FROM (VALUES
  ('alfa-test', pg_temp.record(jsonb_build_array(
     pg_temp.item('{"topic": "level", "level": 0, "heading": "Bez uporabe", "text": "Umjetna inteligencija se ne koristi."}'),
     pg_temp.item('{"topic": "level", "level": 3, "heading": "Izolirani zadaci", "text": "Manji zadaci uz odobrenje."}'),
     pg_temp.item('{"topic": "default", "applies": "thesis", "level": 0, "text": "Bez dogovora vrijedi razina 0.", "place": "poglavlje o završnim radovima"}'),
     pg_temp.item('{"topic": "default", "applies": "assessment", "level": 0, "force": "recommended", "text": "Za provjere znanja osnovni pristup je razina 0."}'),
     pg_temp.item('{"quote": true, "topic": "not_allowed", "text": "„Sadržaj se ne smije prikazati kao vlastiti”; čl. 8.", "place": "čl. 8. st. 4"}')))),
  ('beta-test', pg_temp.record(jsonb_build_array(
     pg_temp.item('{"topic": "precedence", "text": "Prednost imaju strože, drugačije ili konkretnije upute.", "place": "t. 1"}'),
     pg_temp.item('{"topic": "precedence", "text": "Prednost imaju upute kada su stroža.", "place": "završna odredba", "document": 1}')),
     jsonb_build_array(pg_temp.doc('{"body": null, "dated": null}'), pg_temp.doc('{"url": "https://beta.example"}'))))
) AS s (unit, content);
GRANT SELECT ON shape TO PUBLIC;
SELECT is(pg_temp.put('iva', s.unit, 0, s.content), '1', s.unit || ' has its first version') FROM shape s ORDER BY s.unit;
SELECT results_eq($$ SELECT r.unit_id, r.content FROM institution.faculty_ai_record r ORDER BY 1 $$, $$ SELECT * FROM shape ORDER BY 1 $$,
  'both records are read as they were written');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*) FROM institution.admin_faculty_ai_records() r JOIN shape s ON s.unit = r.unit_id AND s.content = r.content $$),
  '2', 'and so the administrator reads them, each faculty its own');
SELECT is(pg_temp.latest('lea'), 'delta-test none', 'another institution sees none of them');

-- 6. Versions (4.6, 4.7, 4.9, 4.10).
SELECT is(pg_temp.put('iva', 'alfa-test', 1, pg_temp.says('A2')), '2', 'the second version of Alfa');
SELECT is(pg_temp.put('iva', 'alfa-test', 1, pg_temp.says('A2')), '2', 'the same request again is answered the same');
SELECT is(pg_temp.put('iva', 'alfa-test', 2, pg_temp.says('A2')), '2', 'the same text is no new version');
SELECT is(pg_temp.put('iva', 'alfa-test', v, pg_temp.says('A3')), 'ZD409: conflict', 'published over version ' || v)
  FROM unnest(ARRAY[-1, 0, 1, 3]) v;
SELECT is(pg_temp.rows(), '3 3', 'three versions, each with one check of its source');
SELECT is(pg_temp.look('iva', 'alfa-test', 1), 'ZD409: conflict', 'an old version is not checked again');
SELECT is(pg_temp.look('iva', 'alfa-test', 2), 'true', 'the source of the latest is');
SELECT is(pg_temp.rows(), '3 4', 'a new check is no new version');
SELECT is(pg_temp.latest('iva'),
  'alfa-test 2 A2 Iva Primjer Iva Primjer t, beta-test 1 Prednost imaju strože, drugačije ili konkretnije upute. Iva Primjer Iva Primjer t',
  'the latest version of each, who published it and who checked it');
SELECT is((SELECT count(*)::int FROM institution.faculty_ai_record r JOIN shape s ON s.unit = r.unit_id AND s.content = r.content AND r.version_no = 1),
  2, 'the first version of Alfa is still what it was');
SELECT throws_ok(q, 'ZD403', 'append-only row', 'refused also to the owner: ' || q)
  FROM unnest(ARRAY['UPDATE institution.faculty_ai_record SET version_no = 9', 'DELETE FROM institution.faculty_ai_record',
                    'UPDATE institution.faculty_ai_record_check SET checked_at = now()', 'DELETE FROM institution.faculty_ai_record_check',
                    'TRUNCATE institution.faculty_ai_record_check']) q;
-- Without CASCADE the foreign keys refuse it first, so the trigger is asked for by its name.
SELECT ok(EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'institution.faculty_ai_record'::regclass AND tgenabled = 'O'
                     AND tgname = 'faculty_ai_record_no_truncate' AND tgfoid = 'audit.reject_change()'::regprocedure), 'nor are the versions emptied');

-- 7. The version of an assignment (3.1 to 3.5, 4.1 to 4.4, 4.8, 4.12, 4.13).
CREATE FUNCTION pg_temp.add(p_assignment text, p_type text DEFAULT 'essay', p_record uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
                                              ai_purposes, evidence_profile, import_allowed, created_by, faculty_ai_record_id)
  SELECT v.assignment_id, v.version_no + 1, v.title, v.instructions, p_type, v.opens_at, v.due_at, v.ai_policy, v.ai_purposes,
         v.evidence_profile, v.import_allowed, v.created_by, p_record
    FROM institution.assignment_version v WHERE v.assignment_id = pg_temp.id(p_assignment) ORDER BY v.version_no DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.bound(p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(concat_ws(' ', v.version_no || ':', coalesce(r.unit_id || ' ' || r.version_no, 'none')), ', ' ORDER BY v.version_no)
    FROM institution.assignment_version v LEFT JOIN institution.faculty_ai_record r ON r.id = v.faculty_ai_record_id
   WHERE v.assignment_id = pg_temp.id(p_assignment) $$;
SELECT is(pg_temp.bound('z1'), '1: none, 2: none', 'an assignment from before has no record, although one stands now');
SELECT pg_temp.add('z1');
SELECT is(pg_temp.bound('z1'), '1: none, 2: none, 3: none', 'a course without a faculty has none');
UPDATE institution.course SET unit_id = 'alfa-test' WHERE id = pg_temp.id('k1');
SELECT is(pg_temp.bound('z1'), '1: none, 2: none, 3: none', 'naming the faculty changes no published version');
SELECT pg_temp.add('z1');
SELECT is(pg_temp.put('iva', 'alfa-test', 2, pg_temp.says('A3')), '3', 'the third version of Alfa');
SELECT is(pg_temp.bound('z1'), '1: none, 2: none, 3: none, 4: alfa-test 2', 'a published version keeps the record it has');
SELECT pg_temp.add('z1', 'essay', (SELECT id FROM institution.faculty_ai_record WHERE unit_id = 'alfa-test' AND version_no = 1));
SELECT is(pg_temp.bound('z1'), '1: none, 2: none, 3: none, 4: alfa-test 2, 5: alfa-test 3',
  'the next one takes the current record, neither the earlier one nor what the caller sends');
SELECT is(pg_temp.look('iva', 'alfa-test', 3), 'true', 'the source is checked again');
SELECT pg_temp.add('z1', 'seminar_paper');
UPDATE institution.course SET unit_id = 'beta-test' WHERE id = pg_temp.id('k1');
SELECT pg_temp.add('z1');
SELECT is(pg_temp.bound('z1'), '1: none, 2: none, 3: none, 4: alfa-test 2, 5: alfa-test 3, 6: alfa-test 3, 7: beta-test 1',
  'a check and another type of work change nothing; after a change of the faculty the next version has the new one');
SELECT ok(v.faculty_rule_version IS NOT DISTINCT FROM e.faculty_rule_version AND v.ai_policy = e.ai_policy AND v.ai_purposes = e.ai_purposes,
          'the rule version and what the assignment allows are not touched')
  FROM institution.assignment_version v, institution.assignment_version e
 WHERE v.assignment_id = pg_temp.id('z1') AND v.version_no = 5 AND e.assignment_id = v.assignment_id AND e.version_no = 2;
UPDATE institution.course SET unit_id = 'delta-test' WHERE id = pg_temp.id('k3');
SELECT pg_temp.add('z3');
SELECT is(pg_temp.bound('z3'), '1: none, 2: none', 'a faculty without a record gives none, whatever others wrote');

-- 8. The role is asked again at the write (5.5).
SELECT lives_ok($$ SELECT institution.appoint_institution_admin(pg_temp.id('marko'), 'Zahtjev marko/2026') $$,
  'the operator appoints a second administrator');
SELECT is(pg_temp.put('marko', 'alfa-test', 2, pg_temp.says('A3')), 'ZD409: conflict', 'the same text from somebody else is no repeated request');
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.put('iva', 'alfa-test', 3, pg_temp.says('A4')), 'ZD403: forbidden', 'without the role no version');
SELECT is(pg_temp.look('iva', 'alfa-test', 3), 'ZD403: forbidden', 'and no check');
SELECT is(pg_temp.put('marko', 'alfa-test', 3, pg_temp.says('A4')), '4', 'the other administrator publishes');

SELECT * FROM finish();
ROLLBACK;
