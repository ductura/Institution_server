-- IDE-F3-SRV-PREDAJA-BLOK (20261224820000): app.read_submission_word_source,
-- what the word range of the third submission major counts. It answers the
-- text of the submitted revision only to whoever acts for the work as the
-- submission decides: the holder of a team's shared document and a current
-- member who is not the holder. A member who left, a member of another team,
-- a stranger, the teacher and the administrator get no row, never an error;
-- nor does a stale revision, a bad input or no session.
-- Personas of institution.inc and evidence-acceptance.inc on Z1 of K1
-- (Vesna): doc-a is Ana's work and becomes the team's document; Dora and Nina
-- join Ana's team, Nina leaves; Boris has a team of his own. Texts invented.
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

CREATE FUNCTION pg_temp.code(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
-- What the actor reads: assignment|kind|body per row, '-' for none; an error is its SQLSTATE.
CREATE FUNCTION pg_temp.source(p_actor text, p_document text DEFAULT 'doc-a', p_revision bigint DEFAULT 1)
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      $q$ SELECT coalesce(string_agg(concat_ws('|', (assignment_id = {z1})::text, document_kind, body), ','), '-')
            FROM app.read_submission_word_source(%L, %s) $q$, p_document, coalesce(p_revision::text, 'NULL'))) AS r) x
$$;

-- Catalogue: the evidence role's definer function, empty search_path, only the web role calls it.
SELECT ok((SELECT prosecdef AND proowner = 'ductus_evidence'::regrole AND 'search_path=""' = ANY (proconfig)
             FROM pg_proc WHERE oid = 'app.read_submission_word_source(text,bigint)'::regprocedure),
  'the reader is SECURITY DEFINER, owned by the evidence role, with an empty search_path');
SELECT is((SELECT proargnames FROM pg_proc WHERE oid = 'app.read_submission_word_source(text,bigint)'::regprocedure),
  ARRAY['p_document_id', 'p_revision', 'assignment_id', 'document_kind', 'body'],
  'it takes the document and the revision only, no institution or assignment from the caller');
SELECT ok(has_function_privilege('ductus_app', 'app.read_submission_word_source(text,bigint)', 'EXECUTE'),
  'the web role calls it');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity', 'public']) AS r
  WHERE CASE WHEN r = 'public'
             THEN EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                           WHERE p.oid = 'app.read_submission_word_source(text,bigint)'::regprocedure
                             AND a.grantee = 0 AND a.privilege_type = 'EXECUTE')
             ELSE has_function_privilege(r, 'app.read_submission_word_source(text,bigint)', 'EXECUTE') END
), 'no other runtime role and not PUBLIC');

-- The team: Ana, Dora and Nina; Ana's work becomes the team's document at revision 1.
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'Ana creates a team');
SELECT is(pg_temp.code(s.who, format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.team_of('ana'))), 'ok',
  s.who || ' joins it')
FROM (VALUES ('dora'), ('nina')) AS s (who);
SELECT is(pg_temp.ask('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, false) $$),
  'opened doc-a', 'Ana opens her work, now the team''s document');
SELECT is(pg_temp.source('ana'), '-', 'before any commit there is no revision 1 to read');
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome::text FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', 'tx-ana-1', pg_temp.sha(repeat('a', 64)), pg_temp.sha('prvi odlomak'),
    pg_temp.descriptor('pkg-a', 'doc-a', 'seg-1', 1, 1, 1, repeat('1', 64), NULL, 123, 'session-ana')::text,
    repeat('1', 64), 'synthetic://pkg-a/tx-ana-1', 'prvi odlomak')),
  'reserved', 'Ana commits revision 1');
SELECT is(pg_temp.code('nina', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok',
  'Nina leaves the team');
SELECT is(pg_temp.code('boris', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok',
  'Boris creates a team of his own');

-- Who reads revision 1.
SELECT is(pg_temp.source('ana'), 'true|text|prvi odlomak', 'the holder reads the submitted revision''s text');
SELECT is(pg_temp.source('dora'), 'true|text|prvi odlomak',
  'a current member who is not the holder reads the same text, as the submission is hers too');
SELECT is(pg_temp.source(a.who), '-', a.who || ' reads nothing, and no error says the work exists')
  FROM (VALUES ('nina'), ('boris'), ('tomo'), ('vesna'), ('marko'), ('iva'), ('lea'), ('anon'), ('expired'), ('closed'))
       AS a (who);

-- Only the current revision, only a well-formed input.
SELECT is(pg_temp.source('ana', 'doc-a', r), '-', format('revision %s is not the current one: no row', r))
  FROM unnest(ARRAY[0, 2, 9007199254740992]::bigint[]) AS r;
SELECT is(pg_temp.source('dora', d, 1), '-', format('the document %L reads nothing', d))
  FROM unnest(ARRAY['', ' doc-a', 'doc-a ', E'doc-\na', repeat('d', 257), 'doc-nobody']) AS d;
SELECT is(pg_temp.source('ana', NULL, 1), '-', 'no document reads nothing');
SELECT is(pg_temp.source('ana', 'doc-a', NULL), '-', 'no revision reads nothing');

-- The reader writes nothing.
SELECT is((SELECT count(*)::int FROM audit.access_log WHERE document_id = 'doc-a'), 0,
  'reading the word source writes no access-log row: no one but those who act for the work reads it');

-- The holder leaves: the document stays the team's, so she reads nothing and Dora still does.
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok',
  'Ana, the holder, leaves the team');
SELECT is(pg_temp.source('ana'), '-', 'a holder who left reads nothing');
SELECT is(pg_temp.source('dora'), 'true|text|prvi odlomak', 'a current member still reads the team''s text');

SELECT * FROM finish();
ROLLBACK;
