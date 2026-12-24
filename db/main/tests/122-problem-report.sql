-- DAN-431, M11.10-P01 (contract on #1836, c.6788234570): a student or a
-- teacher reports a problem; the report holds their own description and a
-- closed technical context, never the text of a work. Personas of
-- institution.inc; every person, course and text is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. The table: one free text column (the description); every other column is
-- a key, a time, a number or a text bound by a CHECK to a set or a pattern.
SELECT is(
  (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END,
                     ', ' ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid = 'identity.problem_report'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
  'id uuid not null, reference text not null, institution_id uuid not null, user_id uuid not null, category text not null, '
  'description text not null, route text, app_version text not null, browser_family text not null, browser_major integer, '
  'sync_state text, created_at timestamp with time zone not null, course_id uuid, reporter_role text, api_version text',
  'problem_report has no column for a title, a paragraph, a work or a journal (SRV-ADMIN-1 adds only the course key, '
  'PIL-PRIJAVA-PROBLEMA-SRV only the role and the API version, both bound to a set or a pattern)'
);
SELECT is(
  (SELECT string_agg(a.attname, ',' ORDER BY a.attnum)
   FROM pg_attribute a
   WHERE a.attrelid = 'identity.problem_report'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.atttypid = 'text'::regtype
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint c
       WHERE c.conrelid = a.attrelid AND c.contype = 'c' AND c.conkey = ARRAY[a.attnum]
         AND (pg_get_constraintdef(c.oid) LIKE '%= ANY (ARRAY[%' OR pg_get_constraintdef(c.oid) LIKE '%~ ''^%$''%')
     )),
  'description',
  'every text column but description is bound to a set or an anchored pattern'
);
SELECT is(
  (SELECT string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || pg_get_function_result(p.oid)
          || ' ' || p.provolatile::text || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || ' ' || array_to_string(p.proconfig, ',')
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('public', p.oid, 'EXECUTE') THEN ' public' ELSE '' END, ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.proname LIKE '%problem\_report%'),
  -- NF-O-PRIJAVE-SRV (360): the operator's inbox, the escalation and the own
  -- reports; the inbox's guard is the owner's.
  'escalate_problem_report(p_reference text) TABLE(reference text, escalated_at timestamp with time zone, changed boolean) '
  'v definer search_path="" app | my_problem_reports(p_limit integer) TABLE(reference text, category text, created_at '
  'timestamp with time zone, status text, status_changed_at timestamp with time zone, escalated boolean, operator_state '
  'text, operator_state_changed_at timestamp with time zone) s definer search_path="" app | '
  'operator_problem_report_guard() trigger v search_path="" | operator_problem_report_update(p_reference text, p_state '
  'text, p_assignee uuid) TABLE(reference text, institution_id uuid, state text, assignee_id uuid, state_changed_at '
  'timestamp with time zone, changed boolean) v definer search_path="" app | operator_problem_reports(p_limit integer) '
  'TABLE(reference text, institution_id uuid, category text, escalated_at timestamp with time zone, route text, '
  'app_version text, browser_family text, browser_major integer, sync_state text, api_version text, created_at '
  'timestamp with time zone, state text, assignee_id uuid, state_changed_at timestamp with time zone) s definer '
  'search_path="" app | '
  'problem_report_reader(OUT user_id uuid, OUT institution_id uuid, OUT is_admin boolean, OUT is_engineer boolean, '
  'OUT is_teacher boolean) record s search_path="" | problem_report_reporter_role() text s search_path="" | '
  'problem_report_retention() interval i search_path="" | problem_report_routed_to(p_category text, p_course_id uuid, '
  'p_user_id uuid, p_is_admin boolean, p_is_engineer boolean) text s search_path="" | '
  'problem_report_status_event_guard() trigger v search_path="" | purge_problem_reports(p_before timestamp with time '
  'zone) integer v definer search_path="" | require_problem_report_course(p_course_id uuid) void v search_path="" | '
  'routed_problem_reports() '
  'TABLE(reference text, category text, routed_to text, course_id uuid, description text, route text, app_version text, '
  'browser_family text, browser_major integer, sync_state text, created_at timestamp with time zone, status text, '
  'status_changed_at timestamp with time zone, status_changed_by_role text, status_changed_by_me boolean, '
  'reporter_role text, api_version text) s definer '
  'search_path="" app | set_problem_report_status(p_reference text, p_status text) timestamp with time zone v definer '
  'search_path="" app | submit_course_problem_report(p_course_id uuid, p_description text, p_route text, '
  'p_app_version text, p_browser_family text, p_browser_major integer, p_sync_state text) text v definer search_path="" app'
  ' | submit_problem_report(p_category text, p_description text, p_route text, p_app_version text, p_browser_family text, '
  'p_browser_major integer, p_sync_state text) text v definer search_path="" app | '
  -- ARH-S9b: the same two reports with a request key, and their shared helper.
  'submit_problem_report_with_key(p_request_key uuid, p_course_id uuid, p_category text, p_description text, p_route '
  'text, p_app_version text, p_browser_family text, p_browser_major integer, p_sync_state text) text v definer '
  'search_path="" app | submit_support_problem_report_with_key(p_request_key uuid, p_category text, p_description text, '
  'p_route text, p_app_version text, p_browser_family text, p_browser_major integer, p_sync_state text) text v definer '
  'search_path="" app | take_problem_report(p_action text, p_request_key uuid, p_course_id uuid, p_category text, '
  'p_description text, p_route text, p_app_version text, p_browser_family text, p_browser_major integer, p_sync_state '
  'text) text v search_path=""',
  'the calls for ductus_app (submit, the course report, and since SRV-ADMIN-1 the routed read and the state) take no '
  'user, institution or work, the helpers (since PIL-PRIJAVA-PROBLEMA-SRV also role, retention and trail guard) are '
  'the owner''s, the purge is not the web role''s (340), since NF-O-PRIJAVE-SRV (360) the operator''s inbox, its '
  'change (whose only account is an operator as assignee), the escalation and the own reports, since ARH-S9b both reports with a request key, and PUBLIC calls none'
);
SELECT ok(
  (SELECT c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
   FROM pg_class c WHERE c.oid = 'identity.problem_report'::regclass),
  'problem_report has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
SELECT bag_eq(
  $$ SELECT pol.polname || ' ' || pol.polcmd::text || ' ' || array_to_string(pol.polroles::regrole[], ',')
     FROM pg_policy pol WHERE pol.polrelid = 'identity.problem_report'::regclass $$,
  ARRAY['problem_report_operator_read r ductus_problem_report_reader',
        'problem_report_own_read r ductus_app', 'problem_report_owner * ductus_identity'],
  'the owner and the two read-only policies are the only policies'
);
SELECT is(
  (SELECT string_agg(t.tgname, ',') FROM pg_trigger t WHERE t.tgrelid = 'identity.problem_report'::regclass AND NOT t.tgisinternal),
  NULL,
  'no trigger copies a report elsewhere'
);

-- 2. The access matrix of the new table: role by operation, as migrated.
CREATE FUNCTION pg_temp.probe(p_role text, p_op text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  v_result := pg_temp.ask_as(p_role, 'anon', CASE p_op
    WHEN 'SELECT' THEN 'SELECT ''rows='' || count(*) FROM identity.problem_report'
    WHEN 'INSERT' THEN 'WITH x AS (INSERT INTO identity.problem_report DEFAULT VALUES RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'UPDATE' THEN 'WITH x AS (UPDATE identity.problem_report SET description = ''x'' RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'DELETE' THEN 'WITH x AS (DELETE FROM identity.problem_report RETURNING 1) SELECT ''rows='' || count(*) FROM x'
  END);
  RETURN CASE
    WHEN v_result LIKE '42501: permission denied for schema %' THEN 'no schema privilege'
    WHEN v_result LIKE '42501: permission denied for table %' THEN 'no table privilege'
    ELSE v_result
  END;
END
$$;
SELECT is(pg_temp.probe(r.role, o.op), r.expect[o.n], format('%s: %s on problem_report', r.role, o.op))
FROM (VALUES
  ('ductus_app', ARRAY['rows=0', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_problem_report_reader', ARRAY['rows=0', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_auth', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_evidence', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_migrator', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_retention', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_worker', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_test_stranger', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege'])
) AS r (role, expect)
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS o (op, n);
SELECT ok(has_table_privilege('ductus_identity', 'identity.problem_report', o.op),
  format('ductus_identity (owner): %s on problem_report', o.op))
FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS o (op);
SELECT ok(NOT has_function_privilege(r.role, 'identity.submit_problem_report(text, text, text, text, text, integer, text)', 'EXECUTE'),
  format('%s does not call submit_problem_report', r.role))
FROM unnest(ARRAY['ductus_auth', 'ductus_evidence', 'ductus_worker', 'ductus_retention', 'ductus_test_stranger']) AS r (role);

-- 3. The classes of input. A call with every value in its class; then each
-- argument alone moved out of its class (ZD422), with nothing written.
CREATE FUNCTION pg_temp.submit(p_actor text, p_category text, p_description text, p_route text,
                               p_app_version text, p_family text, p_major bigint, p_sync text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT identity.submit_problem_report(%L, %L, %L, %L, %L, %L::integer, %L)',
                                     p_category, p_description, p_route, p_app_version, p_family, p_major, p_sync))
$$;
CREATE FUNCTION pg_temp.owner(p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_identity', 'anon', p_sql) $$;

CREATE TEMP TABLE sent (actor text, reference text);
INSERT INTO sent VALUES
  ('ana', pg_temp.submit('ana', 'technical', 'Spremanje stoji na „Spremam”.', '/rad/[assignmentId]/predaja',
                         '1.4.0+0a1b2c3', 'firefox', 132, 'SYNCING')),
  ('vesna', pg_temp.submit('vesna', 'course', 'Kolegij se ne prikazuje.', NULL, '0a1b2c3d', 'other', NULL, NULL));
SELECT matches(reference, '^PR-[0-9A-F]{10}$', format('%s gets a reference, nothing else', actor)) FROM sent ORDER BY actor;
SELECT isnt((SELECT reference FROM sent WHERE actor = 'ana'), (SELECT reference FROM sent WHERE actor = 'vesna'),
  'two reports, two references');
SELECT is(
  pg_temp.owner($$ SELECT string_agg(concat_ws(' ', p.name, r.institution_id = p.institution_id, r.category, r.route,
                                               r.app_version, r.browser_family, r.browser_major, r.sync_state), ' | ' ORDER BY p.name)
                   FROM identity.problem_report r JOIN person p ON p.id = r.user_id $$),
  'ana t technical /rad/[assignmentId]/predaja 1.4.0+0a1b2c3 firefox 132 SYNCING | vesna t course 0a1b2c3d other',
  'who sent it and where from come from the session; the context is stored as sent'
);
SELECT is(
  pg_temp.owner(format($$ SELECT p.name FROM identity.problem_report r JOIN person p ON p.id = r.user_id
                          WHERE r.reference = %L $$, (SELECT reference FROM sent WHERE actor = 'ana'))),
  'ana',
  'the reference names the report it was returned for'
);

SELECT is(pg_temp.submit('ana', c.category, c.description, c.route, c.app_version, c.family, c.major, c.sync),
          'ZD422: invalid input', format('ZD422: %s', c.what))
FROM (VALUES
  ('category outside the set', 'other', 'Opis.', '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('no category', NULL, 'Opis.', '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('no description', 'technical', NULL, '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('empty description', 'technical', '', '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('description of spaces and line breaks', 'technical', E' \n\t ', '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('description of a no-break and a zero width space', 'technical', chr(160) || chr(8203), '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('description of 2001 characters', 'technical', repeat('a', 2001), '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('description with a control character', 'technical', 'a' || chr(1) || 'b', '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('description with DEL', 'technical', 'a' || chr(127) || 'b', '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('description with a bidi override', 'technical', 'a' || chr(8238) || 'b', '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('description with a bidi isolate', 'technical', 'a' || chr(8294) || 'b', '/', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('route with a title in it', 'technical', 'Opis.', '/rad/Moj esej o Krleži', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('route with a real id instead of the template', 'technical', 'Opis.', '/zadatak/00000000-0000-4000-8000-0000000000a1', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('route with a query', 'technical', 'Opis.', '/rad?naslov=esej', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('route outside the set', 'technical', 'Opis.', '/nepostojeca', '1.0.0', 'chromium', 1, 'SYNCED'),
  ('app version with words', 'technical', 'Opis.', '/', '1.0.0 Moj esej', 'chromium', 1, 'SYNCED'),
  ('app version with a sentence after a hash', 'technical', 'Opis.', '/', '1.0.0+abcdef0 tekst', 'chromium', 1, 'SYNCED'),
  ('app version of hex letters only, too short', 'technical', 'Opis.', '/', 'abc', 'chromium', 1, 'SYNCED'),
  ('no app version', 'technical', 'Opis.', '/', NULL, 'chromium', 1, 'SYNCED'),
  ('browser family outside the set', 'technical', 'Opis.', '/', '1.0.0', 'Mozilla/5.0 (X11)', 1, 'SYNCED'),
  ('no browser family', 'technical', 'Opis.', '/', '1.0.0', NULL, 1, 'SYNCED'),
  ('browser major below 0', 'technical', 'Opis.', '/', '1.0.0', 'chromium', -1, 'SYNCED'),
  ('browser major above 999', 'technical', 'Opis.', '/', '1.0.0', 'chromium', 1000, 'SYNCED'),
  ('sync state outside the set', 'technical', 'Opis.', '/', '1.0.0', 'chromium', 1, 'synced'),
  ('sync state carrying text', 'technical', 'Opis.', '/', '1.0.0', 'chromium', 1, 'Prvi odlomak rada')
) AS c (what, category, description, route, app_version, family, major, sync);
SELECT is(pg_temp.submit('ana', 'technical', 'Opis.', '/', '1.0.0', 'chromium', 3000000000, 'SYNCED'),
          '22003: value "3000000000" is out of range for type integer', 'a browser major beyond integer is refused before the call');
SELECT is(pg_temp.submit('ana', 'account', repeat('ž', 2000), '/', '1.0.0', 'safari', 0, NULL) ~ '^PR-[0-9A-F]{10}$', true,
  '2000 characters, not bytes, is the database limit');
-- DAN-429: the public status page /stanje is a page in the shell, so its
-- route is in the set; the same migration carries /kako-radi (DAN-431, #1973)
-- and the access log route (DAN-294, #1969). DAN-386 (#1836 c.6858305983):
-- the page for one work's language is in the same set.
SELECT is(pg_temp.submit('vesna', 'technical', 'Stanje se ne osvježava.', t.route, '1.0.0', 'chromium', 1, NULL) ~ '^PR-[0-9A-F]{10}$', true,
  format('a report from %s is accepted', t.route))
FROM unnest(ARRAY['/stanje', '/kako-radi', '/rad/[assignmentId]/dnevnik-pristupa',
                  '/nastavnik/zadatak/[assignmentId]/rad/[documentId]/jezik']) AS t (route);
SELECT is(pg_temp.owner($$ SELECT string_agg(route, ' | ' ORDER BY route) FROM identity.problem_report
                           WHERE user_id = {vesna} AND route IS NOT NULL $$),
  '/kako-radi | /nastavnik/zadatak/[assignmentId]/rad/[documentId]/jezik | /rad/[assignmentId]/dnevnik-pristupa | /stanje',
  'the new routes are stored as sent');
SELECT is(pg_temp.owner('SELECT count(*)::text FROM identity.problem_report'), '7', 'only the accepted calls wrote a row');

-- 4. No live session: ZD401, nothing written.
SELECT is(pg_temp.submit(t.name, 'technical', 'Opis.', '/', '1.0.0', 'chromium', 1, NULL), 'ZD401: not authenticated',
  format('ZD401 for %s', t.name))
FROM unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) AS t (name);
SELECT is(pg_temp.owner('SELECT count(*)::text FROM identity.problem_report'), '7', 'no call without a session wrote a row');

-- 5. At most five in a sliding hour, per account. Ana has sent two; older
-- reports of Dora's do not count.
SELECT is(pg_temp.submit('ana', 'technical', 'Opis ' || n, '/', '1.0.0', 'chromium', 1, NULL) ~ '^PR-', true,
  format('Ana''s report %s of 5 in the hour', n + 2))
FROM generate_series(1, 3) AS n;
SELECT is(pg_temp.submit('ana', 'technical', 'Šesti.', '/', '1.0.0', 'chromium', 1, NULL), 'ZD429: too many reports',
  'the sixth in the hour is refused');
SELECT is(pg_temp.owner($$ SELECT count(*)::text FROM identity.problem_report WHERE user_id = {ana} $$), '5',
  'the refused one wrote nothing');
SELECT is(pg_temp.submit('dora', 'technical', 'Dorin.', '/', '1.0.0', 'chromium', 1, NULL) ~ '^PR-', true,
  'another account has its own limit');
SELECT is(pg_temp.owner($$
  WITH x AS (UPDATE identity.problem_report SET created_at = statement_timestamp() - interval '61 minutes'
             WHERE user_id = {ana} AND description LIKE 'Opis %' RETURNING 1)
  SELECT count(*)::text FROM x $$), '3', 'three of Ana''s reports age past the hour');
SELECT is(pg_temp.submit('ana', 'technical', 'Opet.', '/', '1.0.0', 'chromium', 1, NULL) ~ '^PR-', true,
  'a report older than an hour no longer counts');

-- DAN-429 pre-QA: the route list is added NOT VALID and then validated; a
-- migration that dropped the VALIDATE would leave rows from before unchecked.
SELECT is(
  (SELECT convalidated FROM pg_constraint
    WHERE conrelid = 'identity.problem_report'::regclass AND conname = 'problem_report_route_check'),
  true, 'the route list is validated for every row');

SELECT * FROM finish();
ROLLBACK;
