-- SRV-ROK-PRIJEDLOZI (20261221600000_rok_prijedlozi.sql): exam term proposals
-- an administrator loads from a ductura-local-calendar-proposal/1 document and
-- confirms with one click (through add_faculty_exam_term_v2) or rejects. The
-- days and names follow the public 2026/2027 calendar of a faculty (Ductus#2063
-- c.7396684518); every link, hash and person is invented. Personas of
-- institution.inc: Iva administrator of fak-a, Vesna teacher of K1, Ana a
-- student in K1, Boris in no course, Nina with an unconfirmed teacher role;
-- Lea administrator of fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- One term of a load; a null key is left out of the object.
CREATE FUNCTION pg_temp.t(p_name text, p_from text, p_to text, p_kind text, p_granularity text,
                          p_parent_name text, p_parent_from text, p_note text,
                          p_url text DEFAULT 'https://fak-a.example/ispitni-rokovi',
                          p_sha text DEFAULT repeat('a1', 32),
                          p_fetched text DEFAULT '2026-12-01T08:00:00.000Z') RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'name', p_name, 'startsOn', p_from, 'endsOn', p_to, 'kind', p_kind, 'granularity', p_granularity,
    'parentName', p_parent_name, 'parentStartsOn', p_parent_from, 'scopeNote', p_note,
    'sourceUrl', p_url, 'sourceSha256', p_sha, 'fetchedAt', p_fetched))
$$;
CREATE FUNCTION pg_temp.load(p_actor text, p_terms jsonb, p_tool text DEFAULT 'alat-rok-skupljac/1') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$SELECT added || '|' || unchanged || '|' || superseded FROM institution.load_faculty_exam_term_proposals(%L, %L::jsonb)$q$,
    p_tool, p_terms::text))
$$;
CREATE FUNCTION pg_temp.pending(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$SELECT coalesce(string_agg(name || '|' || starts_on || '|' || ends_on, ','
                                 ORDER BY starts_on, granularity = 'written_window', name), 'none')
                                 FROM institution.faculty_exam_term_proposals()$q$)
$$;
-- The id of Iva's pending proposal of a day and name.
CREATE FUNCTION pg_temp.pid(p_name text, p_day text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format(
    'SELECT id::text FROM institution.faculty_exam_term_proposals() WHERE name = %L AND starts_on = %L::date',
    p_name, p_day))
$$;
CREATE FUNCTION pg_temp.confirm(p_actor text, p_id text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.confirm_faculty_exam_term_proposal(%L::uuid)::text', p_id))
$$;
CREATE FUNCTION pg_temp.reject(p_actor text, p_id text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.reject_faculty_exam_term_proposal(%L::uuid)::text', p_id))
$$;
CREATE FUNCTION pg_temp.terms() RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', $q$SELECT coalesce(string_agg(name || '|' || starts_on || '|' || coalesce(ends_on::text, '-') || '|'
                                 || coalesce(kind, '-') || '|' || granularity, ',' ORDER BY starts_on, name), 'none')
                                 FROM institution.faculty_exam_terms_v2()$q$)
$$;

CREATE TEMP TABLE doc AS SELECT jsonb_build_array(
  pg_temp.t('Zimski ispitni rok', '2027-02-01', '2027-02-26', 'regular', 'period', NULL, NULL,
            'Dva termina; cijelo razdoblje iz akademskog kalendara.'),
  pg_temp.t('Zimski ispitni rok – pisani dio, 1. termin', '2027-02-01', '2027-02-05', 'regular', 'written_window',
            'Zimski ispitni rok', '2027-02-01', 'Razdoblje pisanog dijela, ne datum pojedinog kolegija.'),
  pg_temp.t('Zimski ispitni rok – pisani dio, 2. termin', '2027-02-15', '2027-02-19', 'regular', 'written_window',
            'Zimski ispitni rok', '2027-02-01', NULL),
  pg_temp.t('Izvanredni ispitni rok', '2027-04-17', '2027-04-17', 'extraordinary', 'period', NULL, NULL, NULL)
) AS terms;

-- 1. The table: RLS forced, no privilege of the web process, only the owner policy; four definers.
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
            WHERE oid = 'institution.faculty_exam_term_proposal'::regclass), 'RLS is on and forced');
SELECT ok(NOT has_table_privilege('ductus_app', 'institution.faculty_exam_term_proposal', 'SELECT')
          AND NOT has_table_privilege('ductus_app', 'institution.faculty_exam_term_proposal', 'INSERT')
          AND NOT has_table_privilege('ductus_app', 'institution.faculty_exam_term_proposal', 'UPDATE')
          AND NOT has_table_privilege('ductus_app', 'institution.faculty_exam_term_proposal', 'DELETE'),
          'ductus_app has no privilege on the table');
SELECT is(pg_temp.ask('iva', 'SELECT count(*) FROM institution.faculty_exam_term_proposal'),
          '42501: permission denied for table faculty_exam_term_proposal',
          'even the administrator reads the table only through the functions');
SELECT is(
  (SELECT string_agg(p.proname || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE') THEN ' stranger' ELSE '' END,
          ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'institution'::regnamespace
     AND p.proname IN ('load_faculty_exam_term_proposals', 'faculty_exam_term_proposals',
                       'confirm_faculty_exam_term_proposal', 'reject_faculty_exam_term_proposal',
                       'exam_term_proposal_rows', 'is_exam_term_tool', 'guard_exam_term_proposal_change')),
  'confirm_faculty_exam_term_proposal definer app | exam_term_proposal_rows | faculty_exam_term_proposals definer app | guard_exam_term_proposal_change | is_exam_term_tool | load_faculty_exam_term_proposals definer app | reject_faculty_exam_term_proposal definer app',
  'four definers for the web process, the helpers for none, nothing for PUBLIC'
);

-- 2. Without a live session nothing; only a confirmed administrator loads, lists and decides.
SELECT is(pg_temp.load(v.actor, (SELECT terms FROM doc)), 'ZD401: not authenticated', v.actor || ': no load without a session')
  FROM (VALUES ('anon'), ('expired'), ('unknown')) AS v (actor);
SELECT is(pg_temp.pending('anon'), 'ZD401: not authenticated', 'no list without a session');
SELECT is(pg_temp.confirm('anon', gen_random_uuid()::text), 'ZD401: not authenticated', 'no confirmation without a session');
SELECT is(pg_temp.reject('anon', gen_random_uuid()::text), 'ZD401: not authenticated', 'no rejection without a session');
SELECT is(pg_temp.load(v.actor, (SELECT terms FROM doc)), 'ZD403: forbidden', v.actor || ' loads nothing')
  FROM (VALUES ('vesna'), ('ana'), ('boris'), ('nina')) AS v (actor);
SELECT is(pg_temp.pending(v.actor), 'ZD403: forbidden', v.actor || ' lists nothing')
  FROM (VALUES ('vesna'), ('ana'), ('nina')) AS v (actor);

-- 3. Invalid input is ZD422 and writes nothing.
SELECT is(pg_temp.load('iva', v.terms, v.tool), 'ZD422: invalid input', v.what)
  FROM (VALUES
    ('[]'::jsonb, 'alat/1', 'an empty load'),
    ('{}'::jsonb, 'alat/1', 'an object instead of an array'),
    ('[1]'::jsonb, 'alat/1', 'a number instead of a term'),
    ((SELECT terms FROM doc), '', 'an empty tool label'),
    ((SELECT terms FROM doc), 'alat rok', 'a tool label with a space'),
    ((SELECT terms FROM doc), repeat('a', 65), 'a tool label of 65 characters'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-02-30', '2027-03-01', 'regular', 'period', NULL, NULL, NULL)), 'alat/1', 'a day that does not exist'),
    (jsonb_build_array(pg_temp.t('Rok', 'sutra', '2027-03-01', 'regular', 'period', NULL, NULL, NULL)), 'alat/1', 'a day that is no day'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-02', '2027-03-01', 'regular', 'period', NULL, NULL, NULL)), 'alat/1', 'a reversed interval'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-01', 'ordinary', 'period', NULL, NULL, NULL)), 'alat/1', 'an unknown kind'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', NULL, 'regular', 'period', NULL, NULL, NULL)), 'alat/1', 'a term without an end'),
    (jsonb_build_array(pg_temp.t(' Rok', '2027-03-01', '2027-03-01', 'regular', 'period', NULL, NULL, NULL)), 'alat/1', 'a name starting with a space'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-01', 'regular', 'period', NULL, NULL, '')), 'alat/1', 'an empty note'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-01', 'regular', 'period', NULL, NULL, NULL, 'http://fak-a.example/x')), 'alat/1', 'a source that is not https'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-01', 'regular', 'period', NULL, NULL, NULL, 'https://fak-a.example/x', repeat('A1', 32))), 'alat/1', 'an upper-case hash'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-01', 'regular', 'period', NULL, NULL, NULL, 'https://fak-a.example/x', repeat('a', 63))), 'alat/1', 'a hash of 63 characters'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-01', 'regular', 'period', NULL, NULL, NULL, 'https://fak-a.example/x', repeat('a1', 32), '2099-01-01T00:00:00.000Z')), 'alat/1', 'a fetch in the future'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-01', 'regular', 'period', NULL, NULL, NULL, 'https://fak-a.example/x', repeat('a1', 32), 'jučer')), 'alat/1', 'a fetch time that is no time'),
    (jsonb_build_array(pg_temp.t('Pisani dio', '2027-03-01', '2027-03-02', 'regular', 'written_window', 'Rok', '2027-03-01', NULL)), 'alat/1', 'a window without its period in the load'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-05', 'regular', 'period', NULL, NULL, NULL),
                       pg_temp.t('Pisani dio', '2027-03-04', '2027-03-06', 'regular', 'written_window', 'Rok', '2027-03-01', NULL)), 'alat/1', 'a window outside its period'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-05', 'regular', 'period', 'Rok', '2027-03-01', NULL)), 'alat/1', 'a period with a parent'),
    (jsonb_build_array(pg_temp.t('Rok', '2027-03-01', '2027-03-05', 'regular', 'period', NULL, NULL, NULL),
                       pg_temp.t('Rok', '2027-03-01', '2027-03-06', 'regular', 'period', NULL, NULL, NULL)), 'alat/1', 'two terms of the same day and name')
  ) AS v (terms, tool, what);
SELECT is(pg_temp.pending('iva'), 'none', 'nothing invalid was written, not even the valid terms of an invalid load');

-- 4. A load: pending proposals, listed with what the tool said; a second load is idempotent.
SELECT is(pg_temp.load('iva', (SELECT terms FROM doc)), '4|0|0', 'Iva loads four proposals');
SELECT is(pg_temp.pending('iva'),
          'Zimski ispitni rok|2027-02-01|2027-02-26,Zimski ispitni rok – pisani dio, 1. termin|2027-02-01|2027-02-05,'
          || 'Zimski ispitni rok – pisani dio, 2. termin|2027-02-15|2027-02-19,Izvanredni ispitni rok|2027-04-17|2027-04-17',
          'by day, the period before its window');
SELECT is(pg_temp.ask('iva', $q$SELECT tool || '|' || source_sha256 || '|' || to_char(fetched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI')
                               || '|' || coalesce(parent_name, '-') || '|' || coalesce(parent_starts_on::text, '-')
                               FROM institution.faculty_exam_term_proposals() WHERE starts_on = '2027-02-15'$q$),
          'alat-rok-skupljac/1|' || repeat('a1', 32) || '|2026-12-01 08:00|Zimski ispitni rok|2027-02-01',
          'the tool, the hash, the fetch and the period are kept');
SELECT is(pg_temp.load('iva', (SELECT terms FROM doc)), '0|4|0', 'the same load again adds nothing');
SELECT is(pg_temp.terms(), 'none', 'a proposal is never a term by itself');
SELECT is(pg_temp.pending('lea'), 'none', 'Lea sees no proposal of fak-a');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM institution.faculty_exam_term_proposals()'), '0', 'not even counted');

-- 5. A changed source supersedes the pending proposal of its day and name.
SELECT is(pg_temp.load('iva', jsonb_build_array(
            pg_temp.t('Izvanredni ispitni rok', '2027-04-17', '2027-04-17', 'extraordinary', 'period', NULL, NULL, NULL,
                      'https://fak-a.example/ispitni-rokovi', repeat('b2', 32)))), '1|0|1',
          'a new hash of the same term supersedes the old proposal');
SELECT is(pg_temp.ask('iva', $q$SELECT count(*)::text || '|' || min(source_sha256) FROM institution.faculty_exam_term_proposals() WHERE starts_on = '2027-04-17'$q$),
          '1|' || repeat('b2', 32), 'one pending proposal, the new one');
INSERT INTO ref SELECT 'superseded', id::text FROM institution.faculty_exam_term_proposal
 WHERE starts_on = '2027-04-17' AND status = 'superseded';
SELECT is(pg_temp.confirm('iva', (SELECT val FROM ref WHERE name = 'superseded')), 'ZD409: conflict', 'a superseded proposal is never confirmed');
SELECT is(pg_temp.reject('iva', (SELECT val FROM ref WHERE name = 'superseded')), 'ZD409: conflict', 'nor rejected');

-- 6. Another institution's and unknown proposals are the same ZD404.
SELECT is(pg_temp.confirm('lea', pg_temp.pid('Zimski ispitni rok', '2027-02-01')), 'ZD404: not found', 'Lea confirms no proposal of fak-a');
SELECT is(pg_temp.reject('lea', pg_temp.pid('Zimski ispitni rok', '2027-02-01')), 'ZD404: not found', 'nor rejects one');
SELECT is(pg_temp.confirm('iva', gen_random_uuid()::text), 'ZD404: not found', 'an unknown proposal');
SELECT is(pg_temp.reject('iva', gen_random_uuid()::text), 'ZD404: not found', 'an unknown proposal to reject');
SELECT is(pg_temp.confirm(v.actor, pg_temp.pid('Zimski ispitni rok', '2027-02-01')), 'ZD403: forbidden', v.actor || ' confirms nothing')
  FROM (VALUES ('vesna'), ('ana'), ('nina')) AS v (actor);
SELECT is(pg_temp.reject(v.actor, pg_temp.pid('Zimski ispitni rok', '2027-02-01')), 'ZD403: forbidden', v.actor || ' rejects nothing')
  FROM (VALUES ('vesna'), ('ana'), ('nina')) AS v (actor);

-- 7. One click: a window waits for its period; the period becomes a normal v2 term with its trail.
INSERT INTO ref VALUES ('w1', pg_temp.pid('Zimski ispitni rok – pisani dio, 1. termin', '2027-02-01')),
                       ('w2', pg_temp.pid('Zimski ispitni rok – pisani dio, 2. termin', '2027-02-15')),
                       ('winter', pg_temp.pid('Zimski ispitni rok', '2027-02-01'));
SELECT is(pg_temp.confirm('iva', (SELECT val FROM ref WHERE name = 'w1')), 'ZD409: conflict', 'a window before its period is a conflict');
INSERT INTO ref SELECT 'winter_term', pg_temp.confirm('iva', (SELECT val FROM ref WHERE name = 'winter'));
SELECT ok((SELECT val FROM ref WHERE name = 'winter_term') ~ '^[0-9a-f-]{36}$', 'Iva confirms the period');
SELECT is(pg_temp.terms(), 'Zimski ispitni rok|2027-02-01|2027-02-26|regular|period', 'it is a normal v2 term');
SELECT is((SELECT p.name || '|' || coalesce(t.scope_note, '-') || '|' || t.source_url
             FROM institution.faculty_exam_term t JOIN person p ON p.id = t.added_by
            WHERE t.id = (SELECT val FROM ref WHERE name = 'winter_term')::uuid),
          'iva|Dva termina; cijelo razdoblje iz akademskog kalendara.|https://fak-a.example/ispitni-rokovi',
          'added by Iva, with the note and the source of the proposal');
SELECT is((SELECT status || '|' || (decided_by = pg_temp.id('iva'))::text || '|' || (term_id::text = (SELECT val FROM ref WHERE name = 'winter_term'))::text
             FROM institution.faculty_exam_term_proposal WHERE id = (SELECT val FROM ref WHERE name = 'winter')::uuid),
          'confirmed|true|true', 'the proposal keeps who confirmed it and its term');
SELECT is(pg_temp.confirm('iva', (SELECT val FROM ref WHERE name = 'winter')), (SELECT val FROM ref WHERE name = 'winter_term'),
          'confirming again answers the same term (a retry)');
SELECT is(pg_temp.reject('iva', (SELECT val FROM ref WHERE name = 'winter')), 'ZD409: conflict', 'a confirmed proposal is never rejected');
INSERT INTO ref SELECT 'w1_term', pg_temp.confirm('iva', (SELECT val FROM ref WHERE name = 'w1'));
SELECT is(pg_temp.ask('iva', $q$SELECT parent_id::text FROM institution.faculty_exam_terms_v2() WHERE id = {w1_term}::uuid$q$),
          (SELECT val FROM ref WHERE name = 'winter_term'), 'the window is confirmed under its period');
SELECT is(pg_temp.pending('iva'),
          'Zimski ispitni rok – pisani dio, 2. termin|2027-02-15|2027-02-19,Izvanredni ispitni rok|2027-04-17|2027-04-17',
          'decided proposals are no longer listed');

-- 8. Rejection: once, a retry is fine, never confirmed afterwards.
SELECT is(pg_temp.reject('iva', (SELECT val FROM ref WHERE name = 'w2')), '', 'Iva rejects the second window');
SELECT is(pg_temp.reject('iva', (SELECT val FROM ref WHERE name = 'w2')), '', 'rejecting again is a retry');
SELECT is(pg_temp.confirm('iva', (SELECT val FROM ref WHERE name = 'w2')), 'ZD409: conflict', 'a rejected proposal is never confirmed');
SELECT is(pg_temp.load('iva', (SELECT terms FROM doc)), '1|3|1',
          'loading the document again proposes only the term whose source changed since (the extraordinary one)');
SELECT is(pg_temp.pending('iva'), 'Izvanredni ispitni rok|2027-04-17|2027-04-17',
          'the confirmed and the rejected terms are not proposed again');

-- 9. A standing term of the same day and name: the same one is linked, another one is never rewritten.
SELECT ok(pg_temp.ask('iva', $q$SELECT institution.add_faculty_exam_term_v2('Ljetni ispitni rok', '2027-06-23', '2027-07-16', 'regular',
                                  'period', NULL, NULL, 'https://fak-a.example/rucno')::text$q$) ~ '^[0-9a-f-]{36}$',
          'Iva enters the summer term by hand');
SELECT ok(pg_temp.ask('iva', $q$SELECT institution.add_faculty_exam_term_v2('Jesenski ispitni rok', '2027-08-23', '2027-09-03', 'regular',
                                  'period', NULL, NULL, 'https://fak-a.example/rucno')::text$q$) ~ '^[0-9a-f-]{36}$',
          'and an autumn term with another end');
SELECT ok(pg_temp.ask('iva', $q$SELECT institution.add_faculty_exam_term('Proljetni rok', '2027-04-12', 'https://fak-a.example/rucno')::text$q$) ~ '^[0-9a-f-]{36}$',
          'and a v1 term without an end');
SELECT is(pg_temp.load('iva', jsonb_build_array(
            pg_temp.t('Ljetni ispitni rok', '2027-06-23', '2027-07-16', 'regular', 'period', NULL, NULL, 'Dva termina.'),
            pg_temp.t('Jesenski ispitni rok', '2027-08-23', '2027-09-10', 'regular', 'period', NULL, NULL, NULL),
            pg_temp.t('Proljetni rok', '2027-04-12', '2027-04-16', 'regular', 'period', NULL, NULL, NULL),
            pg_temp.t('Lipanjski rok', '2027-06-01', '2027-06-04', 'preterm', 'period', NULL, NULL, NULL))), '4|0|0',
          'the proposals of these terms load');
SELECT is(pg_temp.confirm('iva', pg_temp.pid('Ljetni ispitni rok', '2027-06-23')),
          pg_temp.ask('iva', $q$SELECT id::text FROM institution.faculty_exam_terms_v2() WHERE name = 'Ljetni ispitni rok'$q$),
          'the same term (another note and source) is idempotent: the proposal links the standing term');
SELECT is(pg_temp.ask('iva', $q$SELECT source_url || '|' || coalesce(scope_note, '-') FROM institution.faculty_exam_terms_v2() WHERE name = 'Ljetni ispitni rok'$q$),
          'https://fak-a.example/rucno|-', 'and never rewrites its source or note');
SELECT is(pg_temp.confirm('iva', pg_temp.pid('Jesenski ispitni rok', '2027-08-23')), 'ZD409: conflict', 'another end is a conflict');
SELECT is(pg_temp.confirm('iva', pg_temp.pid('Proljetni rok', '2027-04-12')), 'ZD409: conflict', 'a v1 term of the same day and name is a conflict');
SELECT is(pg_temp.ask('iva', $q$SELECT ends_on::text FROM institution.faculty_exam_terms_v2() WHERE name = 'Jesenski ispitni rok'$q$),
          '2027-09-03', 'the standing term keeps its end');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM institution.faculty_exam_terms_v2()'), '5',
          'no term was added by a conflict or by the idempotent confirmation');
INSERT INTO ref SELECT 'june_term', pg_temp.confirm('iva', pg_temp.pid('Lipanjski rok', '2027-06-01'));
SELECT is(pg_temp.ask('iva', $q$SELECT kind FROM institution.faculty_exam_terms_v2() WHERE id = {june_term}::uuid$q$),
          'preterm', 'a preterm keeps its kind');

-- 9a. A window lies inside its period as it stands: a period entered with an earlier end than the
-- document's keeps a window past that end a conflict (never the ZD422 of the parent guard).
SELECT ok(pg_temp.ask('iva', $q$SELECT institution.add_faculty_exam_term_v2('Rujanski ispitni rok', '2027-09-13', '2027-09-17', 'regular',
                                  'period', NULL, NULL, 'https://fak-a.example/rucno')::text$q$) ~ '^[0-9a-f-]{36}$',
          'Iva enters the September term by hand, ending on the 17th');
SELECT is(pg_temp.load('iva', jsonb_build_array(
            pg_temp.t('Rujanski ispitni rok', '2027-09-13', '2027-09-24', 'regular', 'period', NULL, NULL, NULL),
            pg_temp.t('Rujanski ispitni rok – pisani dio, 1. termin', '2027-09-14', '2027-09-16', 'regular', 'written_window',
                      'Rujanski ispitni rok', '2027-09-13', NULL),
            pg_temp.t('Rujanski ispitni rok – pisani dio, 2. termin', '2027-09-16', '2027-09-22', 'regular', 'written_window',
                      'Rujanski ispitni rok', '2027-09-13', NULL))), '3|0|0',
          'a document with a longer September term and two windows loads');
SELECT is(pg_temp.confirm('iva', pg_temp.pid('Rujanski ispitni rok – pisani dio, 2. termin', '2027-09-16')), 'ZD409: conflict',
          'a window past the end of the standing period is a conflict');
SELECT is(pg_temp.confirm('iva', pg_temp.pid('Rujanski ispitni rok', '2027-09-13')), 'ZD409: conflict',
          'and the longer period never rewrites the standing one');
INSERT INTO ref SELECT 'september_w1', pg_temp.confirm('iva', pg_temp.pid('Rujanski ispitni rok – pisani dio, 1. termin', '2027-09-14'));
SELECT is(pg_temp.ask('iva', $q$SELECT (t.parent_id = p.id)::text FROM institution.faculty_exam_terms_v2() t,
                                  institution.faculty_exam_terms_v2() p
                                 WHERE t.id = {september_w1}::uuid AND p.name = 'Rujanski ispitni rok'$q$), 'true',
          'a window inside the standing period is confirmed under it');
SELECT is(pg_temp.ask('iva', $q$SELECT string_agg(starts_on || '|' || ends_on, ',' ORDER BY starts_on)
                                 FROM institution.faculty_exam_terms_v2() WHERE name LIKE 'Rujanski%'$q$),
          '2027-09-13|2027-09-17,2027-09-14|2027-09-16', 'the September term keeps its end and only the window inside it');

-- 9b. The latest proposal is the last one loaded, also within one transaction (loaded_at ties):
-- a term rejected and then loaded with another source is pending, and loading that again is a retry.
CREATE TEMP TABLE batch AS SELECT
  (SELECT jsonb_agg(pg_temp.t('Rok ' || n, '2028-01-' || lpad(n::text, 2, '0'), '2028-01-' || lpad(n::text, 2, '0'),
                              'regular', 'period', NULL, NULL, NULL)) FROM generate_series(1, 8) n) AS first,
  (SELECT jsonb_agg(pg_temp.t('Rok ' || n, '2028-01-' || lpad(n::text, 2, '0'), '2028-01-' || lpad(n::text, 2, '0'),
                              'regular', 'period', NULL, NULL, NULL, 'https://fak-a.example/ispitni-rokovi', repeat('c3', 32)))
     FROM generate_series(1, 8) n) AS second;
SELECT is(pg_temp.load('iva', (SELECT first FROM batch)), '8|0|0', 'eight terms load');
SELECT is(string_agg(pg_temp.reject('iva', p.id::text), ''), '', 'and are rejected')
  FROM institution.faculty_exam_term_proposal p WHERE p.starts_on >= '2028-01-01' AND p.status = 'pending';
SELECT is(pg_temp.load('iva', (SELECT second FROM batch)), '8|0|0', 'a new source proposes them again');
SELECT is(pg_temp.load('iva', (SELECT second FROM batch)), '0|8|0', 'loading the new source again is a retry, never a supersession');
SELECT is((SELECT count(*)::text FROM institution.faculty_exam_term_proposal WHERE starts_on >= '2028-01-01' AND status = 'pending'),
          '8', 'eight pending proposals, none superseded');
SELECT is(pg_temp.load('iva', (SELECT first FROM batch)), '8|0|8', 'the rejected source again supersedes them, as a change');

-- 10. A proposal never changes except by its decision and is never deleted, not even by the owner.
SELECT throws_ok($$UPDATE institution.faculty_exam_term_proposal SET ends_on = '2027-12-31' WHERE status = 'pending'$$,
                 'ZD403', 'exam term proposal is immutable', 'an end never changes');
SELECT throws_ok($$UPDATE institution.faculty_exam_term_proposal SET status = 'pending', decided_at = NULL, decided_by = NULL WHERE status = 'rejected'$$,
                 'ZD403', 'exam term proposal is immutable', 'a decision is never undone');
SELECT throws_ok($$UPDATE institution.faculty_exam_term_proposal SET status = 'rejected', decided_at = now(),
                     decided_by = loaded_by, source_url = 'https://drugo.example/' WHERE status = 'pending'$$,
                 'ZD403', 'exam term proposal is immutable', 'a decision changes nothing else');
SELECT throws_ok($$DELETE FROM institution.faculty_exam_term_proposal$$, 'ZD403', 'exam term proposal is immutable', 'a proposal is never deleted');
SELECT throws_ok($$TRUNCATE institution.faculty_exam_term_proposal$$, 'ZD403', 'exam term proposal is immutable', 'the table is never truncated');

-- 11. An administrator whose role is revoked loads, lists and decides nothing.
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.load('iva', (SELECT terms FROM doc)), 'ZD403: forbidden', 'a revoked administrator loads nothing');
SELECT is(pg_temp.pending('iva'), 'ZD403: forbidden', 'lists nothing');
SELECT is(pg_temp.confirm('iva', (SELECT id::text FROM institution.faculty_exam_term_proposal WHERE status = 'pending' LIMIT 1)),
          'ZD403: forbidden', 'and confirms nothing');

SELECT * FROM finish();
ROLLBACK;
