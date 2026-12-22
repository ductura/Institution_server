-- ARH-E5, step 1a (20261227380600): one place says which citation style holds.
-- The student of an assignment and the teacher of a work get the same answer,
-- the current setting of the institution; submitting changes nothing in it.
-- Without a setting it is 'fpzg'. K1/Z1 (fak-a) and K3/Z3 (fak-b) of institution.inc. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
SELECT no_plan();

INSERT INTO ref VALUES ('doc_ana', '00000000-0000-4000-8000-0000000d0e01'), ('doc_dora', '00000000-0000-4000-8000-0000000d0e02'),
                       ('doc_tomo', '00000000-0000-4000-8000-0000000d0e03');
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text LANGUAGE sql AS $$ SELECT val FROM ref WHERE name = p_name $$;

INSERT INTO evidence.domain (id, institution_id, region)
VALUES ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1');
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day');

-- A work with revision 1, ready to be submitted.
CREATE FUNCTION pg_temp.add_work(p_owner text, p_faculty text, p_assignment text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v_id text := pg_temp.val('doc_' || p_owner);
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-' || v_id, pg_temp.id(p_faculty), pg_temp.id(p_assignment), pg_temp.id(p_owner));
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES (v_id, pg_temp.id(p_faculty), 'project-' || v_id, pg_temp.id(p_owner), pg_temp.text_hash());
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
  VALUES (v_id, pg_temp.id(p_faculty), 0, NULL, pg_temp.id(p_owner), pg_temp.text_hash()),
         (v_id, pg_temp.id(p_faculty), 1, 0, pg_temp.id(p_owner), pg_temp.text_hash());
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
END $$;

-- A recorded submission, requested p_ago before now.
CREATE FUNCTION pg_temp.submit(p_owner text, p_attempt integer, p_ago interval) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_doc text := pg_temp.val('doc_' || p_owner);
  v_z record;
  v_request uuid := gen_random_uuid();
  v_submission uuid := gen_random_uuid();
BEGIN
  SELECT p.institution_id, p.assignment_id, a.current_version, v.due_at INTO v_z
    FROM evidence.project p JOIN institution.assignment a ON a.id = p.assignment_id
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
   WHERE p.id = 'project-' || v_doc;
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
                                           principal_id, revision, content_hash, requested_at, attempt)
  VALUES (v_request, v_z.institution_id, v_z.assignment_id, v_z.current_version, 'project-' || v_doc, v_doc,
          pg_temp.id(p_owner), 1, pg_temp.text_hash(), now() - p_ago, p_attempt);
  INSERT INTO evidence.submission (id, submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                   revision, artifact_hash, requested_at, due_at, recorded_at)
  VALUES (v_submission, v_request, v_z.institution_id, pg_temp.id(p_owner), v_z.assignment_id, v_z.current_version,
          1, pg_temp.text_hash(), now() - p_ago, v_z.due_at, now());
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
  DELETE FROM ref WHERE name = 'live_' || p_owner;
  INSERT INTO ref VALUES ('live_' || p_owner, v_submission::text);
END $$;

CREATE FUNCTION pg_temp.withdraw(p_owner text) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id, withdrawn_at,
                                              due_at, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
  SELECT gen_random_uuid(), s.id, s.institution_id, s.principal_id, s.assignment_id, now(), s.due_at, 'key-a', '1', now(),
         '{}', encode(sha256(convert_to('{}', 'UTF8')), 'hex')
    FROM evidence.submission s WHERE s.id = pg_temp.id('live_' || p_owner)
$$;

-- One change of the institution's style, p_ago before now, with its history.
CREATE FUNCTION pg_temp.style(p_faculty text, p_by text, p_old jsonb, p_new jsonb, p_ago interval) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM settings.value WHERE level = 'institution' AND institution_id = pg_temp.id(p_faculty) AND key = 'citation.style';
  IF p_new IS NOT NULL THEN
    INSERT INTO settings.value (level, institution_id, key, value, updated_at)
    VALUES ('institution', pg_temp.id(p_faculty), 'citation.style', p_new, now() - p_ago);
  END IF;
  INSERT INTO settings.change (level, institution_id, key, old_value, new_value, cause, changed_by, changed_by_institution, changed_at)
  VALUES ('institution', pg_temp.id(p_faculty), 'citation.style', p_old, p_new, 'set', pg_temp.id(p_by), pg_temp.id(p_faculty), now() - p_ago);
END $$;

-- What the student of the assignment gets, and the teacher of the work.
CREATE FUNCTION pg_temp.mine(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.my_citation_style(%L::uuid)', pg_temp.id(p_assignment)))
$$;
CREATE FUNCTION pg_temp.theirs(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format('SELECT app.work_citation_style(%L)', p_doc)), '-')
$$;
CREATE FUNCTION pg_temp.both(p_owner text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE p_owner WHEN 'tomo' THEN pg_temp.mine('tomo', 'z3') || ' | ' || pg_temp.theirs('petra', pg_temp.val('doc_tomo'))
              ELSE pg_temp.mine(p_owner, 'z1') || ' | ' || pg_temp.theirs('vesna', pg_temp.val('doc_' || p_owner)) END
$$;

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

-- 1. Nothing is set: 'fpzg', the default of the catalogue.
SELECT is(pg_temp.both('ana'), 'fpzg | fpzg', 'without a setting both read fpzg');

-- 2. The institution changes the style twice; Ana submitted in between.
SELECT pg_temp.style('fak_a', 'iva', NULL, '"apa"', '3 hours');
SELECT pg_temp.submit('ana', 1, '2 hours');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'apa | apa / apa | apa', 'one change: everybody reads it');
SELECT pg_temp.style('fak_a', 'iva', '"apa"', '"chicago"', '1 hour');
SELECT is(pg_temp.both('ana'), 'chicago | chicago', 'a submitted work reads the current setting too');
SELECT is(pg_temp.both('dora'), 'chicago | chicago', 'a work in progress follows the change at once');
-- The same through the real writer.
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', '"ieee"')::text $$), NULL, 'the administrator sets ieee');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'ieee | ieee / ieee | ieee', 'the real writer changes it for both works');
-- Removed: the default again.
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', NULL)::text $$), NULL, 'the administrator removes the setting');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'fpzg | fpzg / fpzg | fpzg', 'a removed setting is the default, for a submitted work too');
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', '"vancouver"')::text $$), NULL, 'the administrator sets vancouver');

-- 3. Neither withdrawing nor submitting again changes the answer.
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.both('ana'), 'vancouver | vancouver', 'a withdrawn work reads the setting');
SELECT pg_temp.submit('ana', 2, '30 minutes');
SELECT is(pg_temp.both('ana'), 'vancouver | vancouver', 'and so does one submitted again');

-- 4. Two students, two institutions: no setting crosses over.
SELECT is(pg_temp.both('tomo'), 'fpzg | fpzg', 'the other institution has no setting');
SELECT pg_temp.style('fak_b', 'lea', NULL, '"fusnote"', '3 hours');
SELECT pg_temp.submit('tomo', 1, '2 hours');
SELECT pg_temp.style('fak_b', 'lea', '"fusnote"', '"apa"', '1 hour');
SELECT is(pg_temp.both('tomo') || ' / ' || pg_temp.both('ana') || ' / ' || pg_temp.both('dora'),
          'apa | apa / vancouver | vancouver / vancouver | vancouver', 'each work follows its own institution');

-- 5. A team shares one work: the holder, a member who does not hold it and the
-- teacher read the same style.
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode) VALUES
  (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
INSERT INTO ref VALUES ('team', '00000000-0000-4000-8000-0000000d0f01');
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES (pg_temp.id('team'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id(m.who), 'join', pg_temp.id('vesna'), 'teacher'
  FROM (VALUES ('ana'), ('dora')) AS m (who);
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES (pg_temp.val('doc_ana'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id('ana'));
SELECT is(app.team_submission_principal(pg_temp.id('z1'), pg_temp.id('dora')), pg_temp.id('ana'), 'dora is on the team whose work ana holds');
SELECT is(concat_ws(' ', pg_temp.mine('ana', 'z1'), pg_temp.mine('dora', 'z1'), pg_temp.theirs('vesna', pg_temp.val('doc_ana'))),
          'vancouver vancouver vancouver', 'the holder, the other member and the teacher read one style');

-- 6. Only the stored value counts, not its history. The resolver itself.
DELETE FROM settings.value WHERE institution_id = pg_temp.id('fak_b') AND key = 'citation.style';
SELECT is(pg_temp.both('tomo'), 'fpzg | fpzg', 'without a stored value the history alone gives fpzg');
SELECT is(settings.institution_citation_style(gen_random_uuid()), 'fpzg', 'an unknown institution is fpzg');
SELECT pg_temp.style('fak_b', 'lea', NULL, '"apa"', '0');

-- 7. The six styles pass as stored; anything else is the default.
CREATE FUNCTION pg_temp.stored(p_value jsonb) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  UPDATE settings.value SET value = p_value WHERE institution_id = pg_temp.id('fak_b') AND key = 'citation.style';
  RETURN settings.institution_citation_style(pg_temp.id('fak_b'));
END $$;
SELECT is(pg_temp.stored(v.value::jsonb), v.said, 'stored ' || v.value || ' is ' || v.said)
  FROM (VALUES ('"fpzg"', 'fpzg'), ('"apa"', 'apa'), ('"chicago"', 'chicago'), ('"ieee"', 'ieee'), ('"vancouver"', 'vancouver'),
               ('"fusnote"', 'fusnote'), ('"mla"', 'fpzg'), ('"APA"', 'fpzg'), ('7', 'fpzg'), ('["apa"]', 'fpzg'), ('{"a":"apa"}', 'fpzg'),
               ('null', 'fpzg')) AS v (value, said);

-- 8. Who reads. The student through the assignment, never through a role.
SELECT is(left(pg_temp.mine(a.who, a.z), 5), a.said, a.who || ' on ' || a.z || ': ' || a.said)
  FROM (VALUES ('dora', 'z1', 'vanco'), ('ana', 'zm1', 'vanco'), ('dora', 'zm2', 'ZD403'), ('dora', 'z2', 'ZD403'), ('boris', 'z1', 'ZD403'),
               ('tomo', 'z1', 'ZD403'), ('vesna', 'z1', 'ZD403'), ('iva', 'z1', 'ZD403'), ('anon', 'z1', 'ZD401'),
               ('expired', 'z1', 'ZD401'), ('dora', 'nobody', 'ZD403')) AS a (who, z, said);
-- text-check-config asks after the workspace has shown the assignment: whatever
-- either workspace lists must have an answer, or that route would start failing.
SELECT is(pg_temp.ask(w.who, $$
    SELECT concat_ws(' ', count(*), count(app.my_citation_style(a.assignment_id)))
      FROM (SELECT assignment_id FROM app.student_workspace()
            UNION ALL SELECT assignment_id FROM app.student_mentored_workspace()) AS a $$), w.said,
    w.who || ': every assignment of the workspace has a style')
  FROM (VALUES ('ana', '2 2'), ('dora', '1 1'), ('tomo', '1 1')) AS w (who, said);
-- The teacher through the work; a foreign work looks like a missing one.
SELECT is(left(pg_temp.theirs(a.who, pg_temp.val('doc_ana')), 7), a.said, a.who || ' on the work of ana: ' || a.said)
  FROM (VALUES ('vesna', 'vancouv'), ('marko', '-'), ('nina', '-'), ('iva', '-'), ('dora', '-'), ('ana', '-'), ('petra', '-'),
               ('lea', '-'), ('anon', 'ZD401: '), ('expired', 'ZD401: ')) AS a (who, said);
SELECT is(pg_temp.theirs('vesna', d.doc), '-', 'no such work: ' || d.doc)
  FROM (VALUES ('00000000-0000-4000-8000-0000000d0eff'), (''), ('not-a-document')) AS d (doc);

-- 9. Graded anonymously: the same one name, nothing else.
INSERT INTO ref VALUES ('open', pg_temp.theirs('vesna', pg_temp.val('doc_ana')));
INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 'enabled', pg_temp.id('vesna'));
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.anonymous_grading_hides({z1}::uuid)::text $$), 'true', 'the names on z1 are hidden');
SELECT is(pg_temp.theirs('vesna', pg_temp.val('doc_ana')), pg_temp.val('open'), 'anonymous grading changes nothing in the answer');
SELECT is(pg_get_function_result('app.work_citation_style(text)'::regprocedure), 'text', 'the answer is one text, the name of the style');

-- 10. The functions: definer, fixed search_path, no grant beyond the callers.
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_evidence', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.my_citation_style(uuid)', 't t ductus_identity t t f'),
               ('app.work_citation_style(text)', 't t ductus_identity t t f'),
               ('app.citation_style_of(uuid,uuid)', 't t ductus_identity f t f'),
               ('settings.institution_citation_style(uuid)', 't t ductus_identity f t f')) AS f (name, said);

SELECT * FROM finish();
ROLLBACK;
