-- DAN-351, M2.5-P01 (contract on #1091, c.6582474569): a teacher of a seminar
-- group who is not a teacher of the course reaches the students and works of
-- that group only, in every list and through every read, comment, summary,
-- replay and fast-path RPC; a teacher of the course keeps the whole course.
-- Personas of institution.inc; the works, texts and group names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/work-reach.inc

-- Keep the shared surface probe and include the reviewed text it previously
-- expected to be empty. Check the actual submitted body as well as the outcome.
CREATE FUNCTION pg_temp.reach_reviewed(p_actor text, p_doc text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(nullif(concat_ws(',',
    CASE WHEN live = 'submitted|Prvi odlomak.' THEN 'text'
         WHEN live NOT IN ('ZD403: forbidden', 'ZD401: not authenticated') THEN 'unexpected_text' END,
    nullif(regexp_replace(surfaces, '^(text(,|$)|-$)', ''), '')), ''), '-')
  FROM (
    SELECT pg_temp.reach(p_actor, p_doc) AS surfaces,
           pg_temp.ask(p_actor, format(
             $q$ SELECT concat_ws('|', outcome, body) FROM collaboration.read_live_state(%L, %L) $q$,
             p_doc, repeat('0', 64))) AS live
  ) result
$$;
SELECT no_plan();

-- Ana's and Dora's works on Z1 of K1, as the evidence role writes them, each
-- with one checkpoint text.
CREATE TEMP TABLE work (id text PRIMARY KEY, owner text);
INSERT INTO work VALUES ('doc-ana-z1', 'ana'), ('doc-dora-z1', 'dora');
GRANT SELECT ON work TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
SELECT 'project-' || w.id, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(w.owner) FROM work w;
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
SELECT w.id, pg_temp.id('fak_a'), 'project-' || w.id, pg_temp.id(w.owner), 1, pg_temp.text_hash() FROM work w;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
SELECT w.id, pg_temp.id('fak_a'), 0, pg_temp.id(w.owner), pg_temp.text_hash() FROM work w;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT w.id, pg_temp.id('fak_a'), 1, 0, pg_temp.id(w.owner), pg_temp.text_hash() FROM work w;
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
SELECT w.id, pg_temp.id('fak_a'), 1, 'Prvi odlomak.', pg_temp.text_hash(), now() FROM work w;
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- 1. The helper: not callable by the web role, owned by the identity role.
SELECT is(
  (SELECT p.proowner::regrole::text || ' ' || p.provolatile::text || ' ' || p.prosecdef::text
          || ' ' || array_to_string(p.proconfig, ',')
   FROM pg_proc p WHERE p.oid = 'institution.actor_group_student(uuid, uuid)'::regprocedure),
  'ductus_identity s false search_path=""',
  'actor_group_student is a stable invoker function of the identity role with an empty search_path');
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_evidence', 'ductus_worker', 'ductus_auth', 'public']) r
      WHERE has_function_privilege(r, 'institution.actor_group_student(uuid, uuid)', 'EXECUTE') $$,
  'no role but its owner calls actor_group_student; it is reached only through the definer RPCs');

-- 2. Groups without students. Nina becomes eligible as a teacher and Iva
-- confirms her role (Nina teaches no course); Vesna, the
-- holder of K1, opens groups G1 and G2 and makes Marko (teacher of K2 only)
-- the teacher of G1 and Nina (of no course) the teacher of G2.
INSERT INTO identity.teacher_eligibility (user_id, institution_id) VALUES (pg_temp.id('nina'), pg_temp.id('fak_a'));
SELECT is(pg_temp.ask('iva', $$ SELECT 'ok' FROM institution.confirm_teacher_role({nina}) $$), 'ok',
  'Iva confirms Nina''s teacher role');
INSERT INTO ref VALUES ('g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa 1') $$)),
                       ('g2', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa 2') $$));
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$), 'ok',
  'Vesna becomes the holder of K1');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$), 'ok',
  'Marko becomes the teacher of G1');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_teacher({g2}, {nina}) $$), 'ok',
  'Nina becomes the teacher of G2');
SELECT is(pg_temp.lists('marko'), pg_temp.all_lists('-', '-'),
  'a group without students gives Marko nothing, never the whole course');
SELECT is(pg_temp.reach('marko', 'doc-ana-z1'), '-', 'nor any surface of Ana''s work');
SELECT is(pg_temp.can('marko', 'doc-ana-z1'), '-', 'and can() allows him nothing on it');

-- 3. Ana in G1, Dora in G2.
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_student({g1}, {ana}) $$), 'ok',
  'Ana joins G1');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_student({g2}, {dora}) $$), 'ok',
  'Dora joins G2');
-- The same in-scope group relationship does not publish an unsubmitted draft.
SELECT is(pg_temp.ask('marko', $$ SELECT concat_ws('|', outcome, content_hash, body, revision, attempt)
  FROM collaboration.read_teacher_live_state('doc-ana-z1', repeat('0', 64)) $$),
  'empty', 'the group teacher receives no private draft body, hash, revision or attempt');
SELECT is(pg_temp.ask('marko', $$ SELECT outcome FROM app.read_process_summary_source('doc-ana-z1') $$),
  'not_found', 'the private draft has no teacher summary');
SELECT is(pg_temp.ask('marko', $$ SELECT outcome FROM app.read_replay_source('doc-ana-z1') $$),
  'not_found', 'the private draft has no teacher replay');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*)::text
  FROM app.read_replay_checkpoints('doc-ana-z1', ARRAY[pg_temp.text_hash()]) $$),
  '0', 'the private draft checkpoint is hidden even with its hash');
SELECT is(pg_temp.ask('marko', $$ SELECT collaboration.guard_shown_comment('doc-ana-z1',1,false,pg_temp.text_hash()) $$),
  'ZD409: conflict', 'the group teacher cannot authorize a comment on a private draft');
SELECT is(pg_temp.ask('marko', $$ SELECT collaboration.create_revision_comment('doc-ana-z1', 'Ovdje nedostaje izvor.', NULL, 1) $$),
  'ZD422: invalid input', 'a direct revision comment cannot target the private draft');

SELECT matches(pg_temp.ask('dora', $$ SELECT institution.acknowledge_notice({z1}, 2, 1) $$),
  '^[0-9]{4}-', 'Dora acknowledges the current version before submitting');
SELECT is(pg_temp.ask(w.owner, format('SELECT outcome FROM app.request_submission(%L,1)', w.id)),
  'requested', w.owner || ' requests the saved revision') FROM work w ORDER BY w.id;
SELECT is(pg_temp.ask(w.owner, format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',
    (SELECT q.id FROM evidence.submission_request q WHERE q.document_id = w.id), pg_temp.text_hash())),
  'recorded', w.owner || ' records the submission') FROM work w ORDER BY w.id;
SELECT is(pg_temp.ask('marko', $$ SELECT collaboration.guard_shown_comment('doc-ana-z1',1,true,pg_temp.text_hash())::text $$),
  'true', 'the group teacher can authorize a comment on the exact submission');
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.create_revision_comment('doc-ana-z1', 'Ovdje nedostaje izvor.', NULL, 1) $$),
  '^[0-9a-f-]{36}$', 'a direct revision comment binds to the submission');

SELECT is(pg_temp.lists('vesna'), pg_temp.all_lists('ana,dora', 'doc-ana-z1,doc-dora-z1'),
  'Vesna, holder and teacher of K1, keeps the whole course in every list');
SELECT is(pg_temp.lists('marko'), pg_temp.all_lists('ana', 'doc-ana-z1'), 'Marko gets G1 only, in every list');
SELECT is(pg_temp.lists('nina'), pg_temp.all_lists('dora', 'doc-dora-z1'), 'Nina gets G2 only, in every list');
SELECT is(pg_temp.reach_reviewed('marko', 'doc-ana-z1'), 'text,comments,summary,replay,checkpoints,fast_path,comment',
  'Marko reaches every surface of Ana''s work');
SELECT is(pg_temp.can('marko', 'doc-ana-z1'), 'read,comment,open_fast_path,propose',
  'can() gives Marko a teacher''s actions on Ana''s work, never write');
SELECT is(pg_temp.reach_reviewed('marko', 'doc-dora-z1'), '-',
  'Dora''s work, asked by its id, is refused to Marko on every surface, not only left out of a list');
SELECT is(pg_temp.can('marko', 'doc-dora-z1'), '-', 'and can() allows him nothing on it');
SELECT is(pg_temp.reach_reviewed('nina', 'doc-dora-z1'), 'text,comments,summary,replay,checkpoints,fast_path,comment',
  'Nina reaches every surface of Dora''s work');
SELECT is(pg_temp.reach_reviewed('nina', 'doc-ana-z1'), '-', 'and none of Ana''s');
SELECT is(pg_temp.reach_reviewed('vesna', 'doc-dora-z1'), 'text,comments,summary,replay,checkpoints,fast_path,comment',
  'Vesna reaches every surface of Dora''s work');
-- The owner also opens a thread on her own work (DAN-215, D-201 t. 3(c)).
SELECT is(pg_temp.reach_reviewed('ana', 'doc-ana-z1'), 'text,comments,summary,replay,checkpoints,comment',
  'Ana still reaches her own work as its owner');
SELECT is(pg_temp.can('ana', 'doc-ana-z1'), 'read,write', 'and still writes it');
SELECT is(pg_temp.reach_reviewed('dora', 'doc-ana-z1'), '-', 'Dora does not reach Ana''s work');
SELECT is(pg_temp.lists('dora'), pg_temp.all_lists('-', '-'), 'nor any list of the course');
SELECT is(pg_temp.reach_reviewed('iva', 'doc-ana-z1'), '-', 'Iva, administrator, reads no manuscript');
SELECT is(pg_temp.lists('iva'), pg_temp.all_lists('-', '-'), 'nor any list of students');
SELECT is(pg_temp.reach_reviewed('petra', 'doc-ana-z1'), '-', 'Petra, a teacher of another institution, reaches nothing');
SELECT is(pg_temp.reach_reviewed('anon', 'doc-ana-z1'), '-', 'a request without a session reaches nothing');
SELECT is((SELECT count(*)::integer FROM collaboration.comment_thread
            WHERE created_by = pg_temp.id('marko') AND document_id = 'doc-ana-z1'), 2,
  'both of Marko''s comments are on Ana''s work');
SELECT is((SELECT array_agg(DISTINCT surface ORDER BY surface) FROM audit.access_log
            WHERE reader_id = pg_temp.id('marko') AND document_id = 'doc-ana-z1'),
  ARRAY['fast_path', 'process_summary', 'replay', 'submitted_text'],
  'every opening of Ana''s work by Marko is in the access log');
SELECT is_empty($$ SELECT 1 FROM audit.access_log WHERE reader_id = pg_temp.id('marko') AND document_id = 'doc-dora-z1' $$,
  'no refused read of Dora''s work is logged');

-- 4. A minute later the teacher's place in G1 ends. A group of another
-- course (Marko's own K2) gives nothing in K1.
SELECT pg_temp.tick();
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.end_group_assignment({g1}, {marko}) $$), 'ok',
  'Vesna ends Marko''s place in G1');
INSERT INTO ref VALUES ('gk2', pg_temp.ask('marko', $$ SELECT institution.create_seminar_group({k2}, 'Grupa K2') $$));
SELECT is(pg_temp.ask('marko', $$ SELECT 'ok' FROM institution.assign_group_teacher({gk2}, {marko}) $$), 'ok',
  'Marko is the teacher of a group of K2');
SELECT is(pg_temp.lists('marko'), pg_temp.all_lists('-', '-'), 'Marko, no longer in G1, gets no list of K1');
SELECT is(pg_temp.reach_reviewed('marko', 'doc-ana-z1'), '-', 'nor any surface of Ana''s work, his own comment included');
SELECT is(pg_temp.can('marko', 'doc-ana-z1'), '-', 'and can() allows him nothing on it');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$), 'ok',
  'Vesna makes Marko the teacher of G1 again');
SELECT is(pg_temp.reach_reviewed('marko', 'doc-ana-z1'), '-',
  'but Ana''s work, started before his new place, stays closed to him without a transfer (#1372, round 2)');
SELECT is(pg_temp.can('marko', 'doc-ana-z1'), '-', 'and can() allows him nothing on it');
SELECT is(pg_temp.lists('marko'), 'course=ana; names=-; submissions=-; works=-',
  'he gets Ana''s name in the course list only, not her earlier work');

-- 5. Ana moves from G1 to G2 with the work she started in G1: one work, the
-- same id. Without an explicit transfer it moves to no one (DAN-351,
-- dopuna 27. 10., points 4 and 5; QA c.6585602557).
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_student({g2}, {ana}) $$),
  'ZD409: conflict', 'Ana is never in two groups of K1 at once');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.end_group_assignment({g1}, {ana}) $$), 'ok',
  'Ana leaves G1');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_student({g2}, {ana}) $$), 'ok',
  'Ana joins G2');
SELECT is((SELECT count(*)::integer FROM evidence.document WHERE principal_id = pg_temp.id('ana')), 1,
  'Ana still has one work on Z1');
SELECT is(pg_temp.lists('nina'), 'course=ana,dora; names=dora; submissions=dora; works=doc-dora-z1',
  'Nina gets Ana''s name in the course list, but not her earlier work in any list of Z1');
SELECT is(pg_temp.reach_reviewed('nina', 'doc-ana-z1'), '-',
  'Nina is refused every surface of Ana''s earlier work: text, comments, summary, replay, checkpoints, fast path');
SELECT is(pg_temp.can('nina', 'doc-ana-z1'), '-', 'and can() allows her nothing on it');
SELECT is(pg_temp.reach_reviewed('nina', 'doc-dora-z1'), 'text,comments,summary,replay,checkpoints,fast_path,comment',
  'Dora''s work, started in G2, stays Nina''s');
SELECT is(pg_temp.reach_reviewed('vesna', 'doc-ana-z1'), 'text,comments,summary,replay,checkpoints,fast_path,comment',
  'Vesna, teacher of the course, still reaches Ana''s work');
SELECT is(pg_temp.lists('marko'), pg_temp.all_lists('-', '-'), 'Marko, teacher of the emptied G1, gets nothing');
SELECT is(pg_temp.reach_reviewed('marko', 'doc-ana-z1'), '-', 'and loses Ana''s work at once, earlier openings or not');

-- 6. Dora leaves K1 while her place in G2 stays open.
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.remove_student({k1}, {dora})::text $$), 'true',
  'Vesna removes Dora from K1');
SELECT is(pg_temp.lists('nina'), 'course=ana; names=-; submissions=-; works=-', 'Nina no longer gets Dora');
SELECT is(pg_temp.reach_reviewed('nina', 'doc-dora-z1'), '-', 'nor any surface of her work');
SELECT is(pg_temp.can('nina', 'doc-dora-z1'), '-', 'and can() allows her nothing on it');

-- 7. Iva revokes Nina's teacher role.
SELECT is(pg_temp.ask('iva', $$ SELECT 'ok' FROM institution.revoke_teacher_role({nina}) $$), 'ok',
  'Iva revokes Nina''s teacher role');
SELECT is(pg_temp.lists('nina'), pg_temp.all_lists('-', '-'), 'Nina, with her role revoked, gets no list');
SELECT is(pg_temp.reach_reviewed('nina', 'doc-ana-z1'), '-', 'nor any surface of Ana''s work');
SELECT is(pg_temp.can('nina', 'doc-ana-z1'), '-', 'and can() allows her nothing on it');
SELECT is(pg_temp.lists('vesna'), pg_temp.all_lists('ana', 'doc-ana-z1'), 'Vesna keeps every student of K1');

SELECT * FROM finish();
ROLLBACK;
