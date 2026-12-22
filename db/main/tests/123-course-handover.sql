-- DAN-351, M2.7-P04a (contract on #1836, c.6789848494; D-265 Q19): only an
-- administrator of the course's institution hands a held course over. One
-- transaction ends the previous holder, opens the new one, leaves one
-- append-only trail row and notifies the open students of the course, the
-- previous holder and the new one without a name or any content. A holder from
-- outside the course team is in 428-course-handover-outside-team.sql. Personas of institution.inc; nothing here is real.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- The fixture's assignment version 2 already notified; only handovers count here.
CREATE FUNCTION pg_temp.trail() RETURNS bigint
LANGUAGE sql STABLE AS $$ SELECT count(*) FROM audit.course_handover $$;
CREATE FUNCTION pg_temp.notified() RETURNS bigint
LANGUAGE sql STABLE AS $$ SELECT count(*) FROM institution.notification WHERE kind = 'course_handover' $$;
CREATE FUNCTION pg_temp.holders(p_course text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT string_agg(p.name || CASE WHEN h.valid_to IS NULL THEN '' ELSE '(ended)' END, ' '
                    ORDER BY h.valid_to IS NULL, h.valid_from, p.name)
  FROM institution.course_holder h JOIN person p ON p.id = h.user_id WHERE h.course_id = pg_temp.id(p_course)
$$;
-- A handover as p_actor, who was shown p_expected as the holder: the trail id is
-- read as "id", NULL as "null".
CREATE FUNCTION pg_temp.hand(p_actor text, p_course text, p_holder text, p_expected text DEFAULT '{vesna}') RETURNS text
LANGUAGE sql AS $$
  SELECT regexp_replace(pg_temp.ask(p_actor, format(
    'SELECT coalesce(institution.hand_over_course(%s, %s, %s)::text, ''null'')', p_course, p_holder, p_expected)),
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', 'id')
$$;
-- The row lock on Iva's active administrator row, from the infomask of its
-- live tuple, as role_lock in 038: HEAP_XMAX_SHR_LOCK is 0x50,
-- HEAP_XMAX_KEYSHR_LOCK 0x10; a lock from a subtransaction makes xmax a
-- MultiXact (0x1000), whose members carry the modes.
CREATE EXTENSION IF NOT EXISTS pageinspect;
CREATE FUNCTION pg_temp.admin_lock() RETURNS text
LANGUAGE sql VOLATILE AS $$
  SELECT CASE WHEN i.t_infomask & 4096 <> 0 THEN (
                SELECT CASE WHEN bool_or(x.mode = 'sh') THEN 'share'
                            WHEN bool_or(x.mode = 'keysh') THEN 'key share'
                            ELSE 'none' END
                  FROM pg_get_multixact_members(i.t_xmax) x)
              WHEN i.t_infomask & 80 = 80 THEN 'share'
              WHEN i.t_infomask & 80 = 16 THEN 'key share'
              ELSE 'none' END
    FROM institution.institution_role r
    CROSS JOIN LATERAL heap_page_items(get_raw_page('institution.institution_role', (r.ctid::text::point)[0]::integer)) i
   WHERE r.user_id = pg_temp.id('iva') AND r.role = 'admin' AND r.revoked_at IS NULL
     AND i.lp = (r.ctid::text::point)[1]::integer
$$;

-- Setup. Vesna names herself the first holder of K1, which a course teacher
-- still may. Marko is a group teacher of K1 and not yet on its course team.
-- Nina (unconfirmed) is on the team. Iva gets a confirmed teacher role and a
-- place on the team, so that only the rule against handing to oneself stops
-- her. Boris was a student of K1 and left it.
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$), 'ok',
  'a course teacher still names the first holder');
INSERT INTO ref VALUES ('ga', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa A') $$));
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_teacher({ga}, {marko}) $$), 'ok',
  'Marko becomes a group teacher of K1');
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('iva'), 'teacher', now());
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(n), r
FROM (VALUES ('nina', 'teacher'), ('iva', 'teacher'), ('boris', 'student')) AS m (n, r);
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.remove_student({k1}, {boris})::text $$), 'true',
  'Boris leaves K1');

-- ARH-D4 (decision O8): Ana's and Dora's works on Z1, as the evidence role
-- writes them, started at now(), the instant every membership below begins.
-- Vesna also holds a co-mentor grant from Iva on Dora's work, a relation of its own.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
SELECT 'project-doc-' || o || '-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(o) FROM unnest('{ana,dora}'::text[]) o;
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
SELECT 'doc-' || o || '-z1', pg_temp.id('fak_a'), 'project-doc-' || o || '-z1', pg_temp.id(o), repeat('a', 64)
FROM unnest('{ana,dora}'::text[]) o;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
SELECT 'doc-' || o || '-z1', pg_temp.id('fak_a'), 0, pg_temp.id(o), repeat('a', 64) FROM unnest('{ana,dora}'::text[]) o;
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT matches(pg_temp.ask('iva', $$ SELECT institution.grant_work_access({z1}, {dora}, {vesna}, 'co_mentor', '{read_text}', NULL, now() + interval '30 days') $$),
  '^[0-9a-f-]{36}$', 'Iva, a teacher of K1, grants Vesna co-mentor reading of Dora''s work');
-- What p_actor reads of K1: the course, Z1, Ana's work and Dora's work
-- (through the course, or for Dora's also through a grant).
CREATE FUNCTION pg_temp.reads(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT concat_ws(' ',
    'course:' || (SELECT count(*) FROM institution.course WHERE id = {k1}),
    'z1:' || (SELECT count(*) FROM institution.assignment WHERE id = {z1}),
    'ana:' || institution.can('read', 'doc-ana-z1'),
    'dora:' || (institution.can('read', 'doc-dora-z1') OR institution.grant_can('read_text', 'doc-dora-z1'))) $q$)
$$;
SELECT is(pg_temp.reads('vesna'), 'course:1 z1:1 ana:true dora:true', 'before any handover Vesna reads K1, Z1 and both works');
SELECT is(pg_temp.reads('marko'), 'course:0 z1:0 ana:false dora:false', 'Marko, only a group teacher of K1, reads none of it');

-- The fixture's foreign keys leave KEY SHARE on the row; nothing holds it FOR SHARE yet.
SELECT isnt(pg_temp.admin_lock(), 'share', 'before any handover nothing holds Iva''s administrator row FOR SHARE');

-- Every refused class of caller and input: nothing is written by any of them.
SELECT is(pg_temp.hand(c.actor, c.course, c.holder, c.shown), c.expected, 'refused: ' || c.note)
FROM (VALUES
  (1, 'anon', '{k1}', '{marko}', '{vesna}', 'ZD401: not authenticated', 'a request without a session'),
  (2, 'ana', '{k1}', '{vesna}', '{vesna}', 'ZD403: forbidden', 'a student of the course'),
  (3, 'vesna', '{k1}', '{nina}', '{vesna}', 'ZD403: forbidden', 'the teacher and holder of the course'),
  (4, 'marko', '{k1}', '{vesna}', '{vesna}', 'ZD403: forbidden', 'a group teacher of the course'),
  (5, 'petra', '{k1}', '{vesna}', '{vesna}', 'ZD403: forbidden', 'a teacher of another institution'),
  (6, 'lea', '{k1}', '{vesna}', '{vesna}', 'ZD403: forbidden', 'the administrator of another institution'),
  (7, 'lea', '{k3}', '{lea}', '{vesna}', 'ZD403: forbidden', 'an administrator naming herself'),
  (8, 'iva', '{k1}', '{iva}', '{vesna}', 'ZD403: forbidden', 'an administrator naming herself, though a confirmed course teacher'),
  (9, 'iva', '{nobody}', '{vesna}', '{vesna}', 'ZD403: forbidden', 'a course that does not exist'),
  (10, 'iva', 'NULL', '{vesna}', '{vesna}', 'ZD403: forbidden', 'no course'),
  (11, 'iva', '{k3}', '{petra}', '{vesna}', 'ZD403: forbidden', 'a course of another institution'),
  (12, 'iva', '{k1}', 'NULL', '{vesna}', 'ZD422: invalid input', 'no holder'),
  (13, 'iva', '{k1}', '{nobody}', '{vesna}', 'ZD422: invalid input', 'a holder who does not exist'),
  (14, 'iva', '{k1}', '{ana}', '{vesna}', 'ZD422: invalid input', 'a student as holder'),
  (15, 'iva', '{k1}', '{boris}', '{vesna}', 'ZD422: invalid input', 'a former student as holder'),
  (16, 'iva', '{k1}', '{nina}', '{vesna}', 'ZD422: invalid input', 'a course teacher whose role nobody confirmed'),
  (17, 'iva', '{k1}', '{marko}', '{nina}', 'ZD409: conflict', 'a page that shows another holder'),
  (18, 'iva', '{k1}', '{petra}', '{vesna}', 'ZD422: invalid input', 'a teacher of another institution'),
  (19, 'iva', '{k1}', '{marko}', 'NULL', 'ZD409: conflict', 'a page that shows no holder'),
  (20, 'iva', '{k1}', '{nobody}', '{marko}', 'ZD409: conflict', 'a stale page is told so before its choice is looked at'),
  (21, 'lea', '{k1}', '{vesna}', '{marko}', 'ZD403: forbidden', 'a stranger never learns that the holder is another one'),
  (22, 'iva', '{k1}', '{vesna}', '{vesna}', 'null', 'the present holder again changes nothing')
) AS c (n, actor, course, holder, shown, expected, note)
ORDER BY c.n;
SELECT is(pg_temp.holders('k1'), 'vesna', 'Vesna is still the one holder of K1');
SELECT is(pg_temp.trail(), 0::bigint, 'no refused call left a trail row');
SELECT is(pg_temp.notified(), 0::bigint, 'no refused call notified anyone');

-- The handover. Marko joins the course team first.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher');

-- A handover that fails at its last write leaves nothing half done: Vesna
-- stays holder and on the team, Marko keeps his group place, no trail row,
-- no notification (O8).
CREATE FUNCTION public.arh_d4_fail() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'injected failure' USING ERRCODE = 'XX000'; END $$;
CREATE TRIGGER arh_d4_fail BEFORE INSERT ON audit.course_handover FOR EACH ROW EXECUTE FUNCTION public.arh_d4_fail();
SELECT is(pg_temp.hand('iva', '{k1}', '{marko}'), 'XX000: injected failure', 'a handover failing at the trail row is refused');
DROP TRIGGER arh_d4_fail ON audit.course_handover;
DROP FUNCTION public.arh_d4_fail();
SELECT is(pg_temp.holders('k1'), 'vesna', 'the failed handover left Vesna the one holder');
SELECT is(
  (SELECT string_agg(p.name, ' ' ORDER BY p.name) FROM institution.course_member m JOIN person p ON p.id = m.user_id
   WHERE m.course_id = pg_temp.id('k1') AND m.role = 'teacher' AND m.member_to IS NULL),
  'iva marko nina vesna', 'the failed handover ended no membership');
SELECT is(
  (SELECT count(*) FROM institution.seminar_group_teacher t
   WHERE t.course_id = pg_temp.id('k1') AND t.valid_to IS NULL),
  1::bigint, 'the failed handover ended no group place');
SELECT is(pg_temp.trail(), 0::bigint, 'the failed handover left no trail row');
SELECT is(pg_temp.notified(), 0::bigint, 'the failed handover notified nobody');
SELECT is(pg_temp.reads('vesna'), 'course:1 z1:1 ana:true dora:true', 'after the failed handover Vesna reads as before');
INSERT INTO ref VALUES ('h1', pg_temp.ask('iva', $$ SELECT institution.hand_over_course({k1}, {marko}, {vesna}) $$));
SELECT is((SELECT val FROM ref WHERE name = 'h1'), (SELECT id::text FROM audit.course_handover),
  'Iva hands K1 over to Marko and gets the trail row back');
-- The administrator row stays locked until the caller's transaction ends,
-- so a revocation started during the handover waits for it (c.6790658141).
SELECT is(pg_temp.admin_lock(), 'share', 'the handover holds Iva''s administrator row FOR SHARE, so revoking it waits');
SELECT is(pg_temp.holders('k1'), 'vesna(ended) marko', 'Vesna''s row stays, ended; Marko is the one open holder');
SELECT is(
  (SELECT p.name FROM institution.course_holder h JOIN person p ON p.id = h.assigned_by
   WHERE h.course_id = pg_temp.id('k1') AND h.valid_to IS NULL),
  'iva', 'the new holder row names the administrator');
SELECT ok(
  (SELECT n.valid_from >= o.valid_to FROM institution.course_holder n, institution.course_holder o
   WHERE n.course_id = pg_temp.id('k1') AND n.valid_to IS NULL AND o.course_id = n.course_id AND o.valid_to IS NOT NULL),
  'the new holder begins where the previous one ended');
SELECT is(
  (SELECT string_agg(f.name || '>' || t.name || ' by ' || a.name || ' in ' || (e.course_id = pg_temp.id('k1'))::text
                     || ' ' || (e.institution_id = pg_temp.id('fak_a'))::text, ', ')
   FROM audit.course_handover e
   JOIN person f ON f.id = e.from_holder_id JOIN person t ON t.id = e.to_holder_id JOIN person a ON a.id = e.actor_id),
  'vesna>marko by iva in true true', 'one trail row: from, to, who, which course and institution');
SELECT is(
  (SELECT string_agg(p.name, ' ' ORDER BY p.name) FROM institution.notification n JOIN person p ON p.id = n.recipient_id
   WHERE n.kind = 'course_handover'),
  'ana dora marko vesna', 'the open students of K1, the new and the previous holder are notified; not Boris who left, nor the other teachers, nor K3');
SELECT is(
  (SELECT count(*) FROM institution.notification n
   WHERE n.kind = 'course_handover' AND n.event_key = 'course_handover:' || (SELECT val FROM ref WHERE name = 'h1')
     AND n.target_id = pg_temp.id('k1') AND n.institution_id = pg_temp.id('fak_a') AND n.read_at IS NULL),
  4::bigint, 'each notification holds only the handover key and the course, unread');

-- O8: the same transaction ended Vesna's membership of K1; her row stays as
-- the record. She no longer reads K1, Z1 or Ana's work; Dora's work she
-- still reads through her own grant. Marko, the new holder, reads them.
SELECT is(
  (SELECT string_agg(p.name || CASE WHEN m.member_to IS NULL THEN '' ELSE '(ended)' END, ' ' ORDER BY p.name)
   FROM institution.course_member m JOIN person p ON p.id = m.user_id
   WHERE m.course_id = pg_temp.id('k1') AND m.role = 'teacher' AND p.name IN ('vesna', 'marko')),
  'marko vesna(ended)', 'O8: the handover ended Vesna''s membership of K1 and kept the row');
SELECT is(pg_temp.reads('vesna'), 'course:0 z1:0 ana:false dora:true',
  'O8: Vesna no longer reads K1, Z1 or Ana''s work; Dora''s work only through her grant');
SELECT is(pg_temp.reads('marko'), 'course:1 z1:1 ana:true dora:true', 'O8: Marko, the new holder, reads K1, Z1 and both works');

-- After a handover the course teacher cannot change the holder; the same
-- holder again is still a no-op for her.
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$),
  'ZD403: forbidden', 'the course teacher cannot take the course back');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {marko}) $$),
  'ZD403: forbidden', 'O8: off the course team, she cannot name even the present holder');
SELECT is(pg_temp.ask('marko', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {marko}) $$), 'ok',
  'naming the present holder again changes nothing');
SELECT is(pg_temp.holders('k1'), 'vesna(ended) marko', 'the holders of K1 are as the handover left them');

-- A course without a holder: the trail records no previous one. K2 has no
-- students, so only the new holder is notified.
SELECT is(pg_temp.hand('iva', '{k2}', '{marko}', 'NULL'), 'id', 'Iva makes Marko the holder of K2, which had none');
SELECT is(
  (SELECT (e.from_holder_id IS NULL)::text FROM audit.course_handover e WHERE e.course_id = pg_temp.id('k2')),
  'true', 'the trail row has no previous holder');
SELECT is(pg_temp.notified(), 5::bigint, 'a course without students and without a previous holder notifies only the new one');

-- The last barrier: a second open holder is refused by the index.
SELECT matches(pg_temp.ask_as('ductus_identity', 'anon', $q$
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES ({k1}, {fak_a}, {vesna}, {iva}, now()) RETURNING 'ok'
$q$), '^23505:', 'a second open holder cannot be written even by the owner');

-- The trail is append-only, also for its owner, and closed to every client.
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', c.stmt), 'ZD403: append-only row', 'trail: ' || c.note)
FROM (VALUES
  (1, $$ WITH x AS (UPDATE audit.course_handover SET actor_id = to_holder_id RETURNING 1) SELECT count(*) FROM x $$,
   'the owner cannot change a row'),
  (2, $$ WITH x AS (DELETE FROM audit.course_handover RETURNING 1) SELECT count(*) FROM x $$,
   'the owner cannot delete a row'),
  (3, $$ TRUNCATE audit.course_handover CASCADE $$, 'the owner cannot truncate, not even with what refers to it')
) AS c (n, stmt, note)
ORDER BY c.n;
-- Since 20261226490000 a membership refers to its handover, so PostgreSQL itself
-- refuses the plain form before the trigger is asked.
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', 'TRUNCATE audit.course_handover'),
  '0A000: cannot truncate a table referenced in a foreign key constraint', 'trail: the owner cannot truncate');
SELECT is(pg_temp.trail(), 2::bigint, 'both trail rows stay');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'audit.course_handover'::regclass),
  'RLS is enabled and forced on the trail');
SELECT bag_eq(
  $$ SELECT polname::text, polroles::regrole[]::text FROM pg_policy WHERE polrelid = 'audit.course_handover'::regclass $$,
  $$ VALUES ('course_handover_owner', '{ductus_identity}') $$, 'the only policy is the owner''s');
SELECT ok(NOT has_table_privilege(r, 'audit.course_handover', p), format('%s has no %s on the trail', r, p))
FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence']) AS r
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p;
SELECT matches(pg_temp.ask('iva', 'SELECT count(*) FROM audit.course_handover'), '^42501:',
  'the administrator reads no trail row through the application');
SELECT is(pg_temp.ask_as('ductus_worker', 'iva', $$ SELECT institution.hand_over_course({k1}, {vesna}, {marko})::text $$),
  '42501: permission denied for schema institution', 'the worker cannot hand a course over');

-- The notification store accepts the new kind only in its own shape.
SELECT is(left(pg_temp.ask_as('ductus_identity', 'anon', c.stmt), 5), c.expected, 'store: ' || c.note)
FROM (VALUES
  (1, $q$ INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
     VALUES ({fak_a}, {ana}, 'course_handover', 'course_handover:55555555-5555-4555-8555-555555555555:2',
             {k1}) RETURNING 'ok' $q$, '23514', 'a handover key with a version is rejected'),
  (2, $q$ INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
     VALUES ({fak_a}, {ana}, 'course_handover', 'comment_posted:55555555-5555-4555-8555-555555555555',
             {k1}) RETURNING 'ok' $q$, '23514', 'a handover with a key of another kind is rejected'),
  (3, $q$ INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
     VALUES ({fak_a}, {ana}, 'course_handover', 'course_handover:Vesna je otišla',
             {k1}) RETURNING 'ok' $q$, '23514', 'a handover key cannot carry text'),
  (4, $q$ INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
     VALUES ({fak_a}, {ana}, 'course_handover', 'course_handover:55555555-5555-4555-8555-555555555555',
             {k1}) RETURNING 'ok' $q$, 'ok', 'a well-formed handover key is stored')
) AS c (n, stmt, expected, note)
ORDER BY c.n;

-- An administrator whose role the operator revoked first hands nothing over:
-- the call that would have given K1 back to Vesna is refused and writes
-- nothing. A revocation that commits while the call waits for the role row
-- is the same case, since the row is checked again after the wait.
CREATE TEMP TABLE before_revoke AS SELECT pg_temp.trail() AS trail, pg_temp.notified() AS notified;
SELECT is(pg_temp.ask_as('ductus', 'anon', $$ SELECT institution.revoke_institution_admin({iva}, 'Zahtjev iva/2026')::text $$),
  'true', 'the operator revokes Iva''s administrator role');
SELECT is(pg_temp.hand('iva', '{k1}', '{vesna}', '{marko}'), 'ZD403: forbidden', 'refused: an administrator whose role was revoked');
SELECT is(pg_temp.holders('k1'), 'vesna(ended) marko', 'the revoked administrator did not change the holder');
SELECT is(pg_temp.trail(), (SELECT trail FROM before_revoke), 'the revoked administrator left no trail row');
SELECT is(pg_temp.notified(), (SELECT notified FROM before_revoke), 'the revoked administrator notified nobody');
-- Appointed again, she passes the check: the present holder again is a no-op.
SELECT is(pg_temp.ask_as('ductus', 'anon', $$ SELECT institution.appoint_institution_admin({iva}, 'Zahtjev iva/2027')::text $$),
  'true', 'the operator appoints Iva again');
SELECT is(pg_temp.hand('iva', '{k1}', '{marko}', '{marko}'), 'null', 'appointed again, Iva passes the check and changes nothing');

-- A holder whose teacher role was revoked cannot be handed the course.
SELECT is(pg_temp.ask('iva', $$ SELECT institution.revoke_teacher_role({vesna})::text $$), 'true',
  'Iva revokes Vesna''s teacher role');
SELECT is(pg_temp.hand('iva', '{k1}', '{vesna}', '{marko}'), 'ZD422: invalid input', 'refused: a teacher whose role was revoked');
SELECT is(pg_temp.holders('k1'), 'vesna(ended) marko', 'K1 keeps its holder');

SELECT * FROM finish();
ROLLBACK;
