-- IST-3 (Ustav C-23): what a team's shared document leaves in the data export of
-- each person: its holder (Ana), a member (Dora) and a member who left (Nina).
-- The shared text and the person's own contribution enter; of the others only
-- the hash of a segment, which the chain needs.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić'), ('boris', 'Boris', 'Anić'), ('nina', 'Nina', 'Kovač'))
       AS n (who, given, family);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(s.who), 'student'
  FROM (VALUES ('boris'), ('nina')) AS s (who)
 WHERE NOT EXISTS (SELECT 1 FROM institution.course_member m
                    WHERE m.course_id = pg_temp.id('k1') AND m.user_id = pg_temp.id(s.who));
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a')
  FROM (VALUES ('dora'), ('boris'), ('nina')) AS s (who)
 WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment a
                    WHERE a.assignment_id = pg_temp.id('z1') AND a.version_no = 2 AND a.student_id = pg_temp.id(s.who));
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day');
RESET ROLE;
INSERT INTO ref VALUES ('team-work', 'doc-a'), ('own-work', 'doc-own');

CREATE FUNCTION pg_temp.code(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.work(p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql) $$;
-- The declaration of the team's document at a revision, in the holder's name;
-- the next submission request of that revision pins it.
CREATE FUNCTION pg_temp.declare_revision(p_revision integer, p_version integer) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO declaration.statement (id, institution_id, assignment_id, assignment_version, project_id, principal_id,
                                     document_id, revision, version, form_text, payload_jcs, content_sha256)
  SELECT gen_random_uuid(), pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', pg_temp.id('ana'), 'doc-a',
         p_revision, p_version, 'Izmišljeni obrazac izjave.', j.payload, encode(sha256(convert_to(j.payload, 'UTF8')), 'hex')
    FROM (SELECT declaration.canonical_payload(jsonb_build_object(
            'declarationSchema', 'ductura-declaration-v1', 'principalId', pg_temp.id('ana')::text,
            'assignmentId', pg_temp.id('z1')::text, 'assignmentVersion', 2, 'documentId', 'doc-a',
            'revision', p_revision)) AS payload) j;
  RESET ROLE;
END
$$;
-- A member submits a revision; the submission's id is kept under p_name.
CREATE FUNCTION pg_temp.submit(p_actor text, p_revision integer, p_text text, p_name text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_request text := pg_temp.ask(p_actor, format('SELECT submission_request_id::text FROM app.request_submission(''doc-a'', %s)', p_revision));
  v_result text;
BEGIN
  v_result := pg_temp.ask(p_actor, format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', v_request, pg_temp.sha(p_text)));
  INSERT INTO ref SELECT p_name, s.id::text FROM evidence.submission s WHERE s.submission_request_id::text = v_request;
  PERFORM pg_temp.issue_code(p_name);
  RETURN v_result;
END
$$;
-- The confirmation code of a submission, by its place in this test.
CREATE FUNCTION pg_temp.issue_code(p_name text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO evidence.submission_confirmation_code (submission_id, institution_id, principal_id, code)
  SELECT s.id, s.institution_id, s.principal_id,
         '0000-0000-0000-' || lpad((SELECT count(*) FROM evidence.submission_confirmation_code)::text, 4, '0')
    FROM evidence.submission s WHERE s.id = pg_temp.id(p_name) ON CONFLICT DO NOTHING
$$;
CREATE FUNCTION pg_temp.sig() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
    'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 85) || 'A')
$$;
-- A membership change written as its owner (a team with a standing submission
-- is not changed by the calls).
CREATE FUNCTION pg_temp.membership(p_who text, p_action text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id(p_who), p_action, pg_temp.id(p_who), 'student')
$$;
-- A member writes the next revision and the server signs its receipt. The text
-- of revision n is 'inačica n', its segment hash the digit n repeated.
CREATE FUNCTION pg_temp.write(p_who text, p_n integer) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_text text := 'inačica ' || p_n;
  v_outcome text;
BEGIN
  v_outcome := pg_temp.ask(p_who, format(
    'SELECT outcome::text FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', 'tx-' || p_n, p_n - 1,
    CASE p_n WHEN 1 THEN pg_temp.sha(repeat('a', 64)) ELSE pg_temp.sha('inačica ' || (p_n - 1)) END, pg_temp.sha(v_text),
    pg_temp.descriptor('pkg-a', 'doc-a', 'seg-' || p_n, p_n, p_n, 1, repeat(p_n::text, 64),
                       CASE WHEN p_n > 1 THEN repeat((p_n - 1)::text, 64) END, 123, 'session-' || p_who)::text,
    repeat(p_n::text, 64), 'synthetic://pkg-a/tx-' || p_n, v_text));
  PERFORM pg_temp.ask(p_who, format('SELECT outcome FROM app.attach_receipt_signature(%L::uuid, %L, %L::jsonb)',
                                    r.id, pg_temp.sha(r.receipt_payload), pg_temp.sig()::text))
     FROM evidence.receipt r WHERE r.segment_id = 'seg-' || p_n;
  RETURN concat_ws(' ', v_outcome, (SELECT r.status FROM evidence.receipt r WHERE r.segment_id = 'seg-' || p_n));
END
$$;
-- What a worker's read returns for a person's package: 'clerk' (the registry
-- office asked, an administrator approved) or 'own' (they asked themselves). A
-- person has one open export at a time, so each read undoes its own.
CREATE FUNCTION pg_temp.read_package(p_who text, p_kind text, p_query text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_export uuid := gen_random_uuid();
  v_result text;
BEGIN
  IF p_kind = 'own' THEN
    PERFORM pg_temp.ask(p_who, $q$ SELECT app.request_own_student_data_export(sha256('izmišljeni-token'::bytea))::text $q$);
    SELECT id INTO STRICT v_export FROM app.student_data_export WHERE student_id = pg_temp.id(p_who) AND source = 'self';
  ELSE
    INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref,
                                         approved_by, approved_at, job_ref)
    VALUES (v_export, pg_temp.id('fak_a'), pg_temp.id(p_who), 'approved', pg_temp.id('vesna'),
            'osobna iskaznica · Provjera 1/2026', pg_temp.id('iva'), now(), 'Posao 1/2026');
  END IF;
  v_result := pg_temp.work(format(p_query, v_export));
  RAISE EXCEPTION USING ERRCODE = 'ZZ505', MESSAGE = v_result;
EXCEPTION WHEN SQLSTATE 'ZZ505' THEN
  RETURN SQLERRM;
END
$$;
-- The submissions in all four reads (they must agree), with their texts.
CREATE FUNCTION pg_temp.submissions(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN count(DISTINCT v.ids) = 1
              THEN replace(replace(min(v.ids), coalesce(pg_temp.id('first')::text, '?'), 'first'), coalesce(pg_temp.id('second')::text, '?'), 'second')
              ELSE 'different: ' || string_agg(f.kind || ' ' || f.fn || ' ' || v.ids, '; ') END
         || ' / ' || pg_temp.read_package(p_who, 'clerk',
              $q$ SELECT coalesce(string_agg(body, ',' ORDER BY revision), '-') FROM app.worker_student_data_export_submissions(%L) $q$)
    FROM (VALUES ('clerk', 'worker_student_data_export_submissions'),
                 ('clerk', 'worker_student_data_export_confirmation_codes'),
                 ('own', 'worker_student_data_export_submissions'),
                 ('own', 'worker_student_data_export_confirmation_codes'),
                 ('own', 'worker_own_student_data_export_submission_documents')) AS f (kind, fn)
   CROSS JOIN LATERAL (SELECT pg_temp.read_package(p_who, f.kind,
     format('SELECT coalesce(string_agg(submission_id::text, '','' ORDER BY submission_id IS NOT DISTINCT FROM %L::uuid), ''-'') FROM app.%I',
            pg_temp.id('second'), f.fn) || '(%L)')) AS v (ids)
$$;
-- The declarations of the own package, as revisions.
CREATE FUNCTION pg_temp.declarations(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.read_package(p_who, 'own', $q$ SELECT coalesce(string_agg(d.revision::text, ',' ORDER BY d.revision), '-')
    FROM app.worker_own_student_data_export_declarations(%L) d $q$)
$$;
-- The works of the own package with the latest version, then what it says of the
-- shared ones: holder, and a submission left out.
CREATE FUNCTION pg_temp.works(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.read_package(p_who, 'own', $q$ SELECT coalesce(string_agg(w.document_id || ':' || coalesce(w.latest_body, '-')
      || coalesce(' ' || t.holder || ' ' || t.submission_left_out, ''), ',' ORDER BY w.document_id), '-')
    FROM app.worker_own_student_data_export_works(%1$L) w
    LEFT JOIN app.worker_own_student_data_export_team_works(%1$L) t USING (document_id) $q$)
$$;
-- The evidence: each segment by the digit of its hash, '+' the person's own,
-- '!' with a receipt.
CREATE FUNCTION pg_temp.evidence(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.read_package(p_who, 'own', $q$ SELECT coalesce(string_agg(left(e.segment_hash, 1) || CASE WHEN e.own THEN '+' ELSE '' END
      || CASE WHEN e.receipt_payload IS NOT NULL OR e.signature IS NOT NULL THEN '!' ELSE '' END, ' ' ORDER BY e.n), '-')
    FROM app.worker_own_student_data_export_evidence(%L) WITH ORDINALITY AS e
      (document_id, evidence_package_id, evidence_domain_id, segment_hash, receipt_payload, signature, own, n) $q$)
$$;
-- What the packages of a person hold once a membership has ended another way,
-- undone after the read: a course member taken off the course, or teams turned off.
CREATE FUNCTION pg_temp.after_end(p_who text, p_how text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF p_how = 'removed' THEN
    UPDATE institution.course_member SET member_to = now()
     WHERE user_id = pg_temp.id(p_who) AND course_id = pg_temp.id('k1') AND member_to IS NULL;
    ASSERT FOUND, 'the person was on the course';
  ELSE
    SET LOCAL ROLE ductus_identity;
    INSERT INTO institution.assignment_team_setting
      (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
    VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), false, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
    RESET ROLE;
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ506',
    MESSAGE = pg_temp.submissions(p_who) || ' ' || pg_temp.works(p_who) || ' ' || pg_temp.evidence(p_who);
EXCEPTION WHEN SQLSTATE 'ZZ506' THEN
  RETURN SQLERRM;
END
$$;

-- The style and the print version of the work and of each submission (NOVO-7, 516-own-export-citation-styles.sql).
CREATE FUNCTION pg_temp.printed(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.read_package(p_who, 'own', format($q$ SELECT coalesce(string_agg(
        CASE WHEN s.submission_id IS NULL THEN 'work' WHEN s.submission_id = %L THEN 'first' ELSE 'second' END || ' ' || s.citation_style
        || ' ' || coalesce(s.print_version::text, 'now'), ', ' ORDER BY s.submission_id IS NOT NULL, s.submission_id IS DISTINCT FROM %1$L::uuid), '-')
      FROM app.worker_own_student_data_export_citation_styles(%%L) s $q$, pg_temp.id('first')))
$$;

-- 1. Three members write one document.
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_retention_rule(NULL, 'essay', 'years', 5, 'closed', 'Popis (test)', NULL)::text $$),
  '', 'essays are kept 5 years');
INSERT INTO ref SELECT 'team', pg_temp.ask('ana', $$ SELECT app.team_action({z1}, 'create', NULL)::text $$);
SELECT is(pg_temp.code(m, format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.id('team'))), 'ok', m || ' joins')
  FROM unnest(ARRAY['dora', 'nina']) AS m;
SELECT is(pg_temp.ask('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, true) $$),
  'opened doc-a', 'Ana''s work is the team''s document');
SELECT is(pg_temp.write('ana', 1), 'reserved signed', 'Ana writes revision 1');
SELECT is(pg_temp.write('dora', 2), 'reserved signed', 'Dora revision 2');
SELECT is(pg_temp.write('nina', 3), 'reserved signed', 'Nina revision 3');
SELECT is(pg_temp.works(m), 'doc-a:inačica 3 ' || (m = 'ana') || ' false', m || ' has the shared work before any submission')
  FROM unnest(ARRAY['ana', 'dora', 'nina']) AS m;
SELECT is(pg_temp.evidence(v.who), v.own, v.who || ' has receipts of their own segments only, the others as a hash')
  FROM (VALUES ('ana', '1+! 2 3'), ('dora', '1 2+! 3'), ('nina', '1 2 3+!')) AS v (who, own);
SELECT is(pg_temp.works('boris') || pg_temp.evidence('boris'), '--', 'a student outside the team has nothing of it');
-- D-344: a person keeps what they made as a member. Without a submission that is
-- their own segments alone: no text, and nothing after their last segment.
SELECT is(pg_temp.after_end(v.who, v.how), v.sees, v.who || ', ' || v.how || ', nothing submitted')
  FROM (VALUES ('dora', 'removed', '- / - doc-a:- false false 1 2+!'), ('ana', 'removed', '- / - doc-a:- true false 1+!'),
               ('ana', 'teams off', '- / - doc-a:- true false 1+!'), ('dora', 'teams off', '- / - doc-a:- false false 1 2+!'),
               ('nina', 'teams off', '- / - doc-a:- false false 1 2 3+!')) AS v (who, how, sees);

-- 2. The team submits: each member has the submission, the holder its declaration.
SELECT pg_temp.declare_revision(3, 1);
SELECT is(pg_temp.submit('ana', 3, 'inačica 3', 'first'), 'recorded', 'the team submits it');
SELECT is(pg_temp.submissions(m), 'first / inačica 3', m || ' has the submission in both packages, by one rule')
  FROM unnest(ARRAY['ana', 'dora', 'nina']) AS m;
SELECT isnt(pg_temp.ask('iva', $$ SELECT settings.set_value('institution', NULL, 'citation.style', '"ieee"')::text $$), NULL, 'the style changes after it');
SELECT is(pg_temp.printed(m), CASE m WHEN 'boris' THEN '-' ELSE 'work fpzg 1, first fpzg 1' END, m || ': the shared submission in the style of its moment')
  FROM unnest(ARRAY['ana', 'dora', 'nina', 'boris']) AS m;
SELECT is(pg_temp.submissions('boris'), '- / -', 'a student outside the team does not');
SELECT is(pg_temp.declarations(v.who), v.revisions, v.who || ': declarations ' || v.revisions)
  FROM (VALUES ('ana', '3'), ('dora', '-'), ('nina', '-')) AS v (who, revisions);
SELECT is(pg_temp.evidence('dora'), '1 2+! 3', 'the evidence of a shared work stays beside its submission');
SELECT is(pg_temp.after_end(v.who, v.how), 'first / inačica 3 ' || v.sees, v.who || ', ' || v.how || ', submitted')
  FROM (VALUES ('dora', 'removed', 'doc-a:- false false 1 2+! 3'), ('ana', 'removed', 'doc-a:- true false 1+! 2 3'),
               ('ana', 'teams off', 'doc-a:- true false 1+! 2 3'), ('dora', 'teams off', 'doc-a:- false false 1 2+! 3'),
               ('nina', 'teams off', 'doc-a:- false false 1 2 3+!')) AS v (who, how, sees);

-- 3. Nina leaves and the others go on.
SELECT pg_temp.membership('nina', 'leave');
SELECT is(pg_temp.submissions('nina'), 'first / inačica 3', 'the submission made with Nina stays Nina''s');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradite uvod.', NULL) $$),
  'returned', 'the teacher returns the work for revision');
SELECT is(pg_temp.write('dora', 4), 'reserved signed', 'Dora writes revision 4');
SELECT is(pg_temp.submissions('nina') || ' ' || pg_temp.works('nina') || ' ' || pg_temp.evidence('nina'), '- / - doc-a:- false false 1 2 3+!',
  'a returned submission does not stand, so Nina keeps their own segments, without the text and without anything later');
SELECT is(pg_temp.evidence(v.who), v.own, v.who || ' after Nina left')
  FROM (VALUES ('ana', '1+! 2 3 4'), ('dora', '1 2+! 3 4+!')) AS v (who, own);

-- 4. The others submit again, without Nina.
SELECT pg_temp.declare_revision(4, 2);
SELECT is(pg_temp.submit('dora', 4, 'inačica 4', 'second'), 'recorded', 'the team submits again');
SELECT is(pg_temp.submissions(v.who) || ' ' || pg_temp.works(v.who), v.sees, v.who || ' after the second submission')
  FROM (VALUES ('ana', 'second / inačica 4 doc-a:inačica 4 true false'), ('dora', 'second / inačica 4 doc-a:inačica 4 false false'),
               ('nina', '- / - doc-a:- false false')) AS v (who, sees);
SELECT pg_temp.membership('nina', 'join');
SELECT is(pg_temp.submissions('nina') || ' ' || pg_temp.works('nina') || ' ' || pg_temp.evidence('nina'),
  '- / - doc-a:inačica 4 false true 1 2 3+! 4',
  'a member again: the submission made without them stays out, and the package says so');
SELECT pg_temp.membership('nina', 'leave');

-- Both submissions standing at once is a state the calls do not reach; the
-- reads still end a former member's chain and text at the kept one.
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.submission_return WHERE submission_id = pg_temp.id('first');
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.submissions(v.who), v.sees, v.who || ' with both submissions standing')
  FROM (VALUES ('ana', 'first,second / inačica 3,inačica 4'), ('dora', 'first,second / inačica 3,inačica 4'),
               ('nina', 'first / inačica 3')) AS v (who, sees);
SELECT is(pg_temp.works('nina') || ' ' || pg_temp.evidence('nina'), 'doc-a:- false false 1 2 3+!',
  'Nina has the work for that submission, without a later version or a later segment');

-- 5. Reads through evidence carry no trace of when the others wrote.
SELECT is(pg_temp.read_package('nina', 'own', $q$ SELECT count(*)::text FROM app.worker_own_student_data_export_evidence(%L) e
    WHERE NOT e.own AND (e.receipt_payload IS NOT NULL OR e.signature IS NOT NULL) $q$), '0', 'no receipt of another member');
SELECT is(pg_temp.read_package('nina', 'own', $q$ SELECT coalesce(string_agg(DISTINCT e.receipt_payload::jsonb ->> 'sessionId', ','), '-')
    FROM app.worker_own_student_data_export_evidence(%L) e WHERE e.receipt_payload IS NOT NULL $q$), 'session-nina', 'only Nina''s own session');

SELECT * FROM finish();
ROLLBACK;
