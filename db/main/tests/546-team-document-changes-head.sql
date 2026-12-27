-- IP-6 (docs/contracts/work-team-v1.md, "Dohvat promjena"): every page of the changes of a team's
-- shared document stands on the head it names (20261229230000). The change of the head's revision has the
-- head's hash, or no page is answered: not one that ends before the head, not one asked from the head.
-- Personas of 506: Ana holds doc-a and wrote revisions 1 and 2 alone, Dora joins her team. Names and
-- texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a') FROM (VALUES ('dora'), ('boris')) AS s (who);
CREATE FUNCTION pg_temp.teams(p_enabled boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_identity;
  INSERT INTO institution.assignment_team_setting
    (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), p_enabled, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
  RESET ROLE;
END
$$;
CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.team(p_actor text, p_action text, p_team uuid DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT ''ok'' FROM app.team_action({z1}, %L, %L)', p_action, p_team))
$$;
CREATE FUNCTION pg_temp.commit(p_actor text, p_n integer, p_initial text, p_final text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', 'r-' || p_n, p_n - 1, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    pg_temp.descriptor('pkg-a', 'doc-a', 'seg-' || p_n, p_n, p_n, 1, repeat(p_n::text, 64),
                       CASE WHEN p_n > 1 THEN repeat((p_n - 1)::text, 64) END, 100 + p_n, 'session-' || p_actor)::text,
    repeat(p_n::text, 64), 'synthetic://pkg-a/r-' || p_n, p_final))
$$;
-- A page in one line: the outcome, the head, the hash at the asked revision, then revision:hash:bytes:author.
CREATE FUNCTION pg_temp.since(p_actor text, p_from text, p_limit text DEFAULT '256', p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT concat_ws('' '', min(outcome), min(evidence_package_id), min(head_revision), left(min(head_segment_hash), 1), coalesce(left(min(base_segment_hash), 1), ''-''),
            coalesce(string_agg(concat_ws('':'', revision, left(segment_hash, 1), payload_bytes, given_name), '','' ORDER BY revision) FILTER (WHERE revision IS NOT NULL), ''none''))
       FROM app.team_document_changes_since(%L, %s, %s)', p_document, p_from, p_limit))
$$;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'An', 'Probna'), (pg_temp.id('dora'), pg_temp.id('fak_a'), 'Do', 'Ogledna');

CREATE FUNCTION pg_temp.damaged(p_sql text, p_from text DEFAULT '0', p_limit text DEFAULT '256') RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_line text;
BEGIN
  BEGIN
    SET LOCAL session_replication_role = replica;
    EXECUTE p_sql;
    v_line := pg_temp.since('dora', p_from, p_limit);
    RAISE EXCEPTION USING ERRCODE = 'ZZ999';
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN NULL;
  END;
  RETURN v_line;
END
$$;
-- Every way to ask within a record whose head is p_head: a page that ends before it, one that reaches
-- it, one asked from it.
CREATE FUNCTION pg_temp.pages(p_sql text, p_head integer) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(DISTINCT pg_temp.damaged(p_sql, f::text, l), ' | ')
    FROM generate_series(0, p_head) f, unnest(ARRAY['1', '2', '256']) l
$$;

SELECT is(pg_temp.commit('ana', 1, repeat('a', 64), 'prvi'), 'reserved', 'Ana writes revision 1 alone');
SELECT is(pg_temp.commit('ana', 2, 'prvi', 'drugi'), 'reserved', 'and revision 2');
SELECT pg_temp.teams(true);
SELECT is(pg_temp.team('ana', 'create'), 'ok', 'Ana creates a team');
SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora joins it');
SELECT is(pg_temp.ask('ana', 'SELECT outcome FROM app.open_student_work({z1}, true)') IN ('opened', 'existing'), true, 'Ana starts the shared document');

-- The head is from before the sharing: no change has an author's row.
SELECT is(pg_temp.since('dora', '0', '1'), 'found pkg-a 2 2 - 1:1:101:An', 'a page before a head from before the sharing');
SELECT is(pg_temp.since('dora', '1', '1'), 'found pkg-a 2 2 1 2:2:102:An', 'the page that reaches it');
SELECT is(pg_temp.since('dora', '2'), 'found pkg-a 2 2 2 none', 'and nothing is new at it');
SELECT is(pg_temp.pages(d, 2), 'unavailable - none', 'before the sharing, no page when ' || what)
  FROM (VALUES
    ('the head has another hash', $$UPDATE evidence.package SET head_segment_hash = repeat('f', 64) WHERE id = 'pkg-a'$$),
    ('the head is an earlier change', $$UPDATE evidence.package SET head_segment_hash = repeat('1', 64) WHERE id = 'pkg-a'$$),
    ('the last change is missing', $$DELETE FROM evidence.segment WHERE id = 'seg-2'$$)
  ) AS v (what, d);
SELECT is(pg_temp.damaged($$
    DELETE FROM evidence.segment; UPDATE evidence.document SET current_revision = 0 WHERE id = 'doc-a';
    UPDATE evidence.package SET head_segment_hash = NULL, head_receipt_id = NULL, last_sequence_to = 0 WHERE id = 'pkg-a'$$, '0'),
  'found pkg-a 0 - none', 'a record with no change yet has no head to compare');

-- The head is a shared change.
SELECT is(pg_temp.commit('dora', 3, 'drugi', 'treći'), 'reserved', 'Dora writes revision 3');
SELECT is(pg_temp.commit('ana', 4, 'treći', 'četvrti'), 'reserved', 'Ana writes revision 4');
SELECT is(pg_temp.since('dora', f, l), 'found pkg-a 4 4 ' || page, 'a whole record: from ' || f || ', at most ' || l)
  FROM (VALUES
    ('0', '1', '- 1:1:101:An'), ('0', '2', '- 1:1:101:An,2:2:102:An'), ('1', '2', '1 2:2:102:An,3:3:103:Do'),
    ('2', '1', '2 3:3:103:Do'), ('3', '1', '3 4:4:104:An'), ('4', '1', '4 none'),
    ('0', '256', '- 1:1:101:An,2:2:102:An,3:3:103:Do,4:4:104:An')) AS v (f, l, page);
SELECT is(pg_temp.pages(d, 4), 'unavailable - none', 'no page when ' || what)
  FROM (VALUES
    ('the head has another hash', $$UPDATE evidence.package SET head_segment_hash = repeat('f', 64) WHERE id = 'pkg-a'$$),
    ('the head is an earlier change', $$UPDATE evidence.package SET head_segment_hash = repeat('3', 64) WHERE id = 'pkg-a'$$),
    ('the last change is missing', $$DELETE FROM evidence.segment WHERE id = 'seg-4'$$),
    ('the last change is of another revision', $$UPDATE evidence.segment_author SET revision = 9 WHERE segment_id = 'seg-4'$$)
  ) AS v (what, d);
SELECT is(pg_temp.pages($$UPDATE evidence.document SET current_revision = 5 WHERE id = 'doc-a'$$, 5), 'unavailable - none',
  'no page when the revision is ahead of the changes');
SELECT is(pg_temp.since('dora', '5'), 'ahead pkg-a 4 4 - none', 'a revision after the head is still told so');
SELECT is(pg_temp.since(who, f), 'not_found - none', who || ' still finds nothing from ' || f)
  FROM unnest(ARRAY['boris', 'iva', 'vesna', 'tomo']) AS w (who), unnest(ARRAY['0', '4']) AS r (f);

-- A submission that stands moves the head to the submitted revision.
CREATE FUNCTION pg_temp.submit() RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_request text := pg_temp.ask('dora', 'SELECT submission_request_id::text FROM app.request_submission(''doc-a'', 4)');
BEGIN
  RETURN pg_temp.ask('dora', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', v_request, pg_temp.sha('četvrti')));
END
$$;
SELECT is(pg_temp.submit(), 'recorded', 'Dora submits revision 4');
SELECT is(pg_temp.since('ana', '0', '1'), 'found pkg-a 4 4 - 1:1:101:An', 'submitted at the head, its pages are read');
SELECT is(pg_temp.pages($$UPDATE evidence.package SET head_segment_hash = repeat('f', 64) WHERE id = 'pkg-a'$$, 4), 'unavailable - none',
  'and none when the head has another hash');
SELECT is(pg_temp.damaged('UPDATE evidence.submission SET revision = ' || r, f, l), 'found pkg-a ' || page,
  format('submitted at %s: from %s, at most %s', r, f, l))
  FROM (VALUES
    ('3', '0', '1', '3 3 - 1:1:101:An'), ('3', '2', '1', '3 3 2 3:3:103:Do'), ('3', '3', '1', '3 3 3 none'),
    ('2', '0', '1', '2 2 - 1:1:101:An'), ('2', '2', '1', '2 2 2 none')) AS v (r, f, l, page);
SELECT is(pg_temp.pages($$
    UPDATE evidence.submission SET revision = 3; DELETE FROM evidence.receipt WHERE segment_id = 'seg-3';
    UPDATE evidence.receipt SET receipt_payload = (receipt_payload::jsonb || '{"revision": 3}')::text WHERE segment_id = 'seg-1'$$, 3),
  'unavailable - none', 'no page when the receipt of another change names the submitted revision');

-- Owner, rights and settings are as they were.
SELECT is((SELECT format('%s|%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, proconfig, proacl) FROM pg_proc
            WHERE oid = 'app.team_document_changes_page(text,uuid,bigint,integer)'::regprocedure),
  'ductus_evidence|t|s|{"search_path=\"\""}|{ductus_evidence=X/ductus_evidence,ductus_identity=X/ductus_evidence}',
  'the page keeps its owner, rights and settings');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'), 'the migration leaves no schema right behind');
SELECT * FROM finish();
ROLLBACK;
