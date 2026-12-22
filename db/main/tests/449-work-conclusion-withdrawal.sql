-- ED-PREDANO-STUDENT-OSVRT-SRV (Ductus#2077): the withdrawal of a published closing review and the
-- student's notices of a publication and of a withdrawal (20261227390000, on 20261223570000 and
-- 20261223630000). A withdrawal is one more row of the append-only chain, bound to the package the
-- teacher was shown: afterwards no read answers a review, the drafts stay, and a publication of the
-- same text too is a new package. Each row of the chain tells the student owner once and nobody
-- else. Every person, document and text below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Ana's doc-a on Z1 (K1, Vesna) is submitted; Dora's doc-d on Z1 is not (as 336).
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
       ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000356e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000356e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Marko teaches K1 too, so a second teacher of the same work is there; Boris is a
-- co-mentor of Ana's Z1 work by work grant only.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                    valid_from, valid_to, granted_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
        '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));
RESET ROLE;


CREATE TEMP TABLE kept (k text PRIMARY KEY, v text);
CREATE FUNCTION pg_temp.keep(p_k text, p_v text) RETURNS text LANGUAGE sql AS $$
  INSERT INTO kept VALUES (p_k, p_v) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v RETURNING v $$;
CREATE FUNCTION pg_temp.k(p_k text) RETURNS text LANGUAGE sql AS $$ SELECT v FROM kept WHERE k = p_k $$;
-- The draft text and the version of the latest package.
CREATE FUNCTION pg_temp.tp(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT 'draft:' || coalesce(draft_body, '-') || ' pkg:' || coalesce(package_version::text, '-')
          FROM collaboration.teacher_work_conclusion_package(%L) $q$, p_doc));
$$;
-- The draft revision, '-' for none.
CREATE FUNCTION pg_temp.tprev(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(draft_rev::text, '-') FROM collaboration.teacher_work_conclusion_package(%L) $q$, p_doc));
$$;
-- A save: the new revision ('-' after a clear). p_rev is 'NULL' or a number.
CREATE FUNCTION pg_temp.sv(p_actor text, p_doc text, p_body text, p_rev text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(draft_rev::text, '-') FROM collaboration.save_work_conclusion_draft_rev(%L, %L, %s) $q$,
    p_doc, p_body, p_rev));
$$;
-- A publication: made = latest | made version | latest version | digest right | digest is hex | made = draft.
CREATE FUNCTION pg_temp.pub(p_actor text, p_doc text, p_rev text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT (made_id = package_id) || '|' || made_version || '|' || package_version
               || '|' || (made_sha256 = encode(sha256(convert_to(made_body, 'UTF8')), 'hex'))
               || '|' || (made_sha256 ~ '^[0-9a-f]{64}$') || '|' || (made_body = draft_body)
          FROM collaboration.publish_work_conclusion_package(%L, %s) $q$, p_doc, p_rev));
$$;
CREATE FUNCTION pg_temp.pubid(p_actor text, p_doc text, p_rev text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT made_id::text FROM collaboration.publish_work_conclusion_package(%L, %s) $q$, p_doc, p_rev));
$$;
-- The student's read: count:id|version|digest.
CREATE FUNCTION pg_temp.stu(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT count(*) || ':' || coalesce(string_agg(package_id || '|' || package_version || '|' || package_sha256, ','), '-')
          FROM collaboration.student_work_conclusion_package(%L) $q$, p_doc));
$$;
CREATE FUNCTION pg_temp.txtsha(p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT encode(sha256(convert_to(p_text, 'UTF8')), 'hex') $$;
CREATE FUNCTION pg_temp.idq(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v text;
BEGIN
  SET LOCAL ROLE ductus_identity;
  EXECUTE p_sql INTO v;
  RESET ROLE;
  RETURN v;
END
$$;
CREATE FUNCTION pg_temp.rows(p_table text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.idq(format('SELECT count(*)::text FROM collaboration.%I', p_table)) $$;

CREATE TEMP TABLE untouched AS
SELECT (SELECT count(*) FROM evidence.submission) AS submissions,
       (SELECT count(*) FROM evidence.submission_request) AS requests,
       (SELECT count(*) FROM evidence.document_revision) AS revisions,
       (SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a') AS doc_hash;

-- A withdrawal: the draft text and the published version after it.
CREATE FUNCTION pg_temp.wd(p_actor text, p_doc text, p_id text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT 'draft:' || coalesce(draft_body, '-') || ' pkg:' || coalesce(package_version::text, '-')
               || coalesce(package_id::text, '') || coalesce(package_body, '') || coalesce(package_published_at::text, '')
               || coalesce(package_sha256, '')
          FROM collaboration.withdraw_work_conclusion(%L, %L) $q$, p_doc, p_id));
$$;
-- What the other readers of the review answer: the two reads of 356 by a teacher and the owner.
CREATE FUNCTION pg_temp.old(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(published_body, '-') || '|' || coalesce(published_at::text, '-')
          FROM collaboration.teacher_work_conclusion(%L) $q$, p_doc));
$$;
CREATE FUNCTION pg_temp.oldstu(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT count(*) || ':' || coalesce(max(body), '-') FROM collaboration.student_work_conclusion(%L) $q$, p_doc));
$$;
-- Every notice of the two kinds as its owner stores it: recipient, kind, number.
CREATE FUNCTION pg_temp.notices() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.idq($q$ SELECT coalesce(string_agg(x.line, ', ' ORDER BY x.line), '-') FROM (
    SELECT n.recipient_id || ' ' || n.kind || ' ' || count(*) AS line FROM institution.notification n
     WHERE n.kind LIKE 'work\_conclusion\_%' GROUP BY n.recipient_id, n.kind) x $q$) $$;
CREATE FUNCTION pg_temp.told(p_published integer, p_withdrawn integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.id('ana') || ' work_conclusion_published ' || p_published
         || CASE WHEN p_withdrawn > 0
                 THEN ', ' || pg_temp.id('ana') || ' work_conclusion_withdrawn ' || p_withdrawn ELSE '' END $$;
-- The caller's list: the kinds and works, in order of kind.
CREATE FUNCTION pg_temp.inbox(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(kind || ' ' || document_id || ' ' || (target_id = {z1}), ', ' ORDER BY kind), '-')
    FROM institution.list_work_conclusion_notifications(NULL) $q$) $$;

-- 1. Catalogue.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.withdraw_work_conclusion(text,uuid)'::regprocedure,
        'institution.list_work_conclusion_notifications(uuid)'::regprocedure, 'institution.notify_work_conclusion()'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the withdrawal, the list and the notice are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.withdraw_work_conclusion(text,uuid)',
        'collaboration.work_conclusion_chain_end(text,uuid)', 'collaboration.latest_work_conclusion(text,uuid)',
        'collaboration.work_conclusion_package(uuid,uuid)', 'collaboration.work_conclusion_withdrawn_since(uuid,uuid)',
        'institution.list_work_conclusion_notifications(uuid)', 'institution.notify_work_conclusion()']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.withdraw_work_conclusion(text,uuid)'),
            ('ductus_app institution.list_work_conclusion_notifications(uuid)') $$,
  'only the web role withdraws and lists; no runtime role calls a helper');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE') AND NOT has_schema_privilege('ductus_identity', 'institution', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the two schemas');
SELECT is(pg_get_function_result('institution.list_work_conclusion_notifications(uuid)'::regprocedure),
  'TABLE(id uuid, kind text, target_id uuid, document_id text, created_at timestamp with time zone, read_at timestamp with time zone)',
  'a notice carries identifiers and instants only: no text, no teacher, no reason');

-- 2. Nothing published: nothing to withdraw, and who has no relation learns nothing.
SELECT is(pg_temp.wd('vesna', 'doc-a', gen_random_uuid()::text), 'ZD409: conflict', 'nothing published is a conflict');
SELECT is(pg_temp.wd('vesna', 'doc-a', NULL), 'ZD422: invalid input', 'a withdrawal names a publication');
SELECT is(pg_temp.keep('r1', pg_temp.sv('vesna', 'doc-a', 'Osvrt jedan.', 'NULL')) ~ '^[0-9]+$', true, 'Vesna saves a draft');
SELECT is(pg_temp.wd('vesna', 'doc-a', gen_random_uuid()::text), 'ZD409: conflict', 'a draft alone is nothing to withdraw');
SELECT is(pg_temp.keep('m1', pg_temp.pubid('vesna', 'doc-a', pg_temp.k('r1'))) ~ '^[0-9a-f-]{36}$', true, 'Vesna publishes');
SELECT is(pg_temp.notices(), pg_temp.told(1, 0), 'the publication tells Ana, once, and nobody else');
SELECT is(pg_temp.pubid('vesna', 'doc-a', pg_temp.k('r1')), pg_temp.k('m1'), 'a retry answers the same package');
SELECT is(pg_temp.notices(), pg_temp.told(1, 0), 'the retry tells nobody');
SELECT is(pg_temp.inbox('ana'), 'work_conclusion_published doc-a true', 'Ana lists the publication of her work');
SELECT is(pg_temp.inbox(a), '-', format('%s lists no notice of Ana''s review', a))
  FROM unnest(ARRAY['vesna', 'marko', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.inbox('anon'), 'ZD401: not authenticated', 'no session, no list');
SELECT is(pg_temp.ask(a, format($q$ SELECT count(*)::text FROM institution.list_work_conclusion_notifications(%L) $q$,
    pg_temp.idq($q$ SELECT id::text FROM institution.notification WHERE kind = 'work_conclusion_published' $q$))), 'ZD403: forbidden',
  format('%s has no use of Ana''s notice as a cursor', a)) FROM unnest(ARRAY['vesna', 'dora', 'petra']) AS a;

-- 3. Refused.
SELECT is(pg_temp.wd(a, 'doc-a', pg_temp.k('m1')), 'ZD403: forbidden', format('%s withdraws nothing of Ana''s work', a))
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'iva', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.wd(a, 'doc-a', gen_random_uuid()::text), 'ZD403: forbidden', format('%s learns nothing from an unknown id', a))
  FROM unnest(ARRAY['ana', 'dora', 'petra', 'lea']) AS a;
SELECT is(pg_temp.wd('anon', 'doc-a', pg_temp.k('m1')), 'ZD401: not authenticated', 'no session, no withdrawal');
SELECT is(pg_temp.wd('vesna', 'doc-nepostojeci', pg_temp.k('m1')), 'ZD403: forbidden', 'an unknown work withdraws nothing');
SELECT is(pg_temp.wd('vesna', 'doc-b', pg_temp.k('m1')), 'ZD403: forbidden', 'Vesna withdraws nothing on a work of fak-b');
SELECT is(pg_temp.wd('vesna', 'doc-d', pg_temp.k('m1')), 'ZD409: conflict', 'the package of another work is a conflict');
SELECT is(pg_temp.rows('work_conclusion_publication'), '1', 'the refused withdrawals add nothing');
SELECT is(pg_temp.notices(), pg_temp.told(1, 0), 'and tell nobody');

-- 4. A withdrawal, by a teacher who did not publish it.
SELECT is(pg_temp.keep('rm', pg_temp.sv('marko', 'doc-a', 'Osvrt drugog nastavnika.', 'NULL')) ~ '^[0-9]+$', true, 'Marko keeps an own draft');
SELECT is(pg_temp.wd('marko', 'doc-a', pg_temp.k('m1')), 'draft:Osvrt drugog nastavnika. pkg:-',
  'any teacher of the work withdraws; the answer has the own draft and no package');
SELECT is(pg_temp.idq(format($q$ SELECT (body IS NULL) || '|' || (draft_rev IS NULL) || '|' || (author_id = %L) || '|' || (owner_id = %L)
    FROM collaboration.work_conclusion_publication WHERE withdrawn AND replaces_id = %L $q$,
    pg_temp.id('marko'), pg_temp.id('ana'), pg_temp.k('m1'))), 'true|true|true|true',
  'the withdrawal is a row without a text that replaces the publication and says who withdrew');
SELECT is(pg_temp.idq(format('SELECT body FROM collaboration.work_conclusion_publication WHERE id = %L', pg_temp.k('m1'))),
  'Osvrt jedan.', 'the withdrawn publication stays stored as it was');
SELECT is(pg_temp.stu('ana', 'doc-a'), '0:-', 'Ana reads no package');
SELECT is(pg_temp.oldstu('ana', 'doc-a'), '0:-', 'nor a review');
SELECT is(pg_temp.tp('vesna', 'doc-a'), 'draft:Osvrt jedan. pkg:-', 'Vesna keeps her draft and reads no package');
SELECT is(pg_temp.old('vesna', 'doc-a'), '-|-', 'the read of 356 answers no publication either');
SELECT is(pg_temp.tprev('marko', 'doc-a'), pg_temp.k('rm'), 'a draft that was not published keeps its revision');
SELECT is(pg_temp.notices(), pg_temp.told(1, 1), 'the withdrawal tells Ana, once, and nobody else');
SELECT is(pg_temp.inbox('ana'), 'work_conclusion_withdrawn doc-a true',
  'Ana''s list leaves the notice of the withdrawn review out and has the notice of the withdrawal');
SELECT is(pg_temp.idq($q$ SELECT string_agg(kind || ' ' || (archived_at IS NOT NULL) || ' ' || (read_at IS NULL), ', ' ORDER BY kind)
    FROM institution.notification WHERE kind LIKE 'work\_conclusion\_%' $q$),
  'work_conclusion_published true true, work_conclusion_withdrawn false true',
  'the notice of the withdrawn review is archived, so the digest does not count what Ana cannot see');
SELECT is(pg_temp.wd(a, 'doc-a', pg_temp.k('m1')), format('draft:%s pkg:-', d), format('the same withdrawal again by %s answers the same', a))
  FROM (VALUES ('marko', 'Osvrt drugog nastavnika.'), ('vesna', 'Osvrt jedan.')) AS x(a, d);
SELECT is(pg_temp.wd('vesna', 'doc-a', gen_random_uuid()::text), 'ZD409: conflict', 'another id is a conflict after a withdrawal');
SELECT is(pg_temp.wd('vesna', 'doc-a', pg_temp.idq('SELECT id::text FROM collaboration.work_conclusion_publication WHERE withdrawn')),
  'ZD409: conflict', 'a withdrawal is nothing to withdraw');
SELECT is(pg_temp.rows('work_conclusion_publication'), '2', 'the repeats added no row');
SELECT is(pg_temp.notices(), pg_temp.told(1, 1), 'and told nobody');

-- 5. Publishing again: a late retry never brings the review back, the same text is a new package.
SELECT is(pg_temp.pub('vesna', 'doc-a', pg_temp.k('r1')), 'ZD409: conflict', 'a late repeat of the withdrawn publication is a conflict');
SELECT ok(pg_temp.keep('r2', pg_temp.tprev('vesna', 'doc-a'))::bigint > pg_temp.k('r1')::bigint, 'the published draft took a new revision');
SELECT is(pg_temp.pub('vesna', 'doc-a', pg_temp.k('r2')), 'true|2|2|true|true|true',
  'the same text again is a new package, and the version counts publications only');
SELECT is(pg_temp.keep('m2', pg_temp.pubid('vesna', 'doc-a', pg_temp.k('r2'))) <> pg_temp.k('m1'), true, 'with an own id');
SELECT is(pg_temp.stu('ana', 'doc-a'), '1:' || pg_temp.k('m2') || '|2|' || pg_temp.txtsha('Osvrt jedan.'), 'Ana reads it');
SELECT is(pg_temp.notices(), pg_temp.told(2, 1), 'and is told of it');
SELECT is(pg_temp.inbox('ana'), 'work_conclusion_published doc-a true, work_conclusion_withdrawn doc-a true',
  'Ana lists the new publication and the withdrawal before it, not the withdrawn one');
SELECT is(pg_temp.wd('vesna', 'doc-a', pg_temp.k('m1')), 'ZD409: conflict', 'a stale screen never withdraws the newer publication');
SELECT is(pg_temp.stu('ana', 'doc-a') LIKE '1:%', true, 'which Ana still reads');
-- A correction: both notices stay until both are withdrawn with one act.
SELECT is(pg_temp.pub('marko', 'doc-a', pg_temp.k('rm')), 'true|3|3|true|true|true', 'Marko''s correction is version 3');
SELECT is(pg_temp.inbox('ana'), 'work_conclusion_published doc-a true, work_conclusion_published doc-a true, work_conclusion_withdrawn doc-a true',
  'a correction is one more notice');
SELECT is(pg_temp.keep('m3', pg_temp.pubid('marko', 'doc-a', pg_temp.k('rm'))) <> pg_temp.k('m2'), true, 'the correction has an own id');
SELECT is(pg_temp.wd('vesna', 'doc-a', pg_temp.k('m3')), 'draft:Osvrt jedan. pkg:-', 'withdrawing the correction leaves no earlier version published');
SELECT is(pg_temp.stu('ana', 'doc-a') || ' ' || pg_temp.oldstu('ana', 'doc-a'), '0:- 0:-', 'Ana reads nothing');
SELECT is(pg_temp.inbox('ana'), 'work_conclusion_withdrawn doc-a true, work_conclusion_withdrawn doc-a true',
  'one notice for each withdrawal, none of a withdrawn review');
SELECT is(pg_temp.pub('marko', 'doc-a', pg_temp.k('rm')) || ' ' || pg_temp.pub('vesna', 'doc-a', pg_temp.k('r2')),
  'ZD409: conflict ZD409: conflict', 'no draft revision published before the withdrawal answers its package');
-- The publication of 356, without a revision, continues the chain too.
SELECT is(pg_temp.ask('vesna', $q$ SELECT draft_body || '|' || published_body FROM collaboration.publish_work_conclusion('doc-a') $q$),
  'Osvrt jedan.|Osvrt jedan.', 'the publication without a revision publishes the same text again');
SELECT is(split_part(pg_temp.stu('ana', 'doc-a'), '|', 2), '4', 'as version 4');
SELECT is(pg_temp.ask('vesna', $q$ SELECT published_body FROM collaboration.publish_work_conclusion('doc-a') $q$), 'Osvrt jedan.', 'and again');
SELECT is(pg_temp.rows('work_conclusion_publication'), '6', 'without another row');
SELECT is(pg_temp.notices(), pg_temp.told(4, 2), 'one notice for each row of the chain');

-- 6. The relation decides on every call; a withdrawn submission does not keep the review.
SELECT is(pg_temp.keep('m4', split_part(substr(pg_temp.stu('ana', 'doc-a'), 3), '|', 1)) ~ '^[0-9a-f-]{36}$', true, 'the package shown');
SAVEPOINT relation;
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko');
SELECT is(pg_temp.wd('marko', 'doc-a', pg_temp.k('m4')), 'ZD403: forbidden', 'a teacher who left the course withdraws nothing');
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana');
SELECT is(pg_temp.inbox('ana'), '-', 'who is no longer the student of the work lists no notice of it');
ROLLBACK TO relation;
-- A notice that cannot be written never stops the act (C-42).
SAVEPOINT failing;
ALTER TABLE institution.notification ADD CONSTRAINT test_no_notice CHECK (kind NOT LIKE 'work\_conclusion\_%') NOT VALID;
SELECT is(pg_temp.wd('vesna', 'doc-a', pg_temp.k('m4')), 'draft:Osvrt jedan. pkg:-', 'a withdrawal whose notice fails is made');
SELECT is(pg_temp.pub('vesna', 'doc-a', pg_temp.tprev('vesna', 'doc-a')), 'true|5|5|true|true|true', 'and so is a publication');
SELECT is(pg_temp.notices(), pg_temp.told(4, 2), 'with no notice of either');
ROLLBACK TO failing;
SAVEPOINT returned;
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.submission;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.wd('vesna', 'doc-a', pg_temp.k('m4')), 'draft:Osvrt jedan. pkg:-', 'the review of a work without a submission is withdrawn too');
SELECT is(pg_temp.pub('vesna', 'doc-a', pg_temp.tprev('vesna', 'doc-a')), 'ZD409: conflict', 'but not published again');
ROLLBACK TO returned;

-- 7. The chain is append-only and its rows have one shape each.
SELECT throws_ok($$ UPDATE collaboration.work_conclusion_publication SET withdrawn = NOT withdrawn $$,
  'ZD409', 'work conclusion publication is append-only', 'a withdrawal is never undone in place');
CREATE FUNCTION pg_temp.row_of(p_body text, p_withdrawn boolean, p_replaces text, p_rev bigint) RETURNS text LANGUAGE sql AS $$
  SELECT format($q$ INSERT INTO collaboration.work_conclusion_publication
    (institution_id, document_id, assignment_id, owner_id, author_id, body, withdrawn, replaces_id, draft_rev)
    VALUES (%L, 'doc-a', %L, %L, %L, %L, %L, %L, %L) $q$, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'),
    pg_temp.id('vesna'), p_body, p_withdrawn, p_replaces, p_rev) $$;
SELECT throws_ok(pg_temp.row_of(b, w, r, v), '23514', NULL, format('%s is refused', d))
  FROM (VALUES (NULL::text, false, pg_temp.k('m4'), NULL::bigint, 'a publication without a text'),
               ('Osvrt.', true, pg_temp.k('m4'), NULL, 'a withdrawal with a text'),
               (NULL, true, NULL, NULL, 'a withdrawal of nothing'),
               (NULL, true, pg_temp.k('m4'), 1, 'a withdrawal of a draft revision')) AS x(b, w, r, v, d);
SELECT throws_ok(pg_temp.row_of(NULL, true, pg_temp.k('m1'), NULL), '23505', NULL, 'one row replaces a publication, once');
SELECT is((SELECT count(*) FROM evidence.submission), (SELECT submissions FROM untouched), 'no submission was added');
SELECT is((SELECT count(*) FROM evidence.document_revision), (SELECT revisions FROM untouched), 'no revision was added');
SELECT is((SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a'), (SELECT doc_hash FROM untouched),
  'the work''s hash is unchanged');

SELECT * FROM finish();
ROLLBACK;
