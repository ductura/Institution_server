-- ARH-S8c (20261227450000): the submission a teacher was shown. While names are hidden the teacher
-- gets a label that goes back to exactly that submission; the permanent id finds nothing. Personas
-- of institution.inc, all invented: Vesna teaches K1 (Z1), Marko K2; Ana and Dora are students in
-- K1; Lea is of fak-b. doc-a is Ana's work in Z1, with two submissions.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Grants: two functions for the application; the list of submissions is only for them.
CREATE TEMP TABLE fn (f text, r text);
INSERT INTO fn VALUES ('collaboration.shown_submission_refs(uuid,uuid[])', 'ductus_app'),
  ('collaboration.resolve_submission_ref(text,uuid)', 'ductus_app'), ('collaboration.document_submissions(text)', 'ductus_identity');
SELECT is(has_function_privilege(u.r, f, 'EXECUTE'), u.r = fn.r OR (u.r = 'ductus_identity' AND fn.r = 'ductus_app'),
    u.r || ' and ' || f)
  FROM fn CROSS JOIN (VALUES ('ductus_app'), ('ductus_identity'), ('ductus_worker'), ('ductus_auth'), ('public')) AS u(r);
-- A STABLE function would keep the state from before the lock.
SELECT is(provolatile::text, 'v', 'the submission is read again after the lock') FROM pg_proc
 WHERE oid = 'collaboration.resolve_submission_ref(text,uuid)'::regprocedure;

CREATE TEMP TABLE sub (name text, id uuid);
CREATE TEMP TABLE label (name text, id uuid);
CREATE FUNCTION pg_temp.resolve(p_actor text, p_document text, p_ref uuid) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v text := pg_temp.ask(p_actor, format('SELECT collaboration.resolve_submission_ref(%L, %L::uuid)::text', p_document, p_ref));
BEGIN
  IF v IS NULL OR v LIKE 'ZD%' THEN RETURN v; END IF;
  RETURN CASE WHEN EXISTS (SELECT 1 FROM sub WHERE id::text = v) THEN (SELECT name FROM sub WHERE id::text = v)
              WHEN v = p_ref::text THEN 'as sent' ELSE 'none' END;
END
$$;
/* What the actor is shown for the first submission: its id, a label or no row. */
CREATE FUNCTION pg_temp.shown(p_actor text, p_assignment text, p_name text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    'SELECT r.shown_id::text FROM collaboration.shown_submission_refs(%L::uuid, ARRAY[%L, NULL]::uuid[]) r',
    pg_temp.id(p_assignment), (SELECT id FROM sub WHERE name = p_name))), 'no row')
$$;
CREATE FUNCTION pg_temp.submit(p_name text, p_revision integer) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_request uuid := gen_random_uuid();
  v_id uuid;
  v_version integer := (SELECT current_version FROM institution.assignment WHERE id = pg_temp.id('z1'));
  v_due timestamptz := (SELECT due_at FROM institution.assignment_version
    WHERE assignment_id = pg_temp.id('z1') AND version_no = v_version);
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
  VALUES ('doc-a', pg_temp.id('fak_a'), p_revision, p_revision - 1, pg_temp.id('ana'), pg_temp.h('g'));
  INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id,
    document_id, principal_id, revision, content_hash, requested_at, attempt)
  VALUES (v_request, pg_temp.id('fak_a'), pg_temp.id('z1'), v_version, 'project-a', 'doc-a', pg_temp.id('ana'), p_revision,
    pg_temp.h('g'), now() - make_interval(hours => 5 - p_revision), p_revision);
  INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id,
    assignment_version, revision, artifact_hash, requested_at, due_at, recorded_at)
  SELECT v_request, pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'), v_version, p_revision, pg_temp.h('g'),
    now() - make_interval(hours => 5 - p_revision), v_due, now() RETURNING id INTO v_id;
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
  INSERT INTO sub VALUES (p_name, v_id);
END
$$;

-- 2. Hidden for the teacher, but the switch turned off: ids, exactly as before.
CREATE OR REPLACE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT false $$;
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.set_anonymous_grading(%L::uuid, true)::text', pg_temp.id('z1'))),
  'true', 'Vesna hides the names of Z1');
SELECT pg_temp.submit('first', 1);
SELECT is(pg_temp.shown('vesna', 'z1', 'first'), (SELECT id::text FROM sub), 'with the switch off a list shows the id');
SELECT is(pg_temp.resolve('vesna', 'doc-a', (SELECT id FROM sub)), 'first', 'and the id is the reference');
SELECT is(pg_temp.resolve('vesna', 'doc-a', NULL), NULL, 'nothing shown stays nothing');
SELECT matches(pg_temp.shown('anon', 'z1', 'first'), '^ZD401', 'nobody signed in is shown nothing');
SELECT matches(pg_temp.resolve('anon', 'doc-a', (SELECT id FROM sub)), '^ZD401', 'and finds nothing');

CREATE OR REPLACE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT true $$;

-- 3. While hidden: a label, the same at each reading, that finds exactly its own submission.
SELECT pg_temp.submit('second', 2);
INSERT INTO label SELECT name, pg_temp.shown('vesna', 'z1', name)::uuid FROM sub;
SELECT is((SELECT count(DISTINCT id) FROM (SELECT id FROM label UNION ALL SELECT id FROM sub) x), 4::bigint,
  'each submission has its own label, and none is an id');
SELECT is(pg_temp.shown('vesna', 'z1', name), id::text, 'the ' || name || ' label is steady') FROM label;
SELECT is(pg_temp.resolve('vesna', 'doc-a', id), name, 'the ' || name || ' label finds that submission') FROM label;
SELECT is(pg_temp.resolve('vesna', 'doc-a', id), 'none', 'the permanent id of the ' || name || ' finds nothing') FROM sub;
SELECT is(pg_temp.resolve('vesna', 'doc-a', gen_random_uuid()), 'none', 'and neither does an unknown value');
SELECT is(pg_temp.resolve('vesna', 'doc-a', NULL), NULL, 'nothing shown is still nothing');
SELECT is(pg_temp.shown(actor, 'z1', 'first'), 'no row', actor || ' is shown no submission of Z1')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('lea')) AS t(actor);
SELECT is(pg_temp.resolve('ana', 'doc-a', (SELECT id FROM label WHERE name = 'first')), 'as sent', 'a label is nothing to the author');
SELECT is(pg_temp.resolve('lea', 'doc-a', (SELECT id FROM label WHERE name = 'first')), 'as sent', 'nor to another institution');
SELECT is(pg_temp.resolve('vesna', 'no-such-work', (SELECT id FROM label WHERE name = 'first')), 'as sent', 'nor on another work');

-- 4. After the reveal the id is shown; a label sent before it still finds its submission.
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text
    FROM collaboration.publish_assessment('doc-a', 0, '[]', 'Izmišljeno obrazloženje.') $$),
  'true', 'Vesna publishes the justification');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.put_work_grade('doc-a', '4', NULL, true)::text $$),
  'true', 'and the grade');
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.reveal_anonymous_grading(%L::uuid)::text', pg_temp.id('z1'))),
  'true', 'Vesna reveals the names of Z1');
SELECT is(pg_temp.shown('vesna', 'z1', name), id::text, 'the id of the ' || name || ' is shown') FROM sub;
SELECT is(pg_temp.resolve('vesna', 'doc-a', id), name, 'the ' || name || ' id finds it') FROM sub;
SELECT is(pg_temp.resolve('vesna', 'doc-a', id), name, 'and so does the ' || name || ' label') FROM label;

SELECT * FROM finish();
ROLLBACK;
