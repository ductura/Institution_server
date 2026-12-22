-- ARH-E5 (20261227380600, 20261227380700): one place says which citation style
-- holds. The student of an assignment and the teacher of a work get the same
-- answer; a submitted work keeps the style that held when it was submitted, a
-- withdrawn or returned one follows the setting until it is submitted again.
-- The two older functions keep naming the current setting, submitted or not.
-- What the history cannot tell is 'fpzg'. K1/Z1 (fak-a) and K3/Z3 (fak-b) of
-- institution.inc. Names are invented.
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

CREATE FUNCTION pg_temp.return_work(p_owner text, p_by text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission_return (submission_id, institution_id, principal_id, assignment_id, document_id, returned_by, comment)
  SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, pg_temp.val('doc_' || p_owner), pg_temp.id(p_by), 'Dopuni treći odlomak.'
    FROM evidence.submission s WHERE s.id = pg_temp.id('live_' || p_owner);
  RESET ROLE;
END $$;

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

-- What the student of the assignment gets, and the teacher of the work; p_kind
-- '' asks the older functions for the current setting.
CREATE FUNCTION pg_temp.mine(p_actor text, p_assignment text, p_kind text DEFAULT 'submitted_') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.my_%scitation_style(%L::uuid)', p_kind, pg_temp.id(p_assignment)))
$$;
CREATE FUNCTION pg_temp.theirs(p_actor text, p_doc text, p_kind text DEFAULT 'submitted_') RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format('SELECT app.work_%scitation_style(%L)', p_kind, p_doc)), '-')
$$;
CREATE FUNCTION pg_temp.both(p_owner text, p_kind text DEFAULT 'submitted_') RETURNS text LANGUAGE sql AS $$
  SELECT CASE p_owner WHEN 'tomo' THEN pg_temp.mine('tomo', 'z3', p_kind) || ' | ' || pg_temp.theirs('petra', pg_temp.val('doc_tomo'), p_kind)
              ELSE pg_temp.mine(p_owner, 'z1', p_kind) || ' | ' || pg_temp.theirs('vesna', pg_temp.val('doc_' || p_owner), p_kind) END
$$;

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

-- 1. Nothing is set: 'fpzg', the default of the catalogue.
SELECT is(pg_temp.both('ana'), 'fpzg | fpzg', 'without a setting both read fpzg');
SELECT is(pg_temp.both('ana', ''), 'fpzg | fpzg', 'and so do the older functions');

-- 2. The institution changes the style twice; Ana submitted in between.
SELECT pg_temp.style('fak_a', 'iva', NULL, '"apa"', '3 hours');
SELECT pg_temp.submit('ana', 1, '2 hours');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'apa | apa / apa | apa', 'one change: everybody reads it');
SELECT pg_temp.style('fak_a', 'iva', '"apa"', '"chicago"', '1 hour');
SELECT is(pg_temp.both('ana'), 'apa | apa', 'a submitted work keeps the style of the moment it was submitted');
SELECT is(pg_temp.both('ana', ''), 'chicago | chicago', 'the older functions name the current setting for the submitted work');
SELECT is(pg_temp.both('dora'), 'chicago | chicago', 'a work in progress follows the change at once');
-- The same through the real writer, whose history row the freeze reads.
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', '"ieee"')::text $$), NULL, 'the administrator sets ieee');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'apa | apa / ieee | ieee', 'the real writer changes only the work in progress');
SELECT is(pg_temp.both('ana', '') || ' / ' || pg_temp.both('dora', ''), 'ieee | ieee / ieee | ieee', 'the older functions follow the real writer for both works');
-- Removed: the default again, for the work in progress only.
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', NULL)::text $$), NULL, 'the administrator removes the setting');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('dora'), 'apa | apa / fpzg | fpzg', 'a removed setting is the default, not for a submitted work');
SELECT is(pg_temp.both('ana', ''), 'fpzg | fpzg', 'the older functions name the default at once');
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', '"vancouver"')::text $$), NULL, 'the administrator sets vancouver');

-- 3. Withdrawn, the work follows the setting; submitted again, it keeps the
-- style of the new submission, not of the first one.
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.both('ana'), 'vancouver | vancouver', 'a withdrawn work follows the setting again');
SELECT is(pg_temp.both('ana', ''), 'vancouver | vancouver', 'withdrawn, old and new agree');
SELECT pg_temp.submit('ana', 2, '30 minutes');
SELECT is(pg_temp.both('ana'), 'chicago | chicago', 'submitted again, it keeps the style of the second submission');
SELECT is(pg_temp.both('ana', ''), 'vancouver | vancouver', 'submitted again, the older functions still name the setting');

-- 4. Two students, two institutions: neither setting nor history crosses over.
SELECT is(pg_temp.both('tomo'), 'fpzg | fpzg', 'the other institution has no setting');
SELECT pg_temp.submit('tomo', 1, '5 hours');
SELECT pg_temp.style('fak_b', 'lea', NULL, '"fusnote"', '3 hours');
SELECT pg_temp.style('fak_b', 'lea', '"fusnote"', '"apa"', '1 hour');

-- 5. Submitted before the institution first chose: 'fpzg' stays. Returned for
-- revision, the work follows the setting; the next submission keeps its own.
SELECT is(pg_temp.both('tomo'), 'fpzg | fpzg', 'submitted before the first choice, both read fpzg');
SELECT is(pg_temp.both('tomo', ''), 'apa | apa', 'the older functions name the later choice');
SELECT pg_temp.return_work('tomo', 'petra');
SELECT is(pg_temp.both('tomo'), 'apa | apa', 'returned for revision, the work follows the setting');
SELECT is(pg_temp.both('tomo', ''), 'apa | apa', 'returned, old and new agree');
SELECT pg_temp.submit('tomo', 2, '2 hours');
SELECT is(pg_temp.both('tomo') || ' / ' || pg_temp.both('ana') || ' / ' || pg_temp.both('dora'),
          'fusnote | fusnote / chicago | chicago / vancouver | vancouver',
          'the revised work keeps the style of its own submission, each work that of its own institution');
SELECT is(pg_temp.both('tomo', ''), 'apa | apa', 'revised and submitted, the older functions still name the setting');

-- 6. Moments the history covers, and those it does not. The resolver itself.
CREATE FUNCTION pg_temp.at(p_ago interval) RETURNS text LANGUAGE sql AS $$
  SELECT settings.institution_citation_style(pg_temp.id('fak_b'), now() - p_ago)
$$;
SELECT is(pg_temp.at('4 hours'), 'fpzg', 'before the first change its old value, here none, is fpzg');
SELECT is(pg_temp.at('3 hours'), 'fusnote', 'a change holds from its own moment');
SELECT is(pg_temp.at('0'), 'apa', 'the last change holds now');
SELECT is(settings.institution_citation_style(pg_temp.id('fak_b'), NULL), 'apa', 'without a moment the stored value');
SELECT is(settings.institution_citation_style(gen_random_uuid(), NULL), 'fpzg', 'an unknown institution is fpzg');

ALTER TABLE settings.change DISABLE TRIGGER change_refuse_row_rewrite;
UPDATE settings.change SET old_value = '"ieee"' WHERE institution_id = pg_temp.id('fak_b') AND new_value = '"fusnote"';
SELECT is(pg_temp.at('4 hours'), 'ieee', 'before the first change the old value it names');
DELETE FROM settings.change WHERE institution_id = pg_temp.id('fak_b');
ALTER TABLE settings.change ENABLE TRIGGER change_refuse_row_rewrite;
SELECT is(pg_temp.at('30 minutes'), 'apa', 'a value without a history holds from its last write');
SELECT is(pg_temp.at('2 hours'), 'fpzg', 'before that write nothing is known, so fpzg and no guess');
SELECT is(pg_temp.both('tomo'), 'fpzg | fpzg', 'and an old submitted work reads fpzg');
-- Two changes at almost the same time: the one that started first waited for
-- the lock and was written second, so its changed_at is the earlier one.
SAVEPOINT reversed;
SELECT pg_temp.style('fak_b', 'lea', '"ieee"', '"apa"', '40 minutes');
SELECT pg_temp.style('fak_b', 'lea', '"apa"', '"vancouver"', '50 minutes');
SELECT is(pg_temp.at('0'), settings.institution_citation_style(pg_temp.id('fak_b'), NULL), 'the change written last holds, as the stored value');
SELECT is(pg_temp.at('0'), 'vancouver', 'the change written last holds, not the one that started last');
SELECT is(pg_temp.at('2 hours'), 'ieee', 'before both, the old value of the one written first');
ROLLBACK TO SAVEPOINT reversed;

-- 7. A team shares one submitted work: the holder, a member who does not hold it
-- and the teacher read the style it was submitted with, whatever is set later.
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
CREATE FUNCTION pg_temp.team(p_kind text DEFAULT 'submitted_') RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', pg_temp.mine('ana', 'z1', p_kind), pg_temp.mine('dora', 'z1', p_kind),
                   pg_temp.theirs('vesna', pg_temp.val('doc_ana'), p_kind))
$$;
SELECT is(pg_temp.team(), 'chicago chicago chicago', 'the holder, the other member and the teacher read one style');
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', '"ieee"')::text $$), NULL, 'the administrator sets ieee');
SELECT is(pg_temp.team(), 'chicago chicago chicago', 'a later change reaches none of the three');
SELECT is(pg_temp.team(''), 'ieee ieee ieee', 'the older functions show the later change to all three');
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.team(), 'ieee ieee ieee', 'withdrawn, all three follow the setting');
SELECT pg_temp.submit('ana', 3, '30 minutes');
SELECT is(pg_temp.team(), 'chicago chicago chicago', 'submitted again, all three read the style of that submission');
-- Teams switched off after the submission: the holder keeps the submitted work
-- and its style; a member without a document of her own reads the setting.
SAVEPOINT teams_off;
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), false, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
SELECT is(pg_temp.team(), 'chicago ieee chicago', 'teams off, the holder still reads the style of the submission');
ROLLBACK TO SAVEPOINT teams_off;
-- The holder left the team: the work stays with the team, she reads the setting.
SAVEPOINT holder_left;
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id('ana'), 'leave', pg_temp.id('vesna'), 'teacher');
SELECT is(pg_temp.team(), 'ieee chicago chicago', 'the former holder follows the setting, the team and the teacher the submission');
ROLLBACK TO SAVEPOINT holder_left;

-- 8. The six styles pass as stored; anything else is the default.
CREATE FUNCTION pg_temp.stored(p_value jsonb) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  UPDATE settings.value SET value = p_value WHERE institution_id = pg_temp.id('fak_b') AND key = 'citation.style';
  RETURN settings.institution_citation_style(pg_temp.id('fak_b'), NULL);
END $$;
SELECT is(pg_temp.stored(v.value::jsonb), v.said, 'stored ' || v.value || ' is ' || v.said)
  FROM (VALUES ('"fpzg"', 'fpzg'), ('"apa"', 'apa'), ('"chicago"', 'chicago'), ('"ieee"', 'ieee'), ('"vancouver"', 'vancouver'),
               ('"fusnote"', 'fusnote'), ('"mla"', 'fpzg'), ('"APA"', 'fpzg'), ('7', 'fpzg'), ('["apa"]', 'fpzg'), ('{"a":"apa"}', 'fpzg'),
               ('null', 'fpzg')) AS v (value, said);

-- 9. Who reads. The student through the assignment, never through a role. The
-- older functions let in and refuse the same people.
SELECT is(left(pg_temp.mine(a.who, a.z), 5), a.said, a.who || ' on ' || a.z || ': ' || a.said)
  FROM (VALUES ('dora', 'z1', 'chica'), ('ana', 'zm1', 'ieee'), ('dora', 'zm2', 'ZD403'), ('dora', 'z2', 'ZD403'), ('boris', 'z1', 'ZD403'),
               ('tomo', 'z1', 'ZD403'), ('vesna', 'z1', 'ZD403'), ('iva', 'z1', 'ZD403'), ('anon', 'z1', 'ZD401'),
               ('expired', 'z1', 'ZD401'), ('dora', 'nobody', 'ZD403')) AS a (who, z, said);
SELECT is(left(pg_temp.mine(a.who, a.z, ''), 5), a.said, a.who || ' on ' || a.z || ', current setting: ' || a.said)
  FROM (VALUES ('dora', 'z1', 'ieee'), ('ana', 'zm1', 'ieee'), ('dora', 'zm2', 'ZD403'), ('dora', 'z2', 'ZD403'), ('boris', 'z1', 'ZD403'),
               ('tomo', 'z1', 'ZD403'), ('vesna', 'z1', 'ZD403'), ('iva', 'z1', 'ZD403'), ('anon', 'z1', 'ZD401'),
               ('expired', 'z1', 'ZD401'), ('dora', 'nobody', 'ZD403')) AS a (who, z, said);
-- text-check-config asks after the workspace has shown the assignment: whatever
-- either workspace lists must have an answer, or that route would start failing.
SELECT is(pg_temp.ask(w.who, $$
    SELECT concat_ws(' ', count(*), count(app.my_submitted_citation_style(a.assignment_id)))
      FROM (SELECT assignment_id FROM app.student_workspace()
            UNION ALL SELECT assignment_id FROM app.student_mentored_workspace()) AS a $$), w.said,
    w.who || ': every assignment of the workspace has a style')
  FROM (VALUES ('ana', '2 2'), ('dora', '1 1'), ('tomo', '1 1')) AS w (who, said);
-- The teacher through the work; a foreign work looks like a missing one.
SELECT is(left(pg_temp.theirs(a.who, pg_temp.val('doc_ana')), 7), a.said, a.who || ' on the work of ana: ' || a.said)
  FROM (VALUES ('vesna', 'chicago'), ('marko', '-'), ('nina', '-'), ('iva', '-'), ('dora', '-'), ('ana', '-'), ('petra', '-'),
               ('lea', '-'), ('anon', 'ZD401: '), ('expired', 'ZD401: ')) AS a (who, said);
SELECT is(left(pg_temp.theirs(a.who, pg_temp.val('doc_ana'), ''), 7), a.said, a.who || ' on the work of ana, current setting: ' || a.said)
  FROM (VALUES ('vesna', 'ieee'), ('marko', '-'), ('nina', '-'), ('iva', '-'), ('dora', '-'), ('ana', '-'), ('petra', '-'),
               ('lea', '-'), ('anon', 'ZD401: '), ('expired', 'ZD401: ')) AS a (who, said);
SELECT is(pg_temp.theirs('vesna', d.doc) || pg_temp.theirs('vesna', d.doc, ''), '--', 'no such work: ' || d.doc)
  FROM (VALUES ('00000000-0000-4000-8000-0000000d0eff'), (''), ('not-a-document')) AS d (doc);

-- 10. Graded anonymously: the same one name, nothing else.
INSERT INTO ref VALUES ('open', pg_temp.theirs('vesna', pg_temp.val('doc_ana')));
INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 'enabled', pg_temp.id('vesna'));
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.anonymous_grading_hides({z1}::uuid)::text $$), 'true', 'the names on z1 are hidden');
SELECT is(pg_temp.theirs('vesna', pg_temp.val('doc_ana')), pg_temp.val('open'), 'anonymous grading changes nothing in the answer');
SELECT is(pg_get_function_result('app.work_submitted_citation_style(text)'::regprocedure), 'text', 'the answer is one text, the name of the style');

-- 11. The functions: definer, fixed search_path, no grant beyond the callers.
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_evidence', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.my_citation_style(uuid)', 't t ductus_identity t t f'),
               ('app.work_citation_style(text)', 't t ductus_identity t t f'),
               ('app.my_submitted_citation_style(uuid)', 't t ductus_identity t t f'),
               ('app.work_submitted_citation_style(text)', 't t ductus_identity t t f'),
               ('app.citation_style_of(uuid,uuid)', 't t ductus_identity f t f'),
               ('settings.institution_citation_style(uuid)', 't t ductus_identity f t f'),
               ('app.citation_style_of(uuid,uuid,uuid)', 't t ductus_identity f t f'),
               ('settings.institution_citation_style(uuid,timestamptz)', 't t ductus_identity f t f'),
               ('app.live_submission_requested_at(uuid,uuid,uuid)', 't t ductus_evidence f t t')) AS f (name, said);

SELECT * FROM finish();
ROLLBACK;
