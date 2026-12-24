-- Works, submissions and styles for the tests of the citation style (448, 453).
-- After institution.inc, mentorship.inc and work-reach.inc. Names are invented.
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
CREATE FUNCTION pg_temp.submit(p_owner text, p_attempt integer, p_ago interval, p_revision bigint DEFAULT 1) RETURNS void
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
          pg_temp.id(p_owner), p_revision, pg_temp.text_hash(), now() - p_ago, p_attempt);
  INSERT INTO evidence.submission (id, submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                   revision, artifact_hash, requested_at, due_at, recorded_at)
  VALUES (v_submission, v_request, v_z.institution_id, pg_temp.id(p_owner), v_z.assignment_id, v_z.current_version,
          p_revision, pg_temp.text_hash(), now() - p_ago, v_z.due_at, now());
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

-- Every submission with its style, in the order the reader gives them: what the
-- student gets, and the teacher ('-' without a row, 'none' without a submission).
CREATE FUNCTION pg_temp.all_mine(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    'SELECT string_agg(submission_id || '':'' || citation_style, '' '') FROM app.my_submission_citation_styles(%L::uuid)', pg_temp.id(p_assignment))), '-')
$$;
CREATE FUNCTION pg_temp.all_theirs(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    'SELECT string_agg(coalesce(submission_id || '':'' || citation_style, ''none''), '' '') FROM app.work_submission_citation_styles(%L)', p_doc)), '-')
$$;
