-- KONZ-CITANJE-SRV (Ductus#2064): the scope of the reads of the action record
-- (20261222010000). app.action_log_scope gives, from the caller's own
-- relations only (Constitution C-23), whom the caller reads as and over which
-- accounts and subjects; the logs database then filters the rows
-- (db/logs/tests/080-action-record-scoped-read.sql). Acceptance: (1) only the
-- application executes the two functions, only the identity role the helper;
-- (2) an administrator reads the own institution, nobody else; (3) an
-- operator of the institution reads the same scope, nobody else; (4) a
-- teacher reads a course it teaches (the course, its assignments and their
-- works), any other course is the same 404; (5) any account reads
-- itself: its sessions and works, never another's; (6) names are given only
-- for staff of the caller's own institution.
-- Personas of institution.inc; everything is invented.
--
--   fak-a: Iva administrator; Vesna teaches K1 (Z1), Marko K2; Ana and Dora
--   are students of K1, Boris of no course; Nina's teacher role is not
--   confirmed. fak-b: Lea administrator; Petra teaches K3; Tomo student.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- One invented work of Ana on Z1, with an id shaped as the record takes it,
-- and one of Tomo on Z3 (fak-b); a name for Vesna, Ana and Lea.
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey,
                evidence.document_revision_document_id_institution_id_principal_id_fkey DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-log-ana-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
       ('project-log-tomo-z3', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('00000000-0000-4000-8000-0000000d0c01', pg_temp.id('fak_a'), 'project-log-ana-z1', pg_temp.id('ana'),
        encode(sha256(convert_to('Izmišljeni odlomak.', 'UTF8')), 'hex')),
       ('00000000-0000-4000-8000-0000000d0c03', pg_temp.id('fak_b'), 'project-log-tomo-z3', pg_temp.id('tomo'),
        encode(sha256(convert_to('Izmišljeni odlomak.', 'UTF8')), 'hex'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('00000000-0000-4000-8000-0000000d0c01', pg_temp.id('fak_a'), 0, pg_temp.id('ana'),
        encode(sha256(convert_to('Izmišljeni odlomak.', 'UTF8')), 'hex')),
       ('00000000-0000-4000-8000-0000000d0c03', pg_temp.id('fak_b'), 0, pg_temp.id('tomo'),
        encode(sha256(convert_to('Izmišljeni odlomak.', 'UTF8')), 'hex'));
RESET ROLE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey,
                evidence.document_revision_document_id_institution_id_principal_id_fkey IMMEDIATE;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(n.name), p.institution_id, n.given, n.family
FROM (VALUES ('vesna', 'Vesna', 'Izmišljena'), ('ana', 'Ana', 'Izmišljena'), ('lea', 'Lea', 'Izmišljena'))
  AS n (name, given, family)
JOIN person p ON p.name = n.name
ON CONFLICT (user_id) DO NOTHING;

-- (1) Who executes.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.action_log_scope(text,uuid)', 'app.action_log_actor_names(uuid[])']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  '1: only the application and the owner execute the scope and the names');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute the documents helper'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'collaboration.action_log_documents(uuid,uuid,uuid[])', 'EXECUTE') $$,
  '1: only the identity role (and the evidence role, its owner) executes the documents helper');
SELECT is((SELECT string_agg(p.proname || ' ' || pg_get_userbyid(p.proowner) || ' ' || p.prosecdef::text, ', '
                             ORDER BY p.proname)
             FROM pg_proc p WHERE p.proname IN ('action_log_scope', 'action_log_actor_names', 'action_log_documents')),
  'action_log_actor_names ductus_identity true, action_log_documents ductus_evidence true, action_log_scope ductus_identity true',
  '1: the owners, all three definer functions');

-- What one scope looks like, short: role, institution, number of accounts, subjects.
CREATE FUNCTION pg_temp.scope_of(p_actor text, p_view text, p_course text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT s.viewer_role || ' ' || (SELECT r.name FROM ref r WHERE r.val = s.institution_id::text)
             || ' accounts=' || cardinality(s.accounts)
             || ' subjects=' || coalesce((SELECT string_agg(coalesce((SELECT r.name FROM ref r WHERE r.val = x),
                                                                    CASE WHEN left(x, 34) = '00000000-0000-4000-8000-0000000d0c'
                                                                         THEN 'doc' || right(x, 2) ELSE 'session' END),
                                                           ',' ORDER BY x) FROM unnest(s.subjects) x), '')
        FROM app.action_log_scope(%L, %s) s $q$,
    p_view, coalesce(quote_literal(pg_temp.id(p_course)::text) || '::uuid', 'NULL')))
$$;

-- (2) The administrator's view.
SELECT is(pg_temp.scope_of('iva', 'institution', NULL), 'institution_admin fak_a accounts=7 subjects=fak_a',
  '2: Iva reads her institution, every account of it');
SELECT is(pg_temp.scope_of('lea', 'institution', NULL), 'institution_admin fak_b accounts=3 subjects=fak_b',
  '2: Lea reads hers, not fak-a');
SELECT is(pg_temp.scope_of(c.actor, 'institution', NULL), c.result, format('2: %s: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
             ('petra', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'),
             ('anon', 'ZD401: not authenticated')) AS c (actor, result);

-- (3) The operator's view: only with a row in platform_operator that holds now.
SELECT is(pg_temp.scope_of('petra', 'operator', NULL), 'ZD403: forbidden', '3: Petra is no operator yet');
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('petra'), pg_temp.id('fak_b'));
SELECT is(pg_temp.scope_of('petra', 'operator', NULL), 'operator fak_b accounts=3 subjects=fak_b',
  '3: as an operator Petra reads her own institution');
SELECT is(pg_temp.scope_of('iva', 'operator', NULL), 'ZD403: forbidden', '3: an administrator is no operator');
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('petra');
SELECT is(pg_temp.scope_of('petra', 'operator', NULL), 'ZD403: forbidden', '3: a revoked operator reads nothing');

-- (4) The course's view.
SELECT is(pg_temp.scope_of('vesna', 'course', 'k1'), 'teacher fak_a accounts=0 subjects=z1,k1,doc01',
  '4: Vesna reads K1, its assignment Z1 and Ana''s work on it');
SELECT is(pg_temp.scope_of('marko', 'course', 'k2'), 'teacher fak_a accounts=0 subjects=z2,k2',
  '4: Marko reads K2 and Z2, which has no work');
SELECT is(pg_temp.scope_of(c.actor, 'course', c.course), 'ZD404: not found', format('4: %s on %s is not found', c.actor, c.course))
FROM (VALUES ('marko', 'k1'), ('ana', 'k1'), ('iva', 'k1'), ('vesna', 'k3'), ('petra', 'k1'), ('vesna', 'nobody'),
             ('nina', 'k1')) AS c (actor, course);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM app.action_log_scope('course', NULL) $$),
  'ZD404: not found', '4: no course is not found');
SELECT is(pg_temp.scope_of('anon', 'course', 'k1'), 'ZD401: not authenticated', '4: no session first');

-- (5) The own view.
SELECT is(pg_temp.ask('ana', $$ SELECT s.viewer_role || ' ' || (s.accounts = ARRAY[{ana}::uuid])::text
                                       || ' ' || array_to_string(array(SELECT x FROM unnest(s.subjects) x
                                                  WHERE x LIKE '00000000-0000-4000-8000-0000000d0c%'), ',')
                                       || ' ' || cardinality(s.subjects)::text
                                  FROM app.action_log_scope('own', NULL) s $$),
  'own true 00000000-0000-4000-8000-0000000d0c01 '
    || (1 + (SELECT count(*) FROM identity.session WHERE user_id = pg_temp.id('ana')))::text,
  '5: Ana reads herself: her account, every session of hers and her one work');
SELECT is(pg_temp.ask('tomo', $$ SELECT array_to_string(array(SELECT x FROM unnest(s.subjects) x
                                         WHERE x LIKE '00000000-0000-4000-8000-0000000d0c%'), ',')
                                  FROM app.action_log_scope('own', NULL) s $$),
  '00000000-0000-4000-8000-0000000d0c03', '5: Tomo gets his work, never Ana''s');
SELECT is(pg_temp.ask('boris', $$ SELECT (SELECT count(*) FROM unnest(s.subjects) x
                                          WHERE x LIKE '00000000-0000-4000-8000-0000000d0c%')::text
                                   FROM app.action_log_scope('own', NULL) s $$),
  '0', '5: Boris has no work');
SELECT is(pg_temp.scope_of(c.actor, c.view, NULL), c.result, format('5: %s asks %s: %s', c.actor, c.view, c.result))
FROM (VALUES ('anon', 'own', 'ZD401: not authenticated'), ('ana', 'all', 'ZD422: invalid input'),
             ('ana', 'Institution', 'ZD422: invalid input')) AS c (actor, view, result);

-- (6) Names: only staff of the own institution.
SELECT is(pg_temp.ask('ana', $$ SELECT coalesce(string_agg(n.given_name, ',' ORDER BY n.given_name), '-')
                                  FROM app.action_log_actor_names(ARRAY[{vesna}, {ana}, {lea}, {marko}]::uuid[]) n $$),
  'Vesna', '6: Ana gets Vesna''s name (staff, own institution), not her own, not Lea''s, none for Marko without one');
SELECT is(pg_temp.ask('lea', $$ SELECT coalesce(string_agg(n.given_name, ','), '-')
                                  FROM app.action_log_actor_names(ARRAY[{vesna}, {lea}]::uuid[]) n $$),
  'Lea', '6: Lea gets no name of fak-a');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM app.action_log_actor_names(
                                  ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 1001))) $$),
  'ZD422: invalid input', '6: at most 1000 ids');
SELECT is(pg_temp.ask('anon', $$ SELECT count(*)::text FROM app.action_log_actor_names(ARRAY[{vesna}]::uuid[]) $$),
  'ZD401: not authenticated', '6: no session first');

SELECT * FROM finish();
ROLLBACK;
