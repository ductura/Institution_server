-- M5-16: a course handover moves access to the works and never the works.
-- Who reaches a work before and after it is in 123 and 428; this file compares the
-- rows. Every table outside the catalogue is digested before the handover and after
-- it, so a table added later is measured too, and the tables that differ must be
-- exactly those of the handover itself. The way back is measured the same way.
-- Personas of institution.inc; the works and texts are invented.
--
--   Vesna holds K1. Ana and Dora have works on Z1; Vesna has commented on Ana's and
--   Dora has submitted a milestone. Marko has no relation to K1.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/work-reach.inc
SELECT no_plan();

-- As 428: a work of p_owner on Z1 with one checkpoint text.
CREATE FUNCTION pg_temp.add_work(p_owner text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_id text := 'doc-' || p_owner || '-z1';
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-' || v_id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(p_owner));
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES (v_id, pg_temp.id('fak_a'), 'project-' || v_id, pg_temp.id(p_owner), pg_temp.text_hash());
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  VALUES (v_id, pg_temp.id('fak_a'), 0, pg_temp.id(p_owner), pg_temp.text_hash());
  INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
  VALUES (v_id, pg_temp.id('fak_a'), 0, 'Prvi odlomak.', pg_temp.text_hash(), now());
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
END
$$;
CREATE FUNCTION pg_temp.hand(p_holder text, p_expected text) RETURNS text
LANGUAGE sql AS $$
  SELECT regexp_replace(pg_temp.ask('iva', format(
    'SELECT institution.hand_over_course({k1}, {%s}, {%s})::text', p_holder, p_expected)),
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', 'id')
$$;
-- The comments p_actor reads on Ana's work, as one text; a refusal comes back as it is.
CREATE FUNCTION pg_temp.comments(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(to_jsonb(c)->>'body', ','), '-')
    FROM collaboration.list_comments('doc-ana-z1') c $q$)
$$;

-- The rows of every table as one digest per table, taken at p_label.
CREATE TEMP TABLE state (label text, tbl text, rows bigint, digest text, PRIMARY KEY (label, tbl));
CREATE FUNCTION pg_temp.take(p_label text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind = 'r' AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  LOOP
    EXECUTE format(
      'INSERT INTO state SELECT %L, %L, count(*), md5(coalesce(string_agg(x::text, E''\n'' ORDER BY x::text COLLATE "C"), '''')) FROM %I.%I x',
      p_label, t.nspname || '.' || t.relname, t.nspname, t.relname);
  END LOOP;
END
$$;
CREATE FUNCTION pg_temp.changed(p_from text, p_to text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(tbl, ' ' ORDER BY tbl COLLATE "C"), '-')
  FROM state a JOIN state b USING (tbl)
  WHERE a.label = p_from AND b.label = p_to AND (a.rows, a.digest) IS DISTINCT FROM (b.rows, b.digest)
$$;

-- Setup.
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$), 'ok', 'Vesna holds K1');
DO $$ BEGIN PERFORM pg_temp.add_work('ana'); PERFORM pg_temp.add_work('dora'); END $$;
INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
VALUES ('00000000-0000-4000-8000-000000000401', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Nacrt');
SELECT is(pg_temp.ask('dora', $$ SELECT state FROM app.submit_work_milestone('doc-dora-z1', '00000000-0000-4000-8000-000000000401') $$),
  'submitted', 'Dora submits a milestone');
SELECT matches(pg_temp.ask('vesna', $$ SELECT collaboration.create_comment('doc-ana-z1', 'Ovdje nedostaje izvor.',
  '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"Prvi","prefix":"","suffix":" odlomak","startHint":0,"endHint":4}'::jsonb)::text $$),
  '^[0-9a-f-]{36}$', 'Vesna comments on Ana''s work');
SELECT is(pg_temp.comments('ana') || '/' || pg_temp.comments('marko'), 'Ovdje nedostaje izvor./ZD403: forbidden',
  'before: Ana reads the comment, Marko does not');

-- The measure itself: it sees the works, and one changed letter of a work.
SELECT pg_temp.take('before');
SELECT is((SELECT string_agg(tbl, ' ' ORDER BY tbl COLLATE "C") FROM state
            WHERE label = 'before' AND rows > 0 AND tbl IN ('evidence.document', 'evidence.document_checkpoint', 'collaboration.comment_thread',
                                               'institution.work_milestone_event')),
  'collaboration.comment_thread evidence.document evidence.document_checkpoint institution.work_milestone_event',
  'the digest covers the works, their texts, the comment and the submitted milestone');
SAVEPOINT letter;
SET LOCAL session_replication_role = replica;
UPDATE evidence.document_checkpoint SET body = 'Prvi odlomak!' WHERE document_id = 'doc-ana-z1';
SET LOCAL session_replication_role = origin;
SELECT pg_temp.take('letter');
SELECT is(pg_temp.changed('before', 'letter'), 'evidence.document_checkpoint', 'one changed letter of a work is seen');
ROLLBACK TO SAVEPOINT letter;

-- The handover.
SELECT is(pg_temp.hand('marko', 'vesna'), 'id', 'Iva hands K1 over to Marko');
SELECT pg_temp.take('after');
SELECT is(pg_temp.changed('before', 'after'),
  'audit.course_handover institution.course_holder institution.course_member institution.notification',
  'only the holder, the team, the trail and the notices differ: every work, text, comment and submission is as it was');
SELECT is(pg_temp.comments('ana') || '/' || pg_temp.comments('marko') || '/' || pg_temp.comments('vesna'),
  'Ovdje nedostaje izvor./Ovdje nedostaje izvor./ZD403: forbidden',
  'after: the comment of the previous holder stays for Ana and the new holder; Vesna reads the work no more');

-- The way back leaves the works alone as well.
SELECT pg_temp.take('second');
SELECT is(pg_temp.hand('vesna', 'marko'), 'id', 'Iva hands K1 back to Vesna');
SELECT pg_temp.take('back');
SELECT is(pg_temp.changed('second', 'back'),
  'audit.course_handover institution.course_holder institution.course_member institution.notification',
  'the way back touches the same four tables');
SELECT is(pg_temp.comments('vesna') || '/' || pg_temp.comments('marko'), 'Ovdje nedostaje izvor./ZD403: forbidden',
  'and Vesna reads her comment again');

SELECT * FROM finish();
ROLLBACK;
