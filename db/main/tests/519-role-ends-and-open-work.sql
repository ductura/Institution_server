-- NAS-ROK-1-SRV: an administrator reads the end of a role, the roles that end soon and the people
-- without a teacher role who still hold work (20261228170000_role_ends_and_open_work.sql).
-- Personas of institution.inc and mentorship.inc, all invented: Iva administers fak-a, Lea fak-b; Marko mentors Ana
-- (ms1); Vesna teaches; Nina's teacher role is pending; Petra teaches at fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Catalogue.
CREATE TEMP TABLE fn (sig text, result text);
INSERT INTO fn VALUES
  ('app.role_expiry(uuid, text)', 'TABLE(expires_at timestamp with time zone, reason text)'),
  ('app.role_expiries(integer, integer)',
   'TABLE(total integer, user_id uuid, given_name text, family_name text, role text, expires_at timestamp with time zone)'),
  ('app.work_without_role(integer)',
   'TABLE(total integer, user_id uuid, given_name text, family_name text, mentorships integer, committees integer, courses integer)');
SELECT is(
  (SELECT format('%s %s %s %s', p.prosecdef::text, p.proowner::regrole, p.provolatile, array_to_string(p.proconfig, ','))
     FROM pg_proc p WHERE p.oid = fn.sig::regprocedure),
  'true ductus_identity s search_path=""', fn.sig || ': a STABLE SECURITY DEFINER of the identity role') FROM fn;
SELECT is(pg_get_function_result(fn.sig::regprocedure), fn.result, fn.sig || ': the columns') FROM fn;
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || fn.sig FROM fn CROSS JOIN
       (SELECT rolname::text FROM pg_roles
         WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
        UNION ALL SELECT 'public') AS r
      WHERE has_function_privilege(r.rolname, fn.sig, 'EXECUTE') $$,
  'only ductus_app and the owner execute the three reads');
SELECT ok(has_function_privilege('ductus_app', fn.sig, 'EXECUTE'), 'the web role executes ' || fn.sig) FROM fn;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'), 'after the migration the owner keeps no CREATE on app');

-- 2. Who: only an administrator whose role is in force.
SELECT is(pg_temp.ask(a.actor, c.call), a.refusal, format('%s: %s', a.actor, c.call))
FROM (VALUES ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
             ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
             ('expired', 'ZD401: not authenticated')) AS a (actor, refusal)
CROSS JOIN (VALUES ('SELECT count(*)::text FROM app.role_expiry({marko}, ''teacher'')'),
                   ('SELECT count(*)::text FROM app.role_expiries(1, 30)'),
                   ('SELECT count(*)::text FROM app.work_without_role(1)')) AS c (call);

-- 3. Arguments.
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.' || c.call), 'ZD422: invalid input', c.call)
FROM (VALUES ('role_expiry(NULL, ''teacher'')'), ('role_expiry({marko}, NULL)'), ('role_expiry({marko}, ''student'')'),
             ('role_expiries(NULL, 30)'), ('role_expiries(0, 30)'), ('role_expiries(100000, 30)'),
             ('role_expiries(1, NULL)'), ('role_expiries(1, 0)'), ('role_expiries(1, 367)'),
             ('work_without_role(NULL)'), ('work_without_role(0)'), ('work_without_role(100000)')) AS c (call);

-- 4. The end of a role.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('marko'), pg_temp.id('fak_a'), 'Marko', 'Šarić'), (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Čačić'),
       (pg_temp.id('boris'), pg_temp.id('fak_a'), 'Boris', 'Cvitić'), (pg_temp.id('petra'), pg_temp.id('fak_b'), 'Petra', 'Drugić');
-- "end|reason" of a role, '' without a row.
CREATE FUNCTION pg_temp.expiry(p_actor text, p_target text, p_role text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(
      coalesce((expires_at = now() + interval '10 days')::text, 'none') || '|' || coalesce(reason, '-'), ','), '')
    FROM app.role_expiry({%s}, %L) $q$, p_target, p_role))
$$;
SELECT is(pg_temp.expiry('iva', 'vesna', 'teacher'), 'none|-', 'a role without an end date is one row without a date');
SELECT is(pg_temp.ask('iva', 'SELECT concat_ws('' '', total, user_id) FROM app.role_expiries(1, 366)'), '0',
  'no role ends: the total alone');
UPDATE institution.institution_role SET expires_at = now() + interval '10 days', grant_reason = 'Zamjena'
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
UPDATE institution.institution_role SET expires_at = now() + interval '3 days'
 WHERE user_id = pg_temp.id('petra') AND role = 'teacher';
SELECT is(pg_temp.expiry(c.actor, c.target, c.role), c.expected, format('%s reads %s/%s: %s', c.actor, c.target, c.role, c.expected))
FROM (VALUES
  ('iva', 'vesna', 'teacher', 'true|Zamjena'), ('iva', 'iva', 'admin', 'none|-'),
  ('iva', 'vesna', 'admin', ''), ('iva', 'nina', 'teacher', ''), ('iva', 'ana', 'teacher', ''),
  ('iva', 'nobody', 'teacher', ''), ('iva', 'petra', 'teacher', ''), ('lea', 'vesna', 'teacher', '')
) AS c (actor, target, role, expected);

-- 5. The roles that end soon, the soonest first.
CREATE FUNCTION pg_temp.ending(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT string_agg(concat_ws(':', l.total, l.family_name, l.role), ' | ' ORDER BY l.ord)
      FROM app.role_expiries(%s) WITH ORDINALITY AS l (total, user_id, given_name, family_name, role, expires_at, ord) $q$, p_args))
$$;
UPDATE institution.institution_role SET expires_at = now() + interval '40 days'
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher';
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at, expires_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), 'teacher', pg_temp.id('iva'), now() - interval '9 days', now() - interval '1 day');
SELECT is(pg_temp.ending(c.actor, c.args), c.expected, c.why)
FROM (VALUES
  ('iva', '1, 30', '1:Čačić:teacher', 'within 30 days: Vesna, not Marko, nor Boris whose role has ended'),
  ('iva', '1, 40', '2:Čačić:teacher | 2:Šarić:teacher', 'the last day counts; the soonest first'),
  ('iva', '1, 9', '0', 'a day short of Vesna''s end date'),
  ('iva', '2, 40', '2', 'a page beyond the last keeps the total'),
  ('lea', '1, 366', '1:Drugić:teacher', 'the administrator of fak-b sees only fak-b')
) AS c (actor, args, expected, why);
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(pg_temp.ending('iva', '1, 30'), '0', 'a revoked role is not one that ends');
SELECT is(pg_temp.expiry('iva', 'vesna', 'teacher'), '', 'and has no end date to read');

-- 6. People without a teacher role who still hold work.
CREATE FUNCTION pg_temp.holders(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT string_agg(concat_ws(':', l.total, l.name, l.mentorships, l.committees, l.courses), ' | ' ORDER BY l.ord)
      FROM (SELECT x.*, CASE WHEN x.user_id IS NOT NULL THEN coalesce(x.family_name, '-') END AS name
              FROM app.work_without_role(1)
                   WITH ORDINALITY AS x (total, user_id, given_name, family_name, mentorships, committees, courses, ord)) l $q$)
$$;
-- The people of fak-a whose counts differ from the lists of the transfer preview, as Iva.
CREATE FUNCTION pg_temp.differ() RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', $q$
    SELECT coalesce(string_agg(p.name, ','), '') FROM person p
      CROSS JOIN LATERAL app.mentorship_transfer_preview(p.id) v
      LEFT JOIN app.work_without_role(1) w ON w.user_id = p.id
     WHERE p.institution_id = {fak_a}
       AND (coalesce(w.mentorships, 0), coalesce(w.committees, 0), coalesce(w.courses, 0))
           IS DISTINCT FROM (jsonb_array_length(v.mentorships), jsonb_array_length(v.committees), jsonb_array_length(v.courses)) $q$)
$$;
SELECT is(pg_temp.holders('iva'), '2:Čačić:0:0:1 | 2:-:1:0:0',
  'Vesna, whose role was revoked, with her course, not the mentorship that ended; Nina, never confirmed, with hers, nameless last');
SELECT is(pg_temp.differ(), 'marko', 'the counts are those of the transfer preview; only Marko, a teacher in force, is not listed');
SELECT is(pg_temp.holders('lea'), '0', 'fak-b: Petra teaches with a role in force, so nobody');
SELECT is(pg_temp.ask('iva', 'SELECT concat_ws('' '', total, user_id) FROM app.work_without_role(2)'), '2',
  'a page beyond the last keeps the total');

-- Marko chairs the committee of Ana's work; Vesna is on it, and was on that of Dora's, whose mentorship has ended.
CREATE FUNCTION pg_temp.committee(p_student text, p_work text, p_people text[]) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_student, format('SELECT outcome FROM app.open_student_work({%s})', p_work));
  SELECT pg_temp.ask('iva', format('SELECT count(*)::text FROM app.set_work_thesis_committee(%L, %L::jsonb)',
    (SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
      WHERE p.principal_id = pg_temp.id(p_student) AND p.assignment_id = pg_temp.id(p_work)),
    (SELECT jsonb_agg(jsonb_build_object('userId', pg_temp.id(m.name)::text, 'role', CASE WHEN m.n = 1 THEN 'chair' ELSE 'member' END))
       FROM unnest(p_people) WITH ORDINALITY AS m (name, n))::text))
$$;
UPDATE institution.institution_role SET revoked_at = NULL WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
UPDATE institution.mentorship SET ended_at = NULL WHERE id = pg_temp.id('ms2');
UPDATE institution.institution_role SET expires_at = NULL WHERE user_id = pg_temp.id('boris') AND role = 'teacher';
SELECT is(pg_temp.committee('ana', 'zm1', ARRAY['marko', 'boris']), '1', 'the first committee of Ana''s work, with Boris');
SELECT is(pg_temp.committee('ana', 'zm1', ARRAY['marko', 'vesna']), '1', 'the committee in force of Ana''s work, without him');
UPDATE institution.institution_role SET expires_at = now() - interval '1 day' WHERE user_id = pg_temp.id('boris') AND role = 'teacher';
SELECT is(pg_temp.committee('dora', 'zm2', ARRAY['marko', 'vesna']), '1', 'the committee of Dora''s work');
UPDATE institution.mentorship SET ended_at = now() - interval '1 day' WHERE id = pg_temp.id('ms2');
-- Marko holds the course he teaches: one course, not two.
INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
SELECT pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('iva')
 WHERE NOT EXISTS (SELECT 1 FROM institution.course_holder h WHERE h.course_id = pg_temp.id('k2') AND h.user_id = pg_temp.id('marko'));
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
UPDATE institution.institution_role SET confirmed_at = now() - interval '9 days', expires_at = now() - interval '1 second'
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher';
SELECT is(pg_temp.holders('iva'), '3:Čačić:0:1:1 | 3:Šarić:1:1:1 | 3:-:1:0:0',
  'a role past its end date is no role; the committee of an ended mentorship and one that was replaced do not count');
SELECT is(pg_temp.differ(), '', 'every count is that of the transfer preview');
UPDATE institution.mentorship SET ended_at = now() WHERE id IN (pg_temp.id('ms1'), pg_temp.id('ms3'));
UPDATE institution.course_member SET member_to = now() WHERE role = 'teacher' AND user_id IN (pg_temp.id('marko'), pg_temp.id('vesna'));
UPDATE institution.course_holder SET valid_to = now() WHERE user_id IN (pg_temp.id('marko'), pg_temp.id('vesna'));
SELECT is(pg_temp.holders('iva'), '0', 'nobody once everything has ended');

-- A holder who is no member of the course, an administrator without a teacher role, and a holder at another institution.
CREATE FUNCTION pg_temp.hold(p_course text, p_faculty text, p_holder text) RETURNS void
LANGUAGE sql AS $$
  UPDATE institution.course_holder SET valid_to = now() WHERE course_id = pg_temp.id(p_course) AND valid_to IS NULL;
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
  VALUES (pg_temp.id(p_course), pg_temp.id(p_faculty), pg_temp.id(p_holder), pg_temp.id(p_holder));
$$;
SELECT pg_temp.hold('k1', 'fak_a', 'iva'), pg_temp.hold('k2', 'fak_a', 'boris'), pg_temp.hold('k3', 'fak_b', 'petra');
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('petra') AND role = 'teacher';
SELECT is(pg_temp.holders('iva'), '2:Cvitić:0:0:1 | 2:-:0:0:1',
  'Boris holds a course and is no member of it; Iva is an administrator, not a teacher; Petra is not of fak-a');
SELECT is(pg_temp.holders('lea'), '1:Drugić:0:0:1', 'Petra, of fak-b, who holds and teaches one course');

-- More than a page: the order picks the page, not only the rows on it. The ids run against the order.
CREATE TEMP TABLE crowd AS
SELECT n, ('00000000-0000-4000-9000-' || lpad((1000 - n)::text, 12, '0'))::uuid AS id FROM generate_series(1, 101) AS n;
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT id, pg_temp.id('fak_a'), 'https://issuer.test', 'crowd-' || n, 'crowd-' || n || '@fak-a.example' FROM crowd;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT id, pg_temp.id('fak_a'), 'Osoba', 'A' || lpad(n::text, 3, '0') FROM crowd;
INSERT INTO institution.institution_role (id, institution_id, user_id, role, confirmed_by, confirmed_at, expires_at)
SELECT id, pg_temp.id('fak_a'), id, 'teacher', pg_temp.id('iva'), now(), now() + n * interval '1 hour' FROM crowd;
-- "total:rows:first:last" of a page.
CREATE FUNCTION pg_temp.span(p_call text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format($q$
    SELECT concat_ws(':', max(l.total), count(*), (array_agg(l.family_name ORDER BY l.ord))[1], (array_agg(l.family_name ORDER BY l.ord DESC))[1])
      FROM (SELECT x.total, coalesce(x.family_name, '-') AS family_name, row_number() OVER () AS ord FROM app.%s x) l $q$, p_call))
$$;
SELECT is(pg_temp.span('role_expiries(1, 30)'), '101:100:A001:A100', 'the first page has the 100 that end soonest');
SELECT is(pg_temp.span('role_expiries(2, 30)'), '101:1:A101:A101', 'the second page has the one that ends last');
UPDATE institution.institution_role SET revoked_at = now() WHERE id IN (SELECT id FROM crowd);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), id, 'teacher' FROM crowd;
SELECT is(pg_temp.span('work_without_role(1)'), '103:100:A001:A100', 'the first page has the first 100 by family name');
SELECT is(pg_temp.span('work_without_role(2)'), '103:3:A101:-', 'the second page has the rest, the nameless last');

-- 7. An administrator whose own role has ended is no administrator.
UPDATE institution.institution_role SET confirmed_at = now() - interval '9 days', expires_at = now() - interval '1 second'
 WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.' || c.call), 'ZD403: forbidden', 'an ended administrator role: ' || c.call)
FROM (VALUES ('role_expiry({marko}, ''teacher'')'), ('role_expiries(1, 30)'), ('work_without_role(1)')) AS c (call);

SELECT * FROM finish();
ROLLBACK;
