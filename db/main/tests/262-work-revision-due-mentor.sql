-- SRV-REVISION-DUE-404 (srv-revision-due-404): which branch gives the 404 of
-- GET /api/v1/works/{id}/revision-due on a student's work and on "Radovi uz
-- mentora" (app.read_work_revision_due, 20261220340000). It is the work that
-- was never submitted (an evidence.submission_request is made only by
-- app.request_submission), for its owner and for its mentor alike, as the
-- contract says. The mentor of a work of a mentorship is a teacher of its
-- assignment (institution.work_relation through the mentorship) and reads the
-- open return once the work is submitted and returned; no right is widened.
-- Personas of institution.inc and mentorship.inc: Ana writes zm1 under Marko
-- (ms1, open); Vesna teaches Ana's course but is not her mentor; Nina mentors
-- Boris without a confirmed teacher role. Everything below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
-- As 038: mentorship.inc writes an assignment before its first version.
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

CREATE FUNCTION pg_temp.val(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE FUNCTION pg_temp.due(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT CASE WHEN outcome <> ''ok'' THEN outcome ELSE concat_ws('' '', outcome, attempt, '
    || 'to_char(revision_due_at AT TIME ZONE ''UTC'', ''YYYY-MM-DD HH24:MI''), (returned_at IS NOT NULL)::text) END '
    || 'FROM app.read_work_revision_due(%L)', p_doc))
$$;

-- 1. Ana opens her mentored work; nothing is submitted yet.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))),
  'opened', 'fixture: Ana opens the work of her mentorship');
INSERT INTO ref
SELECT 'doc_m1', d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
 WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1');
INSERT INTO ref SELECT 'pkg_m1', id FROM evidence.package WHERE document_id = pg_temp.val('doc_m1');
SELECT is(pg_temp.call('ana', pg_temp.val('pkg_m1'), 'm-request-1',
    pg_temp.descriptor(p_package => pg_temp.val('pkg_m1'), p_document => pg_temp.val('doc_m1'), p_segment => 'segment-m-1'),
    0, evidence.revision_zero_document_v4(), repeat('d', 64), repeat('b', 64)),
  'reserved', 'fixture: Ana commits revision 1 of her mentored work');

-- 2. The branch of the 404: a work never submitted is not_found for the owner
-- and for the mentor, the same answer as an unknown work.
SELECT is(pg_temp.due(a.name, pg_temp.val('doc_m1')), 'not_found',
  a.name || ' reads not_found for a mentored work never submitted')
FROM (VALUES ('ana'), ('marko')) AS a (name);
SELECT is(pg_temp.due('marko', 'doc-nobody'), 'not_found', 'the same answer as for an unknown work');

-- 3. Submitted, not returned: ok with nothing open, for the owner and the mentor.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.request_submission(%L, 1)', pg_temp.val('doc_m1'))),
  'requested', 'fixture: Ana requests the submission of revision 1');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = pg_temp.val('doc_m1')), pg_temp.h('d'))),
  'recorded', 'fixture: her submission is recorded');
SELECT is(pg_temp.due(a.name, pg_temp.val('doc_m1')), 'ok false',
  a.name || ' reads no open return of the submitted mentored work')
FROM (VALUES ('ana'), ('marko')) AS a (name);

-- 4. The mentor returns it with a due date; both read the round and the date.
SELECT is(pg_temp.ask('marko', format(
    'SELECT outcome FROM app.return_work_for_revision(%L, %L, %L)',
    pg_temp.val('doc_m1'), 'Izmišljena uputa: doradi uvod.', '2027-02-01T09:30:00Z')),
  'returned', 'fixture: the mentor returns the work with a revision due date');
SELECT is(pg_temp.due(a.name, pg_temp.val('doc_m1')), 'ok 1 2027-02-01 09:30 true',
  a.name || ' reads the round and the due date of the mentored work')
FROM (VALUES ('ana'), ('marko')) AS a (name);

-- 5. Nobody else: a teacher of Ana's course who is not her mentor, a student of
-- the course, another mentor, the administrator and another institution.
SELECT is(pg_temp.due(a.name, pg_temp.val('doc_m1')), 'not_found', a.name || ' reads nothing of Ana''s mentored work')
FROM (VALUES ('vesna'), ('dora'), ('nina'), ('iva'), ('tomo')) AS a (name);

-- 6. The mentor without a confirmed teacher role reads nothing (the relation,
-- not the person, gives the right).
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher';
SELECT is(pg_temp.due('marko', pg_temp.val('doc_m1')), 'not_found',
  'the mentor whose teacher role is revoked reads not_found');

SELECT * FROM finish();
ROLLBACK;
