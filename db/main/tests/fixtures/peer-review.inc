-- Shared synthetic round, participants and evidence for the classic and moderated paths.
-- More students of K1 (invented names; sessions of one letter each, lowercase).
INSERT INTO person (name, id, institution_id, faculty)
SELECT n.name, ('00000000-0000-4000-8000-0000000002' || lpad(n.n::text, 2, '0'))::uuid,
       pg_temp.id('fak_a'), 'fak-a'
  FROM (VALUES ('ivo', 1), ('jana', 2), ('karlo', 3), ('lena', 4), ('maja', 5)) AS n (name, n);
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT p.id, p.institution_id, 'https://issuer.test', 'sub-' || p.name, p.name || '@fak-a.example'
  FROM person p WHERE p.name IN ('ivo', 'jana', 'karlo', 'lena', 'maja');
INSERT INTO tok SELECT p.name, repeat(chr(96 + row_number() OVER (ORDER BY p.id)::integer), 43)
  FROM person p WHERE p.name IN ('ivo', 'jana', 'karlo', 'lena', 'maja');
INSERT INTO ref SELECT p.name, p.id::text FROM person p WHERE p.name IN ('ivo', 'jana', 'karlo', 'lena', 'maja');
INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
SELECT sha256(convert_to(t.token, 'UTF8')), p.id, p.institution_id, now() + interval '1 hour'
  FROM person p JOIN tok t USING (name) WHERE p.name IN ('ivo', 'jana', 'karlo', 'lena', 'maja');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), p.id, 'student'
  FROM person p WHERE p.name IN ('boris', 'ivo', 'jana', 'karlo', 'lena', 'maja');
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić'), ('boris', 'Boris', 'Anić'),
               ('ivo', 'Ivo', 'Kovač'), ('jana', 'Jana', 'Lukić'), ('karlo', 'Karlo', 'Marić'),
               ('lena', 'Lena', 'Novak'), ('maja', 'Maja', 'Opačak')) AS n (who, given, family);

-- 'ok' or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.code(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
-- The refusal with its message ('ZD409: already_allocated').
CREATE FUNCTION pg_temp.msg(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN r ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
-- The assignment of the course round, as rubric json.
CREATE FUNCTION pg_temp.rubrics(p_n integer) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('key', 'r' || g, 'label', 'Rubrika ' || g))::text FROM generate_series(1, p_n) g
$$;
-- Set the round of Z1: k reviews, two rubrics, open since an hour, due in a day.
CREATE FUNCTION pg_temp.set_round(p_actor text, p_k integer, p_rubrics text DEFAULT NULL,
                                  p_assignment text DEFAULT '{z1}') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.msg(p_actor, format(
    'SELECT 1 FROM app.set_peer_review_round(%s, now() - interval ''1 hour'', now() + interval ''1 day'', %s, %L::jsonb)',
    p_assignment, p_k, coalesce(p_rubrics, pg_temp.rubrics(2))))
$$;
-- The task ids of a reviewer (owner's reading), in the order of the ids.
CREATE FUNCTION pg_temp.task(p_reviewer text, p_n integer DEFAULT 1) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM institution.peer_review_allocation WHERE reviewer_id = pg_temp.id(p_reviewer)
   ORDER BY id LIMIT 1 OFFSET p_n - 1
$$;
-- Who wrote the work of a task (owner's reading).
CREATE FUNCTION pg_temp.author_of(p_task uuid) RETURNS text LANGUAGE sql AS $$
  SELECT p.name FROM institution.peer_review_allocation a JOIN person p ON p.id = a.author_id WHERE a.id = p_task
$$;
-- The whole result of the work of a task, as json (to look for anything that must not be in it).
CREATE FUNCTION pg_temp.work_json(p_actor text, p_task uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.ord)::text, '[]') FROM app.peer_review_work(%L) w $q$, p_task))
$$;
-- The blocks of the work of a task as one line.
CREATE FUNCTION pg_temp.work_blocks(p_actor text, p_task uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(w.kind || ':' || w.body, '|' ORDER BY w.ord) FROM app.peer_review_work(%L) w $q$, p_task))
$$;
CREATE FUNCTION pg_temp.review(p_actor text, p_task uuid, p_by_rubric text, p_general text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.msg(p_actor, format('SELECT 1 FROM app.add_peer_review(%L, %L::jsonb, %L)', p_task, p_by_rubric, p_general))
$$;
CREATE FUNCTION pg_temp.good_review(p_n integer DEFAULT 2) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('key', 'r' || g, 'text', 'Tekst recenzije ' || g))::text FROM generate_series(1, p_n) g
$$;
CREATE FUNCTION pg_temp.round_line(p_actor text, p_assignment text DEFAULT '{z1}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT concat_ws('|', state, submitted_works, min_submissions, reviews_per_student,
                                                          allocated_at IS NOT NULL) FROM app.peer_review_round(%s) $q$, p_assignment))
$$;
CREATE FUNCTION pg_temp.tasks_line(p_actor text, p_assignment text DEFAULT '{z1}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT string_agg(concat_ws(' ', round_state, task_state), ' / ' ORDER BY task_state)
                                          FROM app.peer_review_tasks(%s) $q$, p_assignment))
$$;
CREATE FUNCTION pg_temp.received_json(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.submitted_at, r.review_id)::text, '[]')
                                    FROM app.peer_reviews_received({z1}) r $q$)
$$;

-- The words of a work are not the name of its author (what an author writes about themselves is theirs).
CREATE FUNCTION pg_temp.lbl(p_tag text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'T' || substr(md5(p_tag), 1, 6) $$;
-- An invented work: heading, a paragraph with a link and a citation, a bullet
-- item, a quote, a box, a code block with a caption, a table and a formula, an
-- empty paragraph; the cover, the sources, an attribute on every block and a
-- signature carry markers.
CREATE FUNCTION pg_temp.doc(p_tag text) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'schemaVersion', 4,
    'cover', jsonb_build_object('study', 'COVERMARK-' || p_tag, 'place', 'Zagreb', 'date', 'studeni 2026.'),
    'signature', 'SIGNMARK-' || p_tag,
    'sources', jsonb_build_array(jsonb_build_object('id', 'SRC-' || p_tag, 'title', 'SRCMARK-' || p_tag)),
    'nodes', jsonb_build_array(
      jsonb_build_object('type', 'heading', 'id', gen_random_uuid(), 'level', 1, 'author', 'ATTRMARK-' || p_tag,
        'children', jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'Naslov ' || pg_temp.lbl(p_tag), 'marks', '[]'::jsonb))),
      jsonb_build_object('type', 'paragraph', 'id', gen_random_uuid(), 'author', 'ATTRMARK-' || p_tag,
        'children', jsonb_build_array(
          jsonb_build_object('type', 'text', 'text', 'Prvi ', 'marks', '[]'::jsonb),
          jsonb_build_object('type', 'text', 'text', 'odlomak',
            'marks', jsonb_build_array(jsonb_build_object('type', 'link', 'href', 'https://example.invalid/HREFMARK-' || p_tag))),
          jsonb_build_object('type', 'citation', 'sourceId', 'SRC-' || p_tag),
          jsonb_build_object('type', 'text', 'text', ' kraj', 'marks', '[]'::jsonb))),
      jsonb_build_object('type', 'bulletItem', 'id', gen_random_uuid(),
        'children', jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'Stavka ' || pg_temp.lbl(p_tag), 'marks', '[]'::jsonb))),
      jsonb_build_object('type', 'quote', 'id', gen_random_uuid(),
        'children', jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'Navod ' || pg_temp.lbl(p_tag), 'marks', '[]'::jsonb))),
      jsonb_build_object('type', 'box', 'id', gen_random_uuid(), 'kind', 'remark', 'children', jsonb_build_array(
        jsonb_build_object('type', 'paragraph', 'id', gen_random_uuid(),
          'children', jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'U okviru ' || pg_temp.lbl(p_tag), 'marks', '[]'::jsonb))))),
      jsonb_build_object('type', 'codeBlock', 'id', gen_random_uuid(), 'caption', 'CAPTIONMARK-' || p_tag,
        'children', jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'x = 1', 'marks', '[]'::jsonb))),
      jsonb_build_object('type', 'table', 'id', gen_random_uuid(), 'title', 'TABLEMARK-' || p_tag),
      jsonb_build_object('type', 'formula', 'id', gen_random_uuid(), 'tex', 'FORMULAMARK-' || p_tag),
      jsonb_build_object('type', 'paragraph', 'id', gen_random_uuid(), 'children', '[]'::jsonb)
    ))::text
$$;
-- What a reviewer must read of the work of p_tag.
CREATE FUNCTION pg_temp.expected(p_tag text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT format('heading:Naslov %1$s|paragraph:Prvi odlomak kraj|list_item:Stavka %1$s|quote:Navod %1$s|'
                'paragraph:U okviru %1$s|paragraph:x = 1', pg_temp.lbl(p_tag))
$$;

-- Submit the works of the given students (written by the evidence owner, as the submission is in the real flow).
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
CREATE TEMP TABLE works (who text PRIMARY KEY, body text NOT NULL, hash text NOT NULL, req uuid NOT NULL DEFAULT gen_random_uuid());
GRANT SELECT ON works TO PUBLIC;
CREATE FUNCTION pg_temp.submit(p_names text[]) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO works (who, body, hash) SELECT n, pg_temp.doc(n), '' FROM unnest(p_names) n;
  UPDATE works SET hash = encode(sha256(convert_to(body, 'UTF8')), 'hex') WHERE who = ANY (p_names);
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  SELECT 'project-pr-' || w.who, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(w.who)
    FROM works w WHERE w.who = ANY (p_names);
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  SELECT 'doc-pr-' || w.who, pg_temp.id('fak_a'), 'project-pr-' || w.who, pg_temp.id(w.who),
         encode(sha256(convert_to('rev0-' || w.who, 'UTF8')), 'hex')
    FROM works w WHERE w.who = ANY (p_names);
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
  SELECT 'doc-pr-' || w.who, pg_temp.id('fak_a'), 0, NULL, pg_temp.id(w.who),
         encode(sha256(convert_to('rev0-' || w.who, 'UTF8')), 'hex')
    FROM works w WHERE w.who = ANY (p_names)
  UNION ALL
  SELECT 'doc-pr-' || w.who, pg_temp.id('fak_a'), 1, 0, pg_temp.id(w.who), w.hash
    FROM works w WHERE w.who = ANY (p_names);
  INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
  SELECT 'doc-pr-' || w.who, pg_temp.id('fak_a'), 1, w.body FROM works w WHERE w.who = ANY (p_names);
  INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
                                           principal_id, revision, content_hash, requested_at)
  SELECT w.req, pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-pr-' || w.who, 'doc-pr-' || w.who,
         pg_temp.id(w.who), 1, w.hash, now() - interval '1 hour'
    FROM works w WHERE w.who = ANY (p_names);
  INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                   revision, artifact_hash, requested_at, due_at, recorded_at)
  SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
         q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
    FROM evidence.submission_request q WHERE q.id IN (SELECT w.req FROM works w WHERE w.who = ANY (p_names));
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
END
$$;
