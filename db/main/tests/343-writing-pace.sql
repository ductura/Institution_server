-- SRV-TEMPO-PISANJA-RUTA (migration 20261222230000): the read behind the
-- student's writing pace (institution.student_writing_pace over
-- app.student_own_work_pace_points). Without the migration every call below
-- fails (no such function).
-- Personas of institution.inc and evidence-acceptance.inc, all invented: Ana
-- has doc-a on Z1 of K1 (Vesna teaches K1); Dora, also of K1, has no work;
-- Tomo has doc-b on Z3 of K3 at fak-b; Boris is in no course.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Today's Europe/Zagreb day, as the function computes it.
CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'Europe/Zagreb')::date
$$;
-- Noon in Zagreb p_days days before today.
CREATE FUNCTION pg_temp.at(p_days integer) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT ((pg_temp.today() - p_days) + time '12:00') AT TIME ZONE 'Europe/Zagreb'
$$;
-- The row the actor reads for an assignment, as one line; '-' for none.
CREATE FUNCTION pg_temp.pace(p_actor text, p_assignment text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format($q$
    SELECT concat_ws('|', w.document_kind, coalesce(w.word_min::text, '-'), coalesce(w.word_max::text, '-'),
             (w.today = (now() AT TIME ZONE 'Europe/Zagreb')::date)::text,
             (w.today - w.history_from)::text, coalesce(w.document_id, '-'),
             coalesce((SELECT string_agg((w.today - d)::text, ',' ORDER BY o) FROM unnest(w.point_days) WITH ORDINALITY u (d, o)), ''),
             array_to_string(w.point_revisions, ','),
             cardinality(w.point_hashes)::text)
      FROM institution.student_writing_pace(%1$L) w $q$, p_assignment)), '-')
$$;

-- Ana's later versions of doc-a, as the evidence role writes them: two 35 days
-- ago (before the 30-day window), two two days ago, two today. Revision 5 has
-- no kept checkpoint, so it is never a point.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash, created_at)
SELECT 'doc-a', pg_temp.id('fak_a'), r.n, r.n - 1, pg_temp.id('ana'), pg_temp.sha('Izmisljena verzija ' || r.n), pg_temp.at(r.ago)
  FROM (VALUES (1, 35), (2, 35), (3, 2), (4, 2), (5, 0), (6, 0)) AS r (n, ago);
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
SELECT 'doc-a', pg_temp.id('fak_a'), r.n, 'Izmisljena verzija ' || r.n, pg_temp.sha('Izmisljena verzija ' || r.n), pg_temp.at(r.ago)
  FROM (VALUES (1, 35), (2, 35), (3, 2), (4, 2), (6, 0)) AS r (n, ago);
UPDATE evidence.document SET current_revision = 6, current_content_hash = pg_temp.sha('Izmisljena verzija 6')
 WHERE id = 'doc-a';
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;

-- 1. Ana reads Z1 with her own work: the last kept version before the window
-- and the last of each day in it, in day order.
SELECT is(pg_temp.pace('ana', pg_temp.id('z1')::text), 'text|-|-|true|29|doc-a|35,2,0|2,4,6|3',
          'Ana reads Z1: no range, her deadline, today, 30 days, doc-a at revisions 2 (before), 4 and 6');
SELECT is(pg_temp.pace('dora', pg_temp.id('z1')::text), 'text|-|-|true|29|-|||0',
          'Dora of the same course reads Z1 with no work and no point: never Ana''s doc-a');
SELECT is(pg_temp.pace('tomo', pg_temp.id('z3')::text), 'text|-|-|true|29|-|||0',
          'Tomo reads his Z3: revision 0 of doc-b has no kept checkpoint, so no point');

SELECT is(pg_temp.ask('ana', $$ SELECT due_at::text FROM institution.student_writing_pace({z1}) $$),
          institution.effective_due_at(pg_temp.id('z1'), pg_temp.id('ana'))::text,
          'the deadline is Ana''s effective one');

-- 2. Everyone without an open student membership of the course reads no row.
SELECT is(pg_temp.pace('vesna', pg_temp.id('z1')::text), '-', 'Vesna teaches K1 and is no student: no row');
SELECT is(pg_temp.pace('tomo', pg_temp.id('z1')::text), '-', 'Tomo of fak-b reads nothing of Z1');
SELECT is(pg_temp.pace('boris', pg_temp.id('z1')::text), '-', 'Boris in no course reads nothing');
SELECT is(pg_temp.pace('ana', pg_temp.id('z2')::text), '-', 'Ana is not in K2: no row for Z2');
SELECT is(pg_temp.pace('ana', '00000000-0000-4000-8000-00000000ffff'), '-', 'an unknown assignment is no row');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.student_writing_pace(NULL) $$), '0',
          'a null assignment is no row');
SELECT is(pg_temp.ask('anon', $$ SELECT count(*)::text FROM institution.student_writing_pace({z1}) $$),
          'ZD401: not authenticated', 'without a session the read is refused');

-- 3. The points helper is for the pace function only, never the web role.
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM app.student_own_work_pace_points({z1}, current_date - 29, current_date) $$),
          '42501: permission denied for function student_own_work_pace_points',
          'the web role cannot call app.student_own_work_pace_points');
-- As its owner role with Ana's session: only Ana's own document, and nothing for a reversed window.
SELECT is(pg_temp.ask_as('ductus_identity', 'dora', $$ SELECT count(*)::text FROM app.student_own_work_pace_points({z1}, current_date - 400, current_date) $$),
          '0', 'the helper gives Dora nothing of Ana''s work on the same assignment');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ SELECT count(*)::text FROM app.student_own_work_pace_points({z1}, current_date, current_date - 1) $$),
          '0', 'a window that ends before it starts gives nothing');

-- 4. The word range is the current version's.
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, word_min, word_max, created_by
)
SELECT pg_temp.id('z1'), 3, 'Z1', 'Upute za izmišljeni zadatak.', 'essay', now(), now() + interval '30 days',
       'partially_allowed', '{proofreading}', 'extended', true, 1500, 3000, pg_temp.id('vesna');
UPDATE institution.assignment SET current_version = 3 WHERE id = pg_temp.id('z1');
SELECT is(split_part(pg_temp.pace('ana', pg_temp.id('z1')::text), '|', 2) || '|'
          || split_part(pg_temp.pace('ana', pg_temp.id('z1')::text), '|', 3), '1500|3000',
          'Ana reads the range of the current version');

-- 5. A membership that ended is no access.
UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.pace('ana', pg_temp.id('z1')::text), '-', 'Ana out of K1 reads no row');

-- 6. The functions: SECURITY DEFINER, empty search_path, STABLE, one grant each.
SELECT is_empty($$
  SELECT p.oid::regprocedure::text FROM pg_proc p
   WHERE p.oid IN ('institution.student_writing_pace(uuid)'::regprocedure,
                   'app.student_own_work_pace_points(uuid,date,date)'::regprocedure)
     AND (NOT p.prosecdef OR p.provolatile <> 's' OR p.proconfig::text <> '{"search_path=\"\""}') $$,
  'both are STABLE SECURITY DEFINER with an empty search_path');
SELECT bag_eq($$
  SELECT f || ' ' || r FROM unnest(ARRAY['institution.student_writing_pace(uuid)', 'app.student_own_work_pace_points(uuid,date,date)']) AS f
   CROSS JOIN unnest(ARRAY['public', 'ductus_app', 'ductus_identity', 'ductus_evidence', 'ductus_worker', 'ductus_retention', 'ductus_auth']) AS r
   WHERE has_function_privilege(r, f, 'EXECUTE')
     AND r <> (SELECT pg_get_userbyid(p.proowner)::text FROM pg_proc p WHERE p.oid = f::regprocedure) $$,
  $$ VALUES ('institution.student_writing_pace(uuid) ductus_app'), ('app.student_own_work_pace_points(uuid,date,date) ductus_identity') $$,
  'the web role calls the pace function, only its owner role the helper');

SELECT * FROM finish();
ROLLBACK;
