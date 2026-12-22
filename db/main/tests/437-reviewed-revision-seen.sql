-- ARH-C1 (20261227346000): a teacher marks the revision they have seen, not the
-- newest one. 1 <= seen <= current, else ZD409; the mark never goes back; the
-- relation is the one of mark_work_reviewed. Every person and document below is
-- invented and is of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

-- The student writes on: the work has revisions 1, 2 and 3.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('b')),
       ('doc-a', pg_temp.id('fak_a'), 2, 1, pg_temp.id('ana'), pg_temp.h('c')),
       ('doc-a', pg_temp.id('fak_a'), 3, 2, pg_temp.id('ana'), pg_temp.h('d'));
UPDATE evidence.document SET current_revision = 3, current_content_hash = pg_temp.h('d') WHERE id = 'doc-a';
RESET ROLE;

CREATE FUNCTION pg_temp.mark(p_name text, p_revision text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_name, format('SELECT reviewed_revision FROM collaboration.mark_work_reviewed_v2(%L, %s)', p_document, p_revision))
$$;
CREATE FUNCTION pg_temp.stored(p_name text) RETURNS timestamptz LANGUAGE sql AS $$
  SELECT reviewed_at FROM collaboration.work_review WHERE document_id = 'doc-a' AND teacher_id = pg_temp.id(p_name)
$$;

-- 1. No relation, no mark: a refusal says nothing of the revisions.
SELECT is(pg_temp.mark(a.name, r.revision), 'ZD403: forbidden', a.name || ' cannot mark revision ' || r.revision)
FROM (VALUES ('ana'), ('dora'), ('petra'), ('tomo')) AS a (name), (VALUES ('1'), ('99')) AS r (revision);
SELECT is(pg_temp.mark('vesna', '1', 'doc-nema'), 'ZD403: forbidden', 'a missing work reads as a forbidden one');

-- 2. Out of range is a conflict and writes nothing.
SELECT is(pg_temp.mark('vesna', r.revision), 'ZD409: conflict', 'revision ' || r.revision || ' of 3 is a conflict')
FROM (VALUES ('0'), ('-1'), ('4'), ('9223372036854775807'), ('NULL')) AS r (revision);
SELECT is((SELECT count(*) FROM collaboration.work_review), 0::bigint, 'a refused mark leaves no row');

-- 3. The seen revision is marked, not the newest.
SELECT is(pg_temp.mark('vesna', '2'), '2', 'Vesna marks revision 2 while 3 is the current one');
SELECT is(pg_temp.ask('vesna', $$ SELECT reviewed_revision || '/' || current_revision FROM collaboration.get_work_review_v2('doc-a') $$), '2/3',
  'and reads it back: 3 is still unread');

-- 4. The mark never goes back, nor does its instant change for an older one.
UPDATE collaboration.work_review SET reviewed_at = '2026-01-02 03:04:05+00' WHERE document_id = 'doc-a';
SELECT is(pg_temp.mark('vesna', '1'), '2', 'an older seen revision is answered with the mark that stands');
SELECT is(pg_temp.stored('vesna'), '2026-01-02 03:04:05+00'::timestamptz, 'and keeps its instant');
SELECT is(pg_temp.mark('vesna', '2'), '2', 'the same revision again');
SELECT ok(pg_temp.stored('vesna') >= now(), 'is a new review of it');
SELECT is(pg_temp.mark('vesna', '3'), '3', 'a newer one moves the mark');
SELECT is(pg_temp.mark('vesna', '4'), 'ZD409: conflict', 'a revision not written yet does not');
SELECT is((SELECT count(*) FROM collaboration.work_review WHERE document_id = 'doc-a'), 1::bigint, 'one row per teacher and work');

-- 5. Each teacher has their own mark, and the call without a revision is as it was.
SELECT is(pg_temp.mark('marko', '1'), '1', 'Marko has seen revision 1');
SELECT is(pg_temp.ask('marko', $$ SELECT reviewed_revision FROM collaboration.mark_work_reviewed('doc-a') $$), '3',
  'without a seen revision the current one is marked');
SELECT is(pg_temp.mark('marko', '1'), '3', 'and an older seen one does not undo it');

-- 6. A teacher who has left the course marks nothing.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.mark('vesna', '1'), 'ZD403: forbidden', 'Vesna, no longer a teacher of K1, marks nothing');

SELECT * FROM finish();
ROLLBACK;
