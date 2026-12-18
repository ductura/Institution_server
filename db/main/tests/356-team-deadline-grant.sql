-- TIM-ROK-IZNIMKA-SRV (20261224060000): the teacher gives a whole work team an
-- extension of its deadline or an exception of a late submission, and the
-- submission of the team's shared document honours it. A member's own
-- extension or late exception still does not move the team's deadline, a
-- grant of another team does not count, and a member who left has none.
-- Personas of institution.inc and evidence-acceptance.inc on Z1 of K1
-- (Vesna; Marko teaches K2 and Z2): doc-a is Ana's work and becomes the team's
-- document; Dora and Nina join Ana's team, Nina leaves; Boris makes a team of
-- his own. Every name, document and date is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(s.who), 'student'
  FROM (VALUES ('boris'), ('nina')) AS s (who)
 WHERE NOT EXISTS (SELECT 1 FROM institution.course_member m
                    WHERE m.course_id = pg_temp.id('k1') AND m.user_id = pg_temp.id(s.who));
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a')
  FROM (VALUES ('dora'), ('boris'), ('nina')) AS s (who)
 WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment a
                    WHERE a.assignment_id = pg_temp.id('z1') AND a.version_no = 2 AND a.student_id = pg_temp.id(s.who));
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day');
RESET ROLE;

CREATE FUNCTION pg_temp.code(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
-- The teacher's grant through the RPC: 'ok' or the error code.
CREATE FUNCTION pg_temp.grant(p_actor text, p_assignment text, p_team text, p_kind text, p_at timestamptz,
                              p_reason text DEFAULT 'justified') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.code(p_actor, format(
    $q$ SELECT 1 FROM institution.grant_team_deadline({%s}, %s, %L, %L::timestamptz, %L) $q$,
    p_assignment, coalesce(quote_literal(p_team) || '::uuid', 'NULL'), p_kind, p_at, p_reason))
$$;
-- A request to submit doc-a, rolled back: the outcome, and on a request
-- whether its deadline is p_due and the click after it. The request is read
-- by a later statement than the one that wrote it, so it is visible.
CREATE FUNCTION pg_temp.request_rolled_back(p_actor text, p_due timestamptz) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_answer text;
  v_result text;
BEGIN
  BEGIN
    v_answer := pg_temp.ask(p_actor, $q$ SELECT outcome || coalesce(' ' || submission_request_id, '')
                                          FROM app.request_submission('doc-a', 1) $q$);
    SELECT concat_ws('|', split_part(v_answer, ' ', 1),
                     (SELECT q.due_at = p_due FROM evidence.submission_request q
                       WHERE q.id::text = split_part(v_answer, ' ', 2)),
                     (SELECT q.requested_at > q.due_at FROM evidence.submission_request q
                       WHERE q.id::text = split_part(v_answer, ' ', 2)))
      INTO v_result;
    RAISE EXCEPTION USING ERRCODE = 'ZT001', MESSAGE = v_result;
  EXCEPTION WHEN SQLSTATE 'ZT001' THEN
    v_result := SQLERRM;
  END;
  RETURN v_result;
END
$$;
-- The team's deadline and late exception as the request reads them, for one
-- student; 'null' for none.
CREATE FUNCTION pg_temp.team_due(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask_as('ductus_evidence', p_actor, 'SELECT app.team_effective_due_at({z1})::text'), 'null')
$$;
CREATE FUNCTION pg_temp.team_late(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask_as('ductus_evidence', p_actor, 'SELECT app.team_late_exception_until({z1})::text'), 'null')
$$;
CREATE FUNCTION pg_temp.due() RETURNS timestamptz LANGUAGE sql AS $$
  SELECT institution.effective_due_at(pg_temp.id('z1'), NULL)
$$;

-- Catalogue: forced RLS, owned by the identity role, no runtime role on the rows.
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
             FROM pg_class c WHERE c.oid = 'institution.team_deadline_grant'::regclass),
  't|t|ductus_identity', 'the team deadline grants belong to the identity role, with RLS forced');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence']) AS r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
  WHERE has_table_privilege(r, 'institution.team_deadline_grant', p)
), 'no runtime role reads or writes the team deadline grants directly');
SELECT is(
  (SELECT string_agg(f || ':' || has_function_privilege('ductus_app', f, 'EXECUTE'), ',' ORDER BY f)
     FROM unnest(ARRAY['institution.grant_team_deadline(uuid,uuid,text,timestamptz,text)',
                       'institution.team_deadline_grants(uuid)', 'institution.actor_team_work(uuid,uuid)',
                       'institution.team_due_at(uuid,uuid)']) AS f),
  'institution.actor_team_work(uuid,uuid):false,institution.grant_team_deadline(uuid,uuid,text,timestamptz,text):true,'
  'institution.team_deadline_grants(uuid):true,institution.team_due_at(uuid,uuid):false',
  'the web role calls the grant and the list; the helpers stay with the owner');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth']) AS r
  CROSS JOIN unnest(ARRAY['app.team_late_exception_until(uuid)', 'app.team_effective_due_at(uuid)']) AS f
  WHERE has_function_privilege(r, f, 'EXECUTE')
), 'the team''s late exception and deadline stay with the owners');
SELECT ok(has_function_privilege('ductus_evidence', 'app.team_late_exception_until(uuid)', 'EXECUTE'),
  'the request (the evidence role) reads the team''s late exception');
SELECT ok(NOT has_function_privilege('ductus_worker', 'institution.grant_team_deadline(uuid,uuid,text,timestamptz,text)', 'EXECUTE')
      AND NOT has_function_privilege('ductus_worker', 'institution.team_deadline_grants(uuid)', 'EXECUTE'),
  'no other runtime role grants or lists');

-- The teams: Ana, Dora and Nina; Boris alone. Ana's work becomes the team's
-- document at revision 1; then Nina leaves.
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'Ana creates a team');
SELECT is(pg_temp.code(s.who, format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.team_of('ana'))), 'ok',
  s.who || ' joins it')
FROM (VALUES ('dora'), ('nina')) AS s (who);
INSERT INTO ref SELECT 'team', pg_temp.team_of('ana')::text;
SELECT is(pg_temp.code('boris', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'Boris creates a team of his own');
INSERT INTO ref SELECT 'team_b', pg_temp.team_of('boris')::text;
SELECT is(pg_temp.ask('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, false) $$),
  'opened doc-a', 'Ana opens her work, now the team''s document');
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome::text FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', 'tx-ana-1', pg_temp.sha(repeat('a', 64)), pg_temp.sha('prvi odlomak'),
    pg_temp.descriptor('pkg-a', 'doc-a', 'seg-1', 1, 1, 1, repeat('1', 64), NULL, 123, 'session-ana')::text,
    repeat('1', 64), 'synthetic://pkg-a/tx-ana-1', 'prvi odlomak')),
  'reserved', 'Ana commits revision 1');
SELECT is(pg_temp.code('nina', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok', 'Nina leaves the team');

-- Z1 gets a version 3 whose deadline passed yesterday; every student
-- acknowledges it. Late submission is allowed by default; Vesna turns it off.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
) VALUES (pg_temp.id('z1'), 3, 'Z1', 'Upute za izmisljeni zadatak.', 'essay', now() - interval '2 days',
          now() - interval '1 day', 'partially_allowed', '{proofreading}', 'extended', true, pg_temp.id('vesna'));
UPDATE institution.assignment SET current_version = 3 WHERE id = pg_temp.id('z1');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 3, pg_temp.id(s), pg_temp.id('fak_a') FROM unnest(ARRAY['ana', 'dora', 'boris', 'nina']) AS s;
RESET ROLE;
SELECT is(pg_temp.ask('vesna', $$ SELECT late_submission_allowed::text FROM institution.set_late_submission_allowed({z1}, false) $$),
  'false', 'Vesna does not allow late submission on Z1');

-- Control: late, with no grant, the team's document is refused.
SELECT is(pg_temp.request_rolled_back('dora', pg_temp.due()), 'not_open',
  'late, with no grant, Dora''s request for the team''s document is refused');
SELECT is(pg_temp.team_late('dora'), 'null', 'the team has no late exception yet');

-- Invalid input is ZD422 before anything else.
SELECT is(pg_temp.grant('vesna', 'z1', NULL, 'late_exception', now() + interval '2 days'), 'ZD422', 'no team: ZD422');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'pause', now() + interval '2 days'), 'ZD422',
  'a kind outside the list: ZD422');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'late_exception', now() + interval '2 days', 'other'),
  'ZD422', 'a reason outside the list: ZD422');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'extension', 'infinity'), 'ZD422',
  'a time that is not finite: ZD422');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'extension', NULL), 'ZD422', 'no time: ZD422');

-- Who may grant: the teacher of Z1 for a team of Z1; everyone else the same refusal.
SELECT is(pg_temp.grant(c.actor, c.assignment, c.team, 'late_exception', now() + interval '2 days'), c.outcome,
  format('%s: %s', c.label, c.outcome))
FROM (VALUES
  ('marko', 'z1', pg_temp.id('team')::text, 'ZD403', 'Marko, the teacher of another course, grants Ana''s team'),
  ('marko', 'z2', pg_temp.id('team')::text, 'ZD403', 'Marko names Ana''s team on his own assignment Z2'),
  ('vesna', 'z1', '00000000-0000-4000-8000-00000000f00d', 'ZD403', 'Vesna names a team that does not exist'),
  ('vesna', 'z2', pg_temp.id('team')::text, 'ZD403', 'Vesna names Ana''s team on Z2'),
  ('ana', 'z1', pg_temp.id('team')::text, 'ZD403', 'Ana, a member, grants her own team'),
  ('dora', 'z1', pg_temp.id('team')::text, 'ZD403', 'Dora, a member, grants her own team'),
  ('petra', 'z1', pg_temp.id('team')::text, 'ZD403', 'Petra, of another institution, grants Ana''s team'),
  ('anon', 'z1', pg_temp.id('team')::text, 'ZD401', 'no session')
) AS c (actor, assignment, team, outcome, label);
SELECT is((SELECT count(*)::integer FROM institution.team_deadline_grant), 0, 'so no grant is written');

-- A member's own late exception does not let the team's document through.
SELECT is(pg_temp.code('vesna', $$ SELECT 1 FROM institution.grant_late_submission_exception({z1}, {dora},
  now() + interval '5 days', 'justified') $$), 'ok', 'Vesna gives Dora a late exception of her own');
SELECT is(pg_temp.request_rolled_back('dora', pg_temp.due()), 'not_open',
  'Dora''s own late exception does not let the team''s document through');

-- Another team's late exception does not count.
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team_b')::text, 'late_exception', now() + interval '2 days', 'technical'),
  'ok', 'Vesna gives Boris''s team a late exception');
SELECT is(pg_temp.request_rolled_back('dora', pg_temp.due()), 'not_open',
  'Boris''s team''s late exception does not let Ana''s team''s document through');
SELECT is(pg_temp.team_late('dora'), 'null', 'nor is it Ana''s team''s');

-- The team's late exception: not earlier than now, then honoured.
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'late_exception', now() - interval '1 hour'), 'ZD422',
  'a late exception that has already passed: ZD422');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'late_exception', now() + interval '2 days'), 'ok',
  'Vesna gives Ana''s team a late exception for two days');
SELECT is(pg_temp.team_late('dora'), (now() + interval '2 days')::text, 'Dora''s team has it');
SELECT is(pg_temp.team_late('ana'), (now() + interval '2 days')::text, 'so has Ana, the holder');
SELECT is(pg_temp.team_late('nina'), 'null', 'Nina, who left, has none');
SELECT is(pg_temp.team_late('boris'), (now() + interval '2 days')::text, 'Boris reads his own team''s');
SELECT is(pg_temp.request_rolled_back('dora', pg_temp.due()), 'requested|t|t',
  'with the team''s late exception Dora''s late request goes through, after the team''s deadline');
SELECT is(pg_temp.request_rolled_back('ana', pg_temp.due()), 'requested|t|t', 'and so does Ana''s');
SELECT is(pg_temp.request_rolled_back('nina', pg_temp.due()), 'unauthorized', 'Nina, who left, does not ask at all');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'late_exception', now() + interval '1 day'), 'ZD422',
  'a late exception not later than the team''s latest: ZD422');

-- The team's extension moves the team's deadline; Dora's own does not.
INSERT INTO institution.deadline_extension (institution_id, assignment_id, student_id, previous_due_at, due_at,
                                            reason_id, created_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), pg_temp.due(), now() + interval '10 days',
        'justified', pg_temp.id('vesna'));
SELECT is(pg_temp.team_due('dora'), pg_temp.due()::text, 'Dora''s own extension does not move the team''s deadline');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'extension', pg_temp.due()), 'ZD422',
  'an extension not later than the team''s deadline: ZD422');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'extension', now() + interval '3 days', 'agreement'), 'ok',
  'Vesna extends Ana''s team''s deadline by three days from now');
SELECT is((SELECT concat_ws('|', g.previous_at = pg_temp.due(), g.at = now() + interval '3 days', g.reason_id,
                            g.created_by = pg_temp.id('vesna'))
             FROM institution.team_deadline_grant g WHERE g.kind = 'extension'),
  't|t|agreement|t', 'the grant keeps the deadline it replaced, its time, reason and author');
SELECT is(pg_temp.team_due('dora'), (now() + interval '3 days')::text, 'Dora''s team''s deadline is the extension');
SELECT is(pg_temp.team_due('ana'), (now() + interval '3 days')::text, 'so is Ana''s');
SELECT is(pg_temp.team_due('nina'), pg_temp.due()::text, 'Nina, who left, keeps the assignment''s');
SELECT is(pg_temp.team_due('boris'), pg_temp.due()::text, 'Boris''s team keeps the assignment''s');
SELECT is(pg_temp.request_rolled_back('dora', now() + interval '3 days'), 'requested|t|f',
  'Dora''s request has the team''s extended deadline and is in time, not Dora''s own extension');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'extension', now() + interval '2 days'), 'ZD422',
  'an extension earlier than the team''s current one: ZD422');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team')::text, 'late_exception', now() + interval '3 days'), 'ZD422',
  'a late exception not later than the team''s extended deadline: ZD422');

-- The list: the teacher of Z1, the reason only on her own rows.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(concat_ws(':', kind, team_id = {team}, reason_id,
                                                              previous_at IS NOT NULL), ',' ORDER BY o.n)
                                    FROM institution.team_deadline_grants({z1}) WITH ORDINALITY AS o (id, team_id, kind,
                                         previous_at, at, reason_id, created_by, created_at, n) $$),
  'late_exception:f:technical:f,late_exception:t:justified:f,extension:t:agreement:t',
  'Vesna lists the grants of Z1, oldest first, with her reasons');
SELECT is(substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM institution.team_deadline_grants({z1})'), 1, 5), c.result,
  format('%s lists the team grants of Z1: %s', c.actor, c.result))
FROM (VALUES ('marko', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'), ('petra', 'ZD403'), ('anon', 'ZD401'))
  AS c (actor, result);
SELECT is(substr(pg_temp.ask('marko', 'SELECT count(*)::text FROM institution.team_deadline_grants({z2})'), 1, 5), '0',
  'Marko''s own assignment Z2 has no team grant');

-- A team with no member any more gets no new grant; its grants stay listed.
SELECT is(pg_temp.code('boris', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok', 'Boris leaves his team');
SELECT is(pg_temp.grant('vesna', 'z1', pg_temp.id('team_b')::text, 'late_exception', now() + interval '4 days'), 'ZD403',
  'a team with no current member: the same refusal');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.team_deadline_grants({z1})'), '3',
  'its grant stays in the list');

-- Append-only, even for the owner.
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ UPDATE institution.team_deadline_grant SET reason_id = 'technical' RETURNING 1 $$),
  'ZD403: team deadline grant is append-only', 'a grant is never changed');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ DELETE FROM institution.team_deadline_grant RETURNING 1 $$),
  'ZD403: team deadline grant is append-only', 'nor removed');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ TRUNCATE institution.team_deadline_grant $$),
  'ZD403: team deadline grant is append-only', 'nor emptied');

SELECT * FROM finish();
ROLLBACK;
