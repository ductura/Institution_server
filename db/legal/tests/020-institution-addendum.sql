-- ARH-D3 (D-301, owner decision 21. 12. 2026.): legal.institution_addendum,
-- the addendum of one institution to the legal texts. Its administrator
-- proposes a version, the platform's lawyer (an application administrator or
-- an operator) approves or rejects it, and only an approved version is ever
-- in force. Negative cases first: 1 the functions refuse every malformed or
-- repeated call, 2 a decision is made once, 3 one institution never reaches
-- another's addendum, 4 nobody changes or removes a version outside its one
-- decision; then 5 the access matrix and 6 the catalogue, each with negative
-- controls. The institutions, accounts and texts are invented; the file rolls
-- back.
BEGIN;
SET LOCAL search_path TO pg_catalog, pg_temp, public;
CREATE EXTENSION IF NOT EXISTS pgtap SCHEMA public;
SET LOCAL lc_messages TO 'C';

SELECT plan(102);

-- Runs `sql` as `who` (NULL: the session's superuser), with
-- session_replication_role = replica when asked; gives back the SQLSTATE it
-- fails with, or 'ok'. A failure undoes the statement; a success is kept.
CREATE FUNCTION pg_temp.try_as(who text, sql text, replica boolean DEFAULT false) RETURNS text
  LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    IF replica THEN SET LOCAL session_replication_role = replica; END IF;
    IF who IS NOT NULL THEN EXECUTE pg_catalog.format('SET LOCAL ROLE %I', who); END IF;
    EXECUTE sql;
    RESET ROLE;
    SET LOCAL session_replication_role = origin;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    RETURN SQLSTATE;
  END;
END
$$;

-- Runs one function call as the app and keeps its first row as JSON.
CREATE TABLE pg_temp.got (name text PRIMARY KEY, value jsonb);
CREATE FUNCTION pg_temp.app(label text, sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  row_json jsonb;
BEGIN
  SET LOCAL ROLE ductus_legal_app;
  EXECUTE 'SELECT to_jsonb(r) FROM (' || sql || ') r LIMIT 1' INTO row_json;
  RESET ROLE;
  INSERT INTO pg_temp.got VALUES (label, row_json) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN SQLSTATE;
END
$$;

-- Two invented institutions, their administrators and one lawyer.
CREATE TABLE pg_temp.id (name text PRIMARY KEY, value uuid NOT NULL);
INSERT INTO pg_temp.id VALUES
  ('inst_a', 'a0000000-0000-4000-8000-00000000000a'), ('inst_b', 'b0000000-0000-4000-8000-00000000000b'),
  ('admin_a', 'a0000000-0000-4000-8000-0000000000a1'), ('admin_b', 'b0000000-0000-4000-8000-0000000000b1'),
  ('lawyer', 'c0000000-0000-4000-8000-0000000000c1');
CREATE FUNCTION pg_temp.i(n text) RETURNS text LANGUAGE sql AS $$
  SELECT quote_literal(value) || '::uuid' FROM pg_temp.id WHERE name = n
$$;
CREATE FUNCTION pg_temp.propose(inst text, actor text, lang text, content text, effective text) RETURNS text
  LANGUAGE sql AS $$
  SELECT format('SELECT * FROM legal.propose_institution_addendum(%s, %s, %s, %s, %s)',
    coalesce(pg_temp.i(inst), 'NULL'), coalesce(pg_temp.i(actor), 'NULL'), coalesce(quote_literal(lang), 'NULL'),
    coalesce(quote_literal(content), 'NULL'), coalesce(quote_literal(effective) || '::timestamptz', 'NULL'))
$$;
CREATE FUNCTION pg_temp.decide(id_of text, kind text, approve boolean, actor text DEFAULT 'lawyer') RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT * FROM legal.decide_institution_addendum(%s, %s, %s, %s)',
    coalesce((SELECT value->>'id' FROM pg_temp.got WHERE name = id_of), id_of), pg_temp.i(actor),
    coalesce(quote_literal(kind), 'NULL'), coalesce(approve::text, 'NULL'))
$$;

-- 1. Proposals: the first of each institution and language, then every
-- malformed or repeated call refused.
SELECT is(pg_temp.app('a_hr_1', pg_temp.propose('inst_a', 'admin_a', 'hr', 'Izmišljeni dodatak ustanove A, inačica 1.', '2026-01-01 00:00+01')),
  'ok', 'the administrator of A proposes a Croatian addendum');
SELECT is((SELECT (value->>'version')::int FROM pg_temp.got WHERE name = 'a_hr_1'), 1, 'it is version 1');
SELECT is((SELECT value->>'content_sha256' FROM pg_temp.got WHERE name = 'a_hr_1'),
  '\x' || encode(sha256(convert_to('Izmišljeni dodatak ustanove A, inačica 1.', 'UTF8')), 'hex'),
  'and its SHA-256 is that of the text as UTF-8');
SELECT is(pg_temp.app('a_en_1', pg_temp.propose('inst_a', 'admin_a', 'en', 'An invented addendum of A.', '2099-01-01 00:00+01')),
  'ok', 'the same institution proposes an English addendum beside it');
SELECT is(pg_temp.app('b_hr_1', pg_temp.propose('inst_b', 'admin_b', 'hr', 'Izmišljeni dodatak ustanove B.', '2026-01-01 00:00+01')),
  'ok', 'another institution proposes its own');
SELECT is((SELECT array_agg((value->>'version')::int ORDER BY name) FROM pg_temp.got WHERE name IN ('a_en_1', 'b_hr_1')),
  ARRAY[1, 1], 'each language and each institution counts its versions from 1');
SELECT is(pg_temp.app('x', p.sql), p.expected, p.what)
FROM (VALUES
  (pg_temp.propose('inst_a', 'admin_a', 'hr', 'Drugi izmišljeni prijedlog.', '2026-01-01'), '23505',
   'a second open proposal of the same institution and language is refused'),
  (pg_temp.propose(NULL, 'admin_a', 'hr', 'Izmišljeno.', '2026-01-01'), '22004', 'a NULL institution is refused'),
  (pg_temp.propose('inst_b', NULL, 'en', 'Izmišljeno.', '2026-01-01'), '22004', 'a NULL author is refused'),
  (pg_temp.propose('inst_b', 'admin_b', NULL, 'Izmišljeno.', '2026-01-01'), '22004', 'a NULL language is refused'),
  (pg_temp.propose('inst_b', 'admin_b', 'en', NULL, '2026-01-01'), '22004', 'a NULL text is refused'),
  (pg_temp.propose('inst_b', 'admin_b', 'en', 'Izmišljeno.', NULL), '22004', 'a NULL date is refused'),
  (pg_temp.propose('inst_b', 'admin_b', 'de', 'Izmišljeno.', '2026-01-01'), '23514', 'a language outside hr and en is refused'),
  (pg_temp.propose('inst_b', 'admin_b', 'HR', 'Izmišljeno.', '2026-01-01'), '23514', 'a language in capitals is refused'),
  (pg_temp.propose('inst_b', 'admin_b', 'en', '', '2026-01-01'), '23514', 'an empty text is refused'),
  (pg_temp.propose('inst_b', 'admin_b', 'en', E' \n\t ', '2026-01-01'), '23514', 'a text of only white space is refused'),
  (pg_temp.propose('inst_b', 'admin_b', 'en', repeat('x', 100001), '2026-01-01'), '23514', 'a text over 100 000 characters is refused'),
  (pg_temp.propose('inst_b', 'admin_b', 'en', 'Izmišljeno.', 'infinity'), '23514', 'an infinite date is refused'),
  (pg_temp.propose('inst_b', 'admin_b', 'en', 'Izmišljeno.', '-infinity'), '23514', 'a date of minus infinity is refused')
) p (sql, expected, what);
SELECT is(pg_temp.app('b_en_max', pg_temp.propose('inst_b', 'admin_b', 'en', repeat('x', 100000), '2026-01-01')),
  'ok', 'a text of exactly 100 000 characters is accepted');
SELECT is((SELECT count(*)::int FROM legal.institution_addendum WHERE institution_id IN
  (SELECT value FROM pg_temp.id WHERE name IN ('inst_a', 'inst_b'))), 4, 'and no refused call left a row');

-- 2. Decisions: only an open proposal, once, by a lawyer of a known kind.
SELECT is(pg_temp.app('x', d.sql), d.expected, d.what)
FROM (VALUES
  (pg_temp.decide('a_hr_1', 'institution_admin', true), '23514', 'a decider who is not a lawyer of the platform is refused'),
  (pg_temp.decide('a_hr_1', NULL, true), '22004', 'a NULL decider kind is refused'),
  (pg_temp.decide('a_hr_1', 'operator', NULL), '22004', 'a decision that is neither is refused'),
  (pg_temp.decide('999999999', 'operator', true), 'P0002', 'an unknown proposal is refused')
) d (sql, expected, what);
-- Two persons: the author may not decide the proposal, in either role.
SELECT is(pg_temp.app('x', d.sql), d.expected, d.what)
FROM (VALUES
  (pg_temp.decide('a_hr_1', 'operator', true, 'admin_a'), 'ZD403', 'the author may not approve it as an operator'),
  (pg_temp.decide('a_hr_1', 'operator', false, 'admin_a'), 'ZD403', 'nor reject it as an operator'),
  (pg_temp.decide('a_hr_1', 'app_admin', true, 'admin_a'), 'ZD403', 'nor approve it as an application administrator'),
  (pg_temp.decide('a_hr_1', 'app_admin', false, 'admin_a'), 'ZD403', 'nor reject it as an application administrator')
) d (sql, expected, what);
SELECT ok((SELECT status = 'proposed' AND decided_by IS NULL AND decided_at IS NULL FROM legal.institution_addendum
           WHERE id = (SELECT (value->>'id')::bigint FROM pg_temp.got WHERE name = 'a_hr_1')),
  'and it stays open, for another person');
SELECT is(pg_temp.app('a_hr_1_no', pg_temp.decide('a_hr_1', 'operator', false)), 'ok', 'an operator rejects A''s first proposal');
SELECT is((SELECT value->>'status' FROM pg_temp.got WHERE name = 'a_hr_1_no'), 'rejected', 'it is rejected');
SELECT ok((SELECT decided_by = (SELECT value FROM pg_temp.id WHERE name = 'lawyer') AND decided_by_kind = 'operator'
             AND decided_at IS NOT NULL AND in_force_at IS NULL
           FROM legal.institution_addendum WHERE id = (SELECT (value->>'id')::bigint FROM pg_temp.got WHERE name = 'a_hr_1')),
  'the rejection keeps who decided, in which role and when, and nothing comes into force');
SELECT is(pg_temp.app('x', pg_temp.decide('a_hr_1', 'app_admin', true)), 'P0002', 'a rejected proposal cannot be approved after');
SELECT is(pg_temp.app('x', pg_temp.decide('a_hr_1', 'app_admin', true, 'admin_a')), 'P0002',
  'nor by its author, who learns only that it is not open');
SELECT is(pg_temp.app('a_hr_2', pg_temp.propose('inst_a', 'admin_a', 'hr', 'Izmišljeni dodatak ustanove A, inačica 2.', '2026-01-01 00:00+01')),
  'ok', 'after the rejection the administrator proposes again');
SELECT is((SELECT (value->>'version')::int FROM pg_temp.got WHERE name = 'a_hr_2'), 2, 'as version 2: a rejected number is not given again');
SELECT is(pg_temp.app('x', 'SELECT * FROM legal.current_institution_addendum(' || pg_temp.i('inst_a') || ', ''hr'')'), 'ok',
  'reading the version in force works before any approval');
SELECT ok((SELECT value IS NULL FROM pg_temp.got WHERE name = 'x'), 'and there is none: a proposal is never in force');
SELECT is(pg_temp.app('a_hr_2_yes', pg_temp.decide('a_hr_2', 'app_admin', true)), 'ok', 'an application administrator approves it');
SELECT ok((SELECT in_force_at = decided_at AND decided_by_kind = 'app_admin' AND status = 'approved'
           FROM legal.institution_addendum WHERE id = (SELECT (value->>'id')::bigint FROM pg_temp.got WHERE name = 'a_hr_2')),
  'a date already past puts it in force from the approval, never before it');
SELECT is(pg_temp.app('x', pg_temp.decide('a_hr_2', 'operator', false)), 'P0002', 'an approved proposal cannot be rejected after');
SELECT is(pg_temp.app('a_hr_now', 'SELECT * FROM legal.current_institution_addendum(' || pg_temp.i('inst_a') || ', ''hr'')'), 'ok',
  'A reads its Croatian addendum in force');
SELECT is((SELECT value->>'content' FROM pg_temp.got WHERE name = 'a_hr_now'), 'Izmišljeni dodatak ustanove A, inačica 2.',
  'and it is the approved version 2, not the rejected 1');
SELECT is(pg_temp.app('a_en_1_yes', pg_temp.decide('a_en_1', 'operator', true)), 'ok', 'the English addendum with a date in 2099 is approved');
SELECT is((SELECT (value->>'in_force_at')::timestamptz FROM pg_temp.got WHERE name = 'a_en_1_yes'), '2099-01-01 00:00+01'::timestamptz,
  'it comes into force on its own date');
SELECT is(pg_temp.app('a_en_now', 'SELECT * FROM legal.current_institution_addendum(' || pg_temp.i('inst_a') || ', ''en'')'), 'ok',
  'reading the English version in force works');
SELECT ok((SELECT value IS NULL FROM pg_temp.got WHERE name = 'a_en_now'), 'and there is none before that date');
SELECT is(pg_temp.app('a_hr_3', pg_temp.propose('inst_a', 'admin_a', 'hr', 'Izmišljeni dodatak ustanove A, inačica 3.', '2099-01-01')),
  'ok', 'a later proposal beside the version in force is accepted');
SELECT is(pg_temp.app('a_hr_3_yes', pg_temp.decide('a_hr_3', 'operator', true)), 'ok', 'and approved for 2099');
SELECT is(pg_temp.app('a_hr_now', 'SELECT * FROM legal.current_institution_addendum(' || pg_temp.i('inst_a') || ', ''hr'')'), 'ok',
  'A reads its Croatian addendum again');
SELECT is((SELECT (value->>'version')::int FROM pg_temp.got WHERE name = 'a_hr_now'), 2,
  'version 2 stays in force until version 3''s date');

-- 3. One institution never reaches another's addendum.
SELECT is(pg_temp.app('b_hr_now', 'SELECT * FROM legal.current_institution_addendum(' || pg_temp.i('inst_b') || ', ''hr'')'), 'ok',
  'B reads its Croatian addendum in force');
SELECT ok((SELECT value IS NULL FROM pg_temp.got WHERE name = 'b_hr_now'),
  'and finds none: A''s approved version is not B''s, and B''s own is only proposed');
-- The lists are kept as temporary tables, which the app may not create; the
-- app's right to call the function is in the matrix (section 5).
CREATE TEMP TABLE b_versions AS SELECT * FROM legal.institution_addendum_versions('b0000000-0000-4000-8000-00000000000b');
CREATE TEMP TABLE a_versions AS SELECT * FROM legal.institution_addendum_versions('a0000000-0000-4000-8000-00000000000a');
SELECT is((SELECT array_agg(language || version || status ORDER BY language, version) FROM pg_temp.b_versions),
  ARRAY['en1proposed', 'hr1proposed'], 'B''s list holds B''s versions only');
SELECT is((SELECT array_agg(language || version || status ORDER BY language, version) FROM pg_temp.a_versions),
  ARRAY['en1approved', 'hr1rejected', 'hr2approved', 'hr3approved'], 'A''s list holds every version of A, the rejected one too');
SELECT is((SELECT count(*)::int FROM legal.institution_addendum_versions('d0000000-0000-4000-8000-00000000000d')), 0,
  'an institution with no addendum has an empty list');
SELECT is((SELECT array_agg(column_name::text ORDER BY ordinal_position) FROM information_schema.columns
           WHERE table_name = 'a_versions' AND table_schema LIKE 'pg\_temp%'),
  ARRAY['id', 'language', 'version', 'content_sha256', 'effective_at', 'proposed_at', 'status', 'decided_by_kind',
        'decided_at', 'in_force_at'], 'the list gives no text and no account of an author or a decider');

-- The lawyer's list: every open proposal of every institution, with its text.
CREATE TEMP TABLE open_list AS SELECT row_number() OVER () AS place, p.* FROM legal.open_institution_addendum_proposals('b0000000-0000-4000-8000-0000000000b1', 1000) p;
SELECT set_eq(
  'SELECT id, institution_id, language, version, content, content_sha256, proposed_at, effective_at FROM pg_temp.open_list',
  $$ SELECT id, institution_id, language, version, content, content_sha256, proposed_at, effective_at
     FROM legal.institution_addendum WHERE status = 'proposed' $$,
  'the list of open proposals holds each of them, with its text and digest');
SELECT is((SELECT array_agg(language || version ORDER BY place) FROM pg_temp.open_list),
  (SELECT array_agg(language || version ORDER BY proposed_at, id) FROM legal.institution_addendum WHERE status = 'proposed'),
  'the oldest first');
SELECT is((SELECT count(*)::int FROM pg_temp.open_list o WHERE o.institution_id = 'a0000000-0000-4000-8000-00000000000a'), 0,
  'and none of A''s, approved or rejected: a decided proposal is not on it');
SELECT is((SELECT array_agg(column_name::text ORDER BY ordinal_position) FROM information_schema.columns
           WHERE table_name = 'open_list' AND table_schema LIKE 'pg\_temp%'),
  ARRAY['place', 'id', 'institution_id', 'language', 'version', 'content', 'content_sha256', 'proposed_at', 'effective_at', 'own_proposal'],
  'it gives no account of the author');
SELECT ok((SELECT bool_and(own_proposal) FROM pg_temp.open_list WHERE institution_id = 'b0000000-0000-4000-8000-00000000000b'),
  'to their author every open proposal of B is marked as their own');
SELECT ok((SELECT count(*) > 0 AND bool_and(own_proposal IS FALSE)
           FROM legal.open_institution_addendum_proposals('c0000000-0000-4000-8000-0000000000c1', 1000)),
  'to the lawyer none is');
SELECT is((SELECT array_agg(l.id) FROM legal.open_institution_addendum_proposals('c0000000-0000-4000-8000-0000000000c1', 1) l),
  (SELECT array_agg(o.id) FROM pg_temp.open_list o WHERE o.place = 1 AND (SELECT count(*) > 1 FROM pg_temp.open_list)),
  'a limit keeps the oldest');

-- 4. Nobody changes or removes a version outside its one decision.
CREATE TABLE pg_temp.before AS SELECT * FROM legal.institution_addendum;
CREATE FUNCTION pg_temp.row_of(n text) RETURNS text LANGUAGE sql AS $$
  SELECT (value->>'id') FROM pg_temp.got WHERE name = n
$$;
SELECT is(pg_temp.try_as(a.who, replace(a.sql, '$1', pg_temp.row_of(a.target)), a.replica), a.expected, a.what)
FROM (VALUES
  ('ductus_legal_app', 'SELECT * FROM legal.institution_addendum', 'a_hr_2', false, '42501', 'the app cannot read the table'),
  ('ductus_legal_app', 'INSERT INTO legal.institution_addendum (institution_id, language, version, content, content_sha256, effective_at, proposed_by) VALUES (gen_random_uuid(), ''hr'', 1, ''x'', sha256(''x''), now(), gen_random_uuid())', 'a_hr_2', false, '42501', 'the app cannot insert past the function'),
  ('ductus_legal_app', 'UPDATE legal.institution_addendum SET status = ''approved'' WHERE id = $1', 'b_hr_1', false, '42501', 'the app cannot approve past the function'),
  ('ductus_legal_app', 'DELETE FROM legal.institution_addendum WHERE id = $1', 'a_hr_1', false, '42501', 'the app cannot delete'),
  ('ductus_legal_migrator', 'INSERT INTO legal.institution_addendum (institution_id, language, version, content, content_sha256, effective_at, proposed_by, status, decided_by, decided_by_kind, decided_at, in_force_at) VALUES (gen_random_uuid(), ''hr'', 1, ''x'', sha256(''x''), now(), gen_random_uuid(), ''approved'', gen_random_uuid(), ''operator'', now(), now())', 'a_hr_2', false, '42501', 'the owner cannot insert a version already approved'),
  ('ductus_legal_migrator', 'UPDATE legal.institution_addendum SET content = ''Podmetnuto.'', content_sha256 = sha256(''Podmetnuto.'') WHERE id = $1', 'b_hr_1', false, '55000', 'the owner cannot change an open proposal''s text'),
  ('ductus_legal_migrator', 'UPDATE legal.institution_addendum SET status = ''approved'', decided_by = gen_random_uuid(), decided_by_kind = ''operator'', decided_at = now(), in_force_at = GREATEST(effective_at, now()), effective_at = effective_at - interval ''1 day'' WHERE id = $1', 'b_hr_1', false, '55000', 'the owner cannot move the date while deciding'),
  ('ductus_legal_migrator', 'DELETE FROM legal.institution_addendum WHERE id = $1', 'a_hr_1', false, '42501', 'the owner cannot delete'),
  ('ductus_legal_migrator', 'TRUNCATE legal.institution_addendum', 'a_hr_1', false, '42501', 'the owner cannot truncate'),
  (NULL, 'UPDATE legal.institution_addendum SET content = ''Podmetnuto.'', content_sha256 = sha256(''Podmetnuto.'') WHERE id = $1', 'a_hr_2', false, '55000', 'the superuser cannot change an approved text'),
  (NULL, 'UPDATE legal.institution_addendum SET status = ''proposed'', decided_by = NULL, decided_by_kind = NULL, decided_at = NULL, in_force_at = NULL WHERE id = $1', 'a_hr_1', false, '55000', 'the superuser cannot reopen a rejected proposal'),
  (NULL, 'UPDATE legal.institution_addendum SET status = ''rejected'', in_force_at = NULL WHERE id = $1', 'a_hr_2', false, '55000', 'the superuser cannot turn an approval into a rejection'),
  (NULL, 'UPDATE legal.institution_addendum SET institution_id = gen_random_uuid() WHERE id = $1', 'a_hr_2', true, '55000', 'the superuser in replica cannot move a version to another institution'),
  (NULL, 'DELETE FROM legal.institution_addendum WHERE id = $1', 'a_hr_1', false, '55000', 'the superuser cannot delete a rejected proposal'),
  (NULL, 'DELETE FROM legal.institution_addendum WHERE id = $1', 'a_hr_1', true, '55000', 'nor in replica'),
  (NULL, 'TRUNCATE legal.institution_addendum', 'a_hr_1', false, '55000', 'the superuser cannot truncate'),
  (NULL, 'INSERT INTO legal.institution_addendum (institution_id, language, version, content, content_sha256, effective_at, proposed_by) VALUES (gen_random_uuid(), ''hr'', 1, ''x'', sha256(''y''), now(), gen_random_uuid())', 'a_hr_1', false, '23514', 'a digest of another text is refused'),
  (NULL, 'INSERT INTO legal.institution_addendum (institution_id, language, version, content, content_sha256, effective_at, proposed_by, status, decided_by, decided_by_kind, decided_at, in_force_at) VALUES (gen_random_uuid(), ''hr'', 1, ''x'', sha256(''x''), now() + interval ''1 day'', gen_random_uuid(), ''approved'', gen_random_uuid(), ''operator'', now(), now())', 'a_hr_1', false, '23514', 'an approval in force before its own date is refused'),
  (NULL, 'INSERT INTO legal.institution_addendum (institution_id, language, version, content, content_sha256, effective_at, proposed_by, status, decided_by) VALUES (gen_random_uuid(), ''hr'', 1, ''x'', sha256(''x''), now(), gen_random_uuid(), ''proposed'', gen_random_uuid())', 'a_hr_1', false, '23514', 'a proposal with a decider is refused')
) a (who, sql, target, replica, expected, what);
SELECT set_eq('SELECT * FROM legal.institution_addendum', 'SELECT * FROM pg_temp.before',
  'after every attempt each version is there, every column unchanged');
SELECT ok((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), 'the controls run as a superuser');
ALTER TABLE legal.institution_addendum DISABLE TRIGGER institution_addendum_guard_row;
SELECT is(pg_temp.try_as(NULL, 'UPDATE legal.institution_addendum SET content = ''Podmetnuto.'', content_sha256 = sha256(convert_to(''Podmetnuto.'', ''UTF8'')) WHERE id = ' || pg_temp.row_of('a_hr_2')),
  'ok', 'control: without the trigger the same change of text goes through, so the trigger alone refuses it');
ALTER TABLE legal.institution_addendum ENABLE ALWAYS TRIGGER institution_addendum_guard_row;
ALTER TABLE legal.institution_addendum ENABLE TRIGGER institution_addendum_guard_row;
SELECT is(pg_temp.try_as(NULL, 'DELETE FROM legal.institution_addendum WHERE id = ' || pg_temp.row_of('a_hr_1'), true), 'ok',
  'control: a trigger enabled only for origin lets a replica session delete, so ALWAYS is what holds');
ALTER TABLE legal.institution_addendum ENABLE ALWAYS TRIGGER institution_addendum_guard_row;

-- 5. The access matrix, read from the catalogue as in 010-legal-text-version.sql.
CREATE VIEW pg_temp.addendum_right AS
  SELECT DISTINCT r.rolname || ': ' || p.privilege
         || CASE WHEN g.rolname = r.rolname THEN '' ELSE ' via ' || g.rolname END AS found
  FROM (SELECT x.oid, x.rolname::text FROM pg_roles x WHERE NOT x.rolsuper AND x.rolname NOT LIKE 'pg\_%'
        UNION ALL SELECT 0, 'public') AS r (oid, rolname)
  JOIN LATERAL (SELECT y.rolname::text FROM pg_roles y
                WHERE r.oid = 0 AND y.oid = 0 OR r.oid <> 0 AND pg_has_role(r.oid, y.oid, 'MEMBER')
                UNION ALL SELECT 'public' WHERE r.oid = 0) AS g (rolname) ON true
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
              || CASE WHEN current_setting('server_version_num')::int >= 170000
                      THEN ARRAY['MAINTAIN'] ELSE '{}'::text[] END) AS p (privilege)
  WHERE has_table_privilege(g.rolname, 'legal.institution_addendum'::regclass, p.privilege)
     OR (p.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
         AND has_any_column_privilege(g.rolname, 'legal.institution_addendum'::regclass, p.privilege))
  UNION
  SELECT r.rolname || ': EXECUTE ' || f.proname FROM pg_roles r
  CROSS JOIN (SELECT oid, proname::text FROM pg_proc WHERE pronamespace = 'legal'::regnamespace
              AND proname LIKE '%institution_addendum%' AND proname <> 'institution_addendum_guard') f
  WHERE NOT r.rolsuper AND r.rolname NOT LIKE 'pg\_%' AND has_function_privilege(r.oid, f.oid, 'EXECUTE');
-- The owner keeps what its functions need; the app runs the five functions
-- and holds nothing on the table; nobody else holds anything.
CREATE TABLE pg_temp.expected_right (found text PRIMARY KEY);
INSERT INTO pg_temp.expected_right
  SELECT 'ductus_legal_migrator: ' || x FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES', 'TRIGGER']
    || CASE WHEN current_setting('server_version_num')::int >= 170000 THEN ARRAY['MAINTAIN'] ELSE '{}'::text[] END) x
  UNION ALL
  SELECT r || ': EXECUTE ' || f FROM unnest(ARRAY['ductus_legal_migrator', 'ductus_legal_app']) r,
    unnest(ARRAY['propose_institution_addendum', 'decide_institution_addendum', 'current_institution_addendum',
                 'institution_addendum_versions', 'open_institution_addendum_proposals']) f;
CREATE VIEW pg_temp.drift AS
  (SELECT '+' || x.found AS found FROM (SELECT found FROM pg_temp.addendum_right EXCEPT SELECT found FROM pg_temp.expected_right) x)
  UNION ALL
  (SELECT '-' || x.found FROM (SELECT found FROM pg_temp.expected_right EXCEPT SELECT found FROM pg_temp.addendum_right) x);
SELECT is_empty('SELECT found FROM pg_temp.drift',
  'the access matrix: the app only runs the five functions, the owner has no DELETE or TRUNCATE, nobody else (PUBLIC, a main role) holds a right');
SELECT ok(NOT has_function_privilege('public', 'legal.propose_institution_addendum(uuid, uuid, text, text, timestamptz)', 'EXECUTE')
          AND NOT has_function_privilege('ductus_app', 'legal.decide_institution_addendum(bigint, uuid, text, boolean)', 'EXECUTE'),
  'PUBLIC and a main role run none of them');
GRANT SELECT ON legal.institution_addendum TO ductus_legal_app;
SELECT set_eq('SELECT found FROM pg_temp.drift', ARRAY['+ductus_legal_app: SELECT'], 'control: SELECT for the app is caught');
REVOKE SELECT ON legal.institution_addendum FROM ductus_legal_app;
GRANT EXECUTE ON FUNCTION legal.decide_institution_addendum(bigint, uuid, text, boolean) TO ductus_app;
-- A local login role that is a member of ductus_app shows up beside it, so
-- only the main role's own line is asserted.
SELECT ok(EXISTS (SELECT 1 FROM pg_temp.drift WHERE found = '+ductus_app: EXECUTE decide_institution_addendum')
          AND NOT EXISTS (SELECT 1 FROM pg_temp.drift WHERE found NOT LIKE '+%: EXECUTE decide_institution_addendum'),
  'control: EXECUTE for a main role is caught');
REVOKE EXECUTE ON FUNCTION legal.decide_institution_addendum(bigint, uuid, text, boolean) FROM ductus_app;
GRANT DELETE ON legal.institution_addendum TO ductus_legal_migrator;
SELECT set_eq('SELECT found FROM pg_temp.drift', ARRAY['+ductus_legal_migrator: DELETE'], 'control: DELETE given back to the owner is caught');
REVOKE DELETE ON legal.institution_addendum FROM ductus_legal_migrator;

-- 6. The catalogue.
SELECT ok(EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '20261118170000'),
  'the institution addendum migration is in the ledger');
SELECT ok(EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '20261118180000'),
  'the open proposals migration is in the ledger');
SELECT ok(EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '20261118190000'),
  'the two person migration is in the ledger');
SELECT is((SELECT relowner::regrole::text FROM pg_class WHERE oid = 'legal.institution_addendum'::regclass),
  'ductus_legal_migrator', 'the migrator owns the table');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'legal.institution_addendum'::regclass),
  'RLS is enabled and forced');
SELECT set_eq(
  $$ SELECT polname || ' ' || polcmd::text || ' '
            || array_to_string(ARRAY(SELECT r::regrole::text FROM unnest(polroles) r ORDER BY 1), ',')
            || ' using ' || coalesce(pg_get_expr(polqual, polrelid), '-')
            || ' check ' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')
     FROM pg_policy WHERE polrelid = 'legal.institution_addendum'::regclass $$,
  ARRAY['institution_addendum_owner_read r ductus_legal_migrator using true check -',
        'institution_addendum_owner_insert a ductus_legal_migrator using - check (status = ''proposed''::text)',
        'institution_addendum_owner_decide w ductus_legal_migrator using (status = ''proposed''::text) check (status <> ''proposed''::text)'],
  'three policies, each naming only the owner: it reads, inserts only a proposal and decides only an open one');
SELECT set_eq(
  $$ SELECT t.tgname || ' ' || t.tgenabled::text || ' ' || t.tgtype::text FROM pg_trigger t
     WHERE t.tgrelid = 'legal.institution_addendum'::regclass AND NOT t.tgisinternal $$,
  -- tgtype: 27 = ROW | BEFORE | DELETE | UPDATE, 34 = BEFORE | TRUNCATE (per statement).
  ARRAY['institution_addendum_guard_row A 27', 'institution_addendum_guard_truncate A 34'],
  'the guarding triggers fire ALWAYS, before UPDATE or DELETE of each row and before TRUNCATE');
SELECT set_eq(
  $$ SELECT p.proname || ' ' || array_to_string(p.proconfig, ',') || ' ' || p.prosecdef::text || ' ' || p.proowner::regrole::text
     FROM pg_proc p WHERE p.pronamespace = 'legal'::regnamespace AND p.proname LIKE '%institution_addendum%' $$,
  ARRAY['institution_addendum_guard search_path=pg_catalog false ductus_legal_migrator',
        'propose_institution_addendum search_path=pg_catalog true ductus_legal_migrator',
        'decide_institution_addendum search_path=pg_catalog true ductus_legal_migrator',
        'current_institution_addendum search_path=pg_catalog true ductus_legal_migrator',
        'institution_addendum_versions search_path=pg_catalog true ductus_legal_migrator',
        'open_institution_addendum_proposals search_path=pg_catalog true ductus_legal_migrator'],
  'every function has a fixed search path and the migrator owns it; the five the app calls are SECURITY DEFINER');
SELECT set_eq(
  $$ SELECT pg_get_indexdef(indexrelid) FROM pg_index WHERE indrelid = 'legal.institution_addendum'::regclass AND indisunique $$,
  ARRAY['CREATE UNIQUE INDEX institution_addendum_pkey ON legal.institution_addendum USING btree (id)',
        'CREATE UNIQUE INDEX institution_addendum_once ON legal.institution_addendum USING btree (institution_id, language, version)',
        'CREATE UNIQUE INDEX institution_addendum_one_open ON legal.institution_addendum USING btree (institution_id, language) WHERE (status = ''proposed''::text)'],
  'a version number is given once per institution and language, and one proposal at a time is open');

SELECT * FROM finish();
ROLLBACK;
