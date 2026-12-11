-- PIL-KORISTENJE-SRV (owner decision 11. 12. 2026.): the administrator's usage
-- numbers of the pilot. Only counts per day and role and per step of the two
-- main flows, never an identifier; a count from 1 to 4 is NULL, a shown count
-- is rounded down to a multiple of five; the numbers end at the cutoff; only
-- a confirmed administrator reads them, and only for the own institution.
-- Every account, work and text is invented; the evidence rows are written
-- with foreign keys off (session_replication_role), so only the counted
-- columns matter. Personas of institution.inc.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- 1. Privileges: the application calls only the two reads; the evidence part
-- is for the identity owner, the helpers for nobody but their owner.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig), f || ': definer with an empty path')
  FROM unnest(ARRAY['app.institution_usage_active()', 'app.institution_usage_flows()',
                    'app.usage_evidence_works(timestamptz)']) f
  JOIN pg_proc p ON p.oid = to_regprocedure(f);
SELECT ok(NOT p.prosecdef AND 'search_path=""' = ANY(p.proconfig), f || ': invoker with an empty path')
  FROM unnest(ARRAY['identity.usage_blur(bigint)', 'identity.usage_account_role(uuid)',
                    'identity.usage_active_at(timestamptz)', 'identity.usage_flows_at(timestamptz)']) f
  JOIN pg_proc p ON p.oid = to_regprocedure(f);
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
           UNION ALL SELECT 'public') r
     CROSS JOIN unnest(ARRAY['app.institution_usage_active()', 'app.institution_usage_flows()',
                             'app.usage_evidence_works(timestamptz)', 'identity.usage_blur(bigint)',
                             'identity.usage_account_role(uuid)', 'identity.usage_active_at(timestamptz)',
                             'identity.usage_flows_at(timestamptz)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
       AND (SELECT proowner FROM pg_proc WHERE oid = to_regprocedure(f)) <> to_regrole(r.rolname) $$,
  ARRAY['ductus_app app.institution_usage_active()', 'ductus_app app.institution_usage_flows()',
        'ductus_identity app.usage_evidence_works(timestamptz)'],
  'only ductus_app calls the two reads, only the identity owner the evidence part'
);
SELECT is(
  (SELECT string_agg(p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner), ', ' ORDER BY p.oid::regprocedure::text)
     FROM pg_proc p WHERE p.oid IN ('app.institution_usage_active()'::regprocedure, 'app.institution_usage_flows()'::regprocedure,
                                    'app.usage_evidence_works(timestamptz)'::regprocedure)),
  'app.institution_usage_active() ductus_identity, app.institution_usage_flows() ductus_identity, '
  'app.usage_evidence_works(timestamp with time zone) ductus_evidence',
  'the reads belong to the identity owner, the evidence part to the evidence owner');
SELECT is(
  ARRAY(SELECT unnest(p.proargnames) FROM pg_proc p WHERE p.oid = 'app.institution_usage_active()'::regprocedure),
  ARRAY['as_of', 'day', 'role', 'users'], 'the active read holds no identifier and no text');
SELECT is(
  ARRAY(SELECT unnest(p.proargnames) FROM pg_proc p WHERE p.oid = 'app.institution_usage_flows()'::regprocedure),
  ARRAY['as_of', 'flow', 'step_no', 'step', 'reached', 'stopped_after'], 'the flow read holds no identifier and no text');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.usage_evidence_works(now()) $$),
  '42501: permission denied for function usage_evidence_works', 'the web role has no evidence rows');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.usage_flows_at(now()) $$),
  '42501: permission denied for function usage_flows_at', 'the web role sets no cutoff');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.usage_active_at(now()) $$),
  '42501: permission denied for function usage_active_at', 'nor for the active accounts');

-- 2. The rounding: 0 stays, 1 to 4 is hidden, the rest goes down to five.
SELECT is(ARRAY(SELECT identity.usage_blur(n) FROM unnest(ARRAY[0, 1, 4, 5, 9, 10, 14, 23]::bigint[]) n),
  ARRAY[0, NULL, NULL, 5, 5, 10, 10, 20]::integer[], 'blur: 0 stays, 1 to 4 hidden, rest rounded down to five');

-- 3. Who reads: a confirmed administrator, for the own institution only.
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.institution_usage_active()'), c.result,
  format('%s reads the active accounts: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '168'), ('lea', '168'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'),
  ('ana', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.institution_usage_flows()'), c.result,
  format('%s reads the flows: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '8'), ('lea', '8'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', count(DISTINCT as_of), bool_and(as_of = date_trunc('day', statement_timestamp(), 'Europe/Zagreb')),
                                        count(DISTINCT day), min(day) = (date_trunc('day', statement_timestamp(), 'Europe/Zagreb') AT TIME ZONE 'Europe/Zagreb')::date - 28,
                                        max(day) = (date_trunc('day', statement_timestamp(), 'Europe/Zagreb') AT TIME ZONE 'Europe/Zagreb')::date - 1)
                                 FROM app.institution_usage_active() $$),
  '1 t 28 t t', 'the active read ends at the start of today in Zagreb and covers the 28 days before');

-- 4. The role is the one of the live view of sessions, for every account.
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text'), 'true', 'Boris becomes a network engineer');
INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('vesna'), pg_temp.id('ana'), 'master_thesis', pg_temp.id('iva'));
DELETE FROM identity.student_affiliation WHERE user_id = pg_temp.id('dora');
SELECT is_empty(
  $$ SELECT l.user_id FROM identity.live_session_rows(true) l
      WHERE identity.usage_account_role(l.user_id) IS DISTINCT FROM l.role $$,
  'usage_account_role gives every account the role of the live view of sessions');
SELECT is((SELECT string_agg(p.name || ' ' || identity.usage_account_role(p.id), ',' ORDER BY p.name)
             FROM person p),
  'ana student,boris network_engineer,dora none,iva institution_admin,lea institution_admin,marko teacher,'
  'nina student,petra teacher,tomo student,vesna mentor',
  'one role per account, in the order of the live view');

-- Invented students of fak-a, made before the cutoff: sim 1 to 30.
CREATE FUNCTION pg_temp.sim(p_n int) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$ SELECT ('00000000-0000-4000-8000-0000000002' || lpad(p_n::text, 2, '0'))::uuid $$;
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id, created_at)
SELECT pg_temp.sim(n), pg_temp.id('fak_a'), 'https://issuer.test', 'sub-sim-' || n, 'sim-' || n || '@fak-a.example',
       timestamptz '2026-02-01 08:00:00+01'
  FROM generate_series(1, 30) n;
INSERT INTO identity.student_affiliation (user_id, institution_id)
SELECT pg_temp.sim(n), pg_temp.id('fak_a') FROM generate_series(1, 30) n;

-- The cutoff of the tests: the start of 10 March 2026 in Zagreb.
CREATE FUNCTION pg_temp.cut() RETURNS timestamptz
LANGUAGE sql IMMUTABLE AS $$ SELECT timestamptz '2026-03-10 00:00:00+01' $$;

-- 5. Active accounts. A session of each of sim 1..7 on 9 March, of sim 8..10
-- on 8 March, of sim 11..15 from 5 March 23:30 to 6 March 00:30, one of sim
-- 16 on 9 February (outside the window) and of sim 17 after the cutoff.
-- Vesna (mentor) and Marko (teacher) on 9 March, and sim 1 twice that day.
CREATE FUNCTION pg_temp.sess(p_user uuid, p_from timestamptz, p_to timestamptz) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO identity.session (token_hash, user_id, institution_id, created_at, last_seen_at, expires_at)
  VALUES (sha256(convert_to(gen_random_uuid()::text, 'UTF8')), p_user, pg_temp.id('fak_a'), p_from, p_to,
          p_from + interval '12 hours')
$$;
SELECT pg_temp.sess(pg_temp.sim(n), timestamptz '2026-03-09 10:00:00+01', timestamptz '2026-03-09 11:00:00+01')
  FROM generate_series(1, 7) n;
SELECT pg_temp.sess(pg_temp.sim(1), timestamptz '2026-03-09 15:00:00+01', timestamptz '2026-03-09 15:10:00+01');
SELECT pg_temp.sess(pg_temp.sim(n), timestamptz '2026-03-08 10:00:00+01', timestamptz '2026-03-08 10:30:00+01')
  FROM generate_series(8, 10) n;
SELECT pg_temp.sess(pg_temp.sim(n), timestamptz '2026-03-05 23:30:00+01', timestamptz '2026-03-06 00:30:00+01')
  FROM generate_series(11, 15) n;
SELECT pg_temp.sess(pg_temp.sim(16), timestamptz '2026-02-09 10:00:00+01', timestamptz '2026-02-09 10:30:00+01');
SELECT pg_temp.sess(pg_temp.sim(17), timestamptz '2026-03-10 00:10:00+01', timestamptz '2026-03-10 00:20:00+01');
SELECT pg_temp.sess(pg_temp.id(n), timestamptz '2026-03-09 09:00:00+01', timestamptz '2026-03-09 09:30:00+01')
  FROM unnest(ARRAY['vesna', 'marko']) n;

-- The helpers take no institution: the owner calls them with the session of
-- an administrator of fak-a (Iva) or fak-b (Lea), whose institution they read.
CREATE FUNCTION pg_temp.active(p_actor text, p_before timestamptz) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', p_actor, format($q$
    SELECT string_agg(to_char(day, 'MM-DD') || ' ' || role || ' ' || coalesce(users::text, '-'), ', ' ORDER BY day, role)
      FROM identity.usage_active_at(%L) WHERE users IS DISTINCT FROM 0 $q$, p_before))
$$;
SELECT is(pg_temp.ask_as('ductus_identity', 'iva',
    $$ SELECT concat_ws(' ', count(*), min(day), max(day)) FROM identity.usage_active_at('2026-03-10 00:00:00+01') $$),
  '168 2026-02-10 2026-03-09', 'every day of the 28 Zagreb days before the cutoff and every role once');
SELECT is(pg_temp.active('anon', pg_temp.cut()), NULL, 'without a session the helper has no institution and counts nobody');
SELECT is(pg_temp.active('iva', pg_temp.cut()),
  '03-05 student 5, 03-06 student 5, 03-08 student -, 03-09 mentor -, 03-09 student 5, 03-09 teacher -',
  'seven students (one twice) shown as five, three hidden, a session over midnight counts on both days, '
  'the mentor and the teacher alone are hidden, outside the window and after the cutoff nothing');
SELECT is(pg_temp.active('iva', timestamptz '2026-03-09 00:00:00+01'),
  '02-09 student -, 03-05 student 5, 03-06 student 5, 03-08 student -',
  'a cutoff a day earlier moves the window: 9 March out, 9 February in');
SELECT is(pg_temp.active('lea', pg_temp.cut()), NULL, 'nothing of fak-a is counted for fak-b');

-- 6. The flows. sim 1..18 started a work on z1 (18), sim 1..12 wrote after
-- the first revision (12), sim 13 only after the cutoff, sim 14 only through
-- a revision by Vesna; sim 1..6 submitted and so did sim 15, who never wrote.
SET LOCAL session_replication_role = replica;
CREATE FUNCTION pg_temp.work(p_n int, p_rev_by uuid, p_rev_at timestamptz, p_submitted boolean) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_fak uuid := pg_temp.id('fak_a');
  v_who uuid := pg_temp.sim(p_n);
  v_at timestamptz := timestamptz '2026-03-01 10:00:00+01';
BEGIN
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id, created_at)
  VALUES ('p-sim-' || p_n, v_fak, pg_temp.id('z1'), v_who, v_at);
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES ('d-sim-' || p_n, v_fak, 'p-sim-' || p_n, v_who, repeat('a', 64));
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash, created_at)
  VALUES ('d-sim-' || p_n, v_fak, 0, v_who, repeat('a', 64), v_at);
  IF p_rev_by IS NOT NULL THEN
    INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id,
      content_hash, created_at)
    VALUES ('d-sim-' || p_n, v_fak, 1, 0, p_rev_by, repeat('b', 64), p_rev_at);
  END IF;
  IF p_submitted THEN
    INSERT INTO evidence.submission (id, submission_request_id, institution_id, principal_id, assignment_id,
      assignment_version, revision, artifact_hash, requested_at, due_at, recorded_at)
    VALUES (gen_random_uuid(), gen_random_uuid(), v_fak, v_who, pg_temp.id('z1'), 1, 1, repeat('b', 64),
      v_at + interval '1 day', v_at + interval '5 days', v_at + interval '1 day');
  END IF;
END
$$;
SELECT pg_temp.work(n, pg_temp.sim(n), timestamptz '2026-03-02 10:00:00+01', n <= 6) FROM generate_series(1, 12) n;
SELECT pg_temp.work(13, pg_temp.sim(13), timestamptz '2026-03-11 10:00:00+01', false);
SELECT pg_temp.work(14, pg_temp.id('vesna'), timestamptz '2026-03-02 10:00:00+01', false);
SELECT pg_temp.work(15, NULL, NULL, true);
SELECT pg_temp.work(n, NULL, NULL, false) FROM generate_series(16, 18) n;
-- A work of fak-b that must never count for fak-a.
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id, created_at)
VALUES ('p-tomo', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'), timestamptz '2026-03-01 10:00:00+01');

-- The teacher's steps on the seven submitted works (sim 1..6 and 15):
-- reviewed: sim 1..3 opened (access log), sim 4..5 and 15 marked reviewed;
-- feedback: sim 1..2 a published comment, sim 3 a revision request, sim 4 a
-- published assessment, sim 5 only a draft comment and a student's comment,
-- sim 15 a published comment; graded: sim 1..4, and sim 5, who had no
-- feedback (so it stops before the grade).
INSERT INTO audit.access_log (institution_id, document_id, assignment_id, owner_id, reader_id, reader_role, surface, opened_at)
SELECT pg_temp.id('fak_a'), 'd-sim-' || n, pg_temp.id('z1'), pg_temp.sim(n), pg_temp.id('vesna'), 'teacher', 'live_view',
       timestamptz '2026-03-03 10:00:00+01'
  FROM generate_series(1, 3) n;
-- sim 6 is opened only by a peer reviewer (sim 7): no teacher's review.
INSERT INTO audit.access_log (institution_id, document_id, assignment_id, owner_id, reader_id, reader_role, surface, opened_at)
VALUES (pg_temp.id('fak_a'), 'd-sim-6', pg_temp.id('z1'), pg_temp.sim(6), pg_temp.sim(7), 'peer_reviewer', 'submitted_text',
        timestamptz '2026-03-03 10:00:00+01');
INSERT INTO collaboration.work_review (institution_id, document_id, teacher_id, assignment_id, owner_id, reviewed_revision, reviewed_at)
SELECT pg_temp.id('fak_a'), 'd-sim-' || n, pg_temp.id('vesna'), pg_temp.id('z1'), pg_temp.sim(n), 1,
       timestamptz '2026-03-03 10:00:00+01'
  FROM unnest(ARRAY[4, 5, 15]) n;
INSERT INTO collaboration.comment_thread (id, institution_id, document_id, assignment_id, owner_id, anchor, created_by)
SELECT ('00000000-0000-4000-8000-0000000003' || lpad(n::text, 2, '0'))::uuid, pg_temp.id('fak_a'), 'd-sim-' || n,
       pg_temp.id('z1'), pg_temp.sim(n),
       '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}',
       pg_temp.id('vesna')
  FROM unnest(ARRAY[1, 2, 5, 15]) n;
INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body, created_at, published_at)
SELECT ('00000000-0000-4000-8000-0000000003' || lpad(c.n::text, 2, '0'))::uuid, pg_temp.id('fak_a'), c.pos,
       CASE c.role WHEN 'teacher' THEN pg_temp.id('vesna') ELSE pg_temp.sim(c.n) END, c.role, 'Izmišljeni komentar.',
       timestamptz '2026-03-04 10:00:00+01', c.published
  FROM (VALUES (1, 1, 'teacher', timestamptz '2026-03-04 10:00:00+01'), (2, 1, 'teacher', timestamptz '2026-03-04 10:00:00+01'),
               (5, 1, 'teacher', NULL), (5, 2, 'student', timestamptz '2026-03-04 11:00:00+01'),
               (15, 1, 'teacher', timestamptz '2026-03-04 10:00:00+01')) AS c (n, pos, role, published);
INSERT INTO collaboration.revision_request (institution_id, assignment_id, owner_id, document_id, anchor, state, version, row_seq, created_by, created_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.sim(3), 'd-sim-3',
        '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}',
        'open', 1, 9007199254740900, pg_temp.id('vesna'), timestamptz '2026-03-04 10:00:00+01');
INSERT INTO collaboration.assessment_publication (institution_id, document_id, assignment_id, owner_id, author_id, rubric_version,
  selected_levels, feedback, published_at)
VALUES (pg_temp.id('fak_a'), 'd-sim-4', pg_temp.id('z1'), pg_temp.sim(4), pg_temp.id('vesna'), 0, '[]', 'Izmišljena povratna informacija.',
        timestamptz '2026-03-04 10:00:00+01');
INSERT INTO collaboration.work_grade (institution_id, document_id, assignment_id, owner_id, author_id, grade, published, recorded_at)
SELECT pg_temp.id('fak_a'), 'd-sim-' || n, pg_temp.id('z1'), pg_temp.sim(n), pg_temp.id('vesna'), '5', false,
       timestamptz '2026-03-05 10:00:00+01'
  FROM generate_series(1, 5) n;
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.flows(p_actor text, p_before timestamptz) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', p_actor, format($q$
    SELECT string_agg(flow || ' ' || step || ' ' || coalesce(reached::text, '-') || ' ' || coalesce(stopped_after::text, '-'),
                      ', ' ORDER BY flow, step_no)
      FROM identity.usage_flows_at(%L) $q$, p_before))
$$;
-- Students of fak-a before the cutoff: sim 1..30 (the personas came later).
-- 30 signed in; 18 opened (12 stopped: 10); 12 wrote (6 stopped: 5); 6 of
-- them submitted (6 stopped: 5; sim 15 submitted without writing).
-- Submitted works: 7 (shown 5, sim 6 opened only by a peer reviewer: 1
-- stopped, hidden);
-- reviewed 6 (5); feedback 5 (sim 1..4 and 15; sim 5 stopped: hidden);
-- graded 4 of them (hidden; sim 15 stopped: hidden).
SELECT is(pg_temp.flows('iva', pg_temp.cut()),
  'student signed_in 30 10, student opened_assignment 15 5, student writing 10 5, student submitted 5 -, '
  'teacher submitted 5 -, teacher reviewed 5 -, teacher feedback 5 -, teacher graded - -',
  'each step counts only those who reached every step before it; small groups hidden, the rest rounded down');
SELECT is(pg_temp.flows('iva', timestamptz '2026-03-01 00:00:00+01'),
  'student signed_in 30 30, student opened_assignment 0 0, student writing 0 0, student submitted 0 -, '
  'teacher submitted 0 0, teacher reviewed 0 0, teacher feedback 0 0, teacher graded 0 -',
  'an earlier cutoff leaves out every later work, review, comment and grade');
SELECT is(pg_temp.flows('lea', pg_temp.cut()),
  'student signed_in 0 0, student opened_assignment 0 0, student writing 0 0, student submitted 0 -, '
  'teacher submitted 0 0, teacher reviewed 0 0, teacher feedback 0 0, teacher graded 0 -',
  'fak-b counts nothing of fak-a: its one student signed in after the cutoff');
SELECT is(pg_temp.flows('lea', now() + interval '1 day'),
  'student signed_in - 0, student opened_assignment - -, student writing 0 0, student submitted 0 -, '
  'teacher submitted 0 0, teacher reviewed 0 0, teacher feedback 0 0, teacher graded 0 -',
  'fak-b tomorrow: its one student and one work are hidden, nothing of fak-a is added');

-- 7. Cross-tenant through the application: Lea (fak-b) never sees fak-a's
-- numbers, Iva sees them. The reads end at the start of today: the personas'
-- accounts and sessions are of today and do not count yet, sim 13's late
-- revision does (still ten writers).
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(step || ' ' || coalesce(reached::text, '-'), ', ' ORDER BY flow, step_no)
                                 FROM app.institution_usage_flows() $$),
  'signed_in 0, opened_assignment 0, writing 0, submitted 0, submitted 0, reviewed 0, feedback 0, graded 0',
  'Lea reads only fak-b');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(step || ' ' || coalesce(reached::text, '-'), ', ' ORDER BY flow, step_no)
                                 FROM app.institution_usage_flows() $$),
  'signed_in 30, opened_assignment 15, writing 10, submitted 5, submitted 5, reviewed 5, feedback 5, graded -',
  'Iva reads fak-a');
SELECT is(pg_temp.ask('lea', $$ SELECT coalesce(sum(users), 0)::text FROM app.institution_usage_active() $$), '0',
  'Lea counts no active account of fak-a');

SELECT * FROM finish();
ROLLBACK;
