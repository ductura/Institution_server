-- OC-85 and IDN-6-SRV: app.fresh_second_factor_refusal() asks a person with an
-- active second factor for a confirmation at most 15 minutes old, and a change
-- of a grade already published asks it after every other refusal. A person with
-- no factor is not asked, unless their institution requires it of its teachers.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.fresh(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, 'SELECT app.fresh_second_factor_refusal()'), 'may go on')
$$;
-- An active factor of the person; 'webauthn' is a security key.
CREATE FUNCTION pg_temp.enrol(p_actor text, p_kind text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_kind = 'totp' THEN
    INSERT INTO identity.totp_credential
      (id, user_id, institution_id, secret_ciphertext, secret_nonce, confirmed_at, last_step)
    SELECT gen_random_uuid(), u.id, u.institution_id, decode(repeat('aa', 36), 'hex'),
           decode(repeat('bb', 12), 'hex'), clock_timestamp(), 1
      FROM identity.user_account u WHERE u.id = pg_temp.id(p_actor);
  ELSE
    INSERT INTO identity.webauthn_credential (user_id, institution_id, credential_id, public_key)
    SELECT u.id, u.institution_id, sha256(convert_to(p_actor, 'UTF8')), '\x0586'
      FROM identity.user_account u WHERE u.id = pg_temp.id(p_actor);
  END IF;
END
$$;
-- The proof of the person's live session, p_age old. A security key's ends after 15
-- minutes by itself (the table's own rule), a TOTP proof lives as long as the session.
CREATE FUNCTION pg_temp.prove(p_actor text, p_kind text, p_age interval) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM identity.session_webauthn_confirmation f USING identity.session s
   WHERE s.id = f.session_id AND s.user_id = pg_temp.id(p_actor);
  INSERT INTO identity.session_webauthn_confirmation
    (session_id, institution_id, credential_id, factor_kind, confirmed_at, expires_at)
  SELECT s.id, s.institution_id,
         CASE p_kind WHEN 'totp' THEN (SELECT t.id FROM identity.totp_credential t WHERE t.user_id = s.user_id)
                     ELSE (SELECT w.id FROM identity.webauthn_credential w WHERE w.user_id = s.user_id) END,
         p_kind, statement_timestamp() - p_age,
         CASE p_kind WHEN 'totp' THEN s.expires_at ELSE statement_timestamp() - p_age + interval '15 minutes' END
    FROM identity.session s JOIN tok k ON s.token_hash = sha256(convert_to(k.token, 'UTF8'))
   WHERE k.name = p_actor;
END
$$;

-- Who may call what.
SELECT ok(has_function_privilege('ductus_app', 'app.fresh_second_factor_refusal()', 'EXECUTE')
          AND NOT has_function_privilege('ductus_auth', 'app.fresh_second_factor_refusal()', 'EXECUTE')
          AND NOT has_function_privilege('public', 'app.fresh_second_factor_refusal()', 'EXECUTE'),
  'the check belongs to the application');
SELECT is_empty($$ SELECT r.rolname FROM pg_roles r
                    WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper AND r.rolname <> 'ductus_identity'
                      AND has_function_privilege(r.rolname,
                        'identity.second_factor_confirmed_since(identity.session,timestamptz,timestamptz)', 'EXECUTE') $$,
  'the helper is private to the identity owner');
SELECT is(left(pg_temp.fresh(a.name), 5), 'ZD401', a.name || ' session: no answer')
  FROM (VALUES ('anon'), ('unknown'), ('closed'), ('expired')) a (name);

-- No factor: nobody is asked, whatever the role.
SELECT is(pg_temp.fresh(a.name), 'may go on', a.name || ' with no factor is not asked')
  FROM (VALUES ('ana'), ('vesna'), ('marko'), ('nina'), ('iva'), ('petra')) a (name);

-- A factor: the confirmation counts for 15 minutes, for both kinds and every role.
SELECT pg_temp.enrol('ana', 'webauthn'), pg_temp.enrol('vesna', 'totp'), pg_temp.enrol('iva', 'totp'),
       pg_temp.enrol('marko', 'webauthn');
SELECT is(pg_temp.fresh(a.name), 'second_factor_required', a.name || ' with a factor and no confirmation is asked')
  FROM (VALUES ('ana'), ('vesna'), ('iva'), ('marko')) a (name);
SELECT pg_temp.prove(a.name, a.kind, interval '14 minutes 30 seconds')
  FROM (VALUES ('ana', 'webauthn'), ('vesna', 'totp'), ('iva', 'totp'), ('marko', 'webauthn')) a (name, kind);
SELECT is(pg_temp.fresh(a.name), 'may go on', a.name || ' confirmed less than 15 minutes ago')
  FROM (VALUES ('ana'), ('vesna'), ('iva'), ('marko')) a (name);
SELECT pg_temp.prove(a.name, a.kind, interval '15 minutes')
  FROM (VALUES ('ana', 'webauthn'), ('vesna', 'totp'), ('iva', 'totp'), ('marko', 'webauthn')) a (name, kind);
SELECT is(pg_temp.fresh(a.name), 'second_factor_required', a.name || ' confirmed 15 minutes ago is asked again')
  FROM (VALUES ('ana'), ('vesna'), ('iva'), ('marko')) a (name);
SELECT is(pg_temp.ask('iva', $$ SELECT app.my_second_factor() ->> 'confirmed' $$), 'true',
  'the session itself stays confirmed: only the sensitive action asks');

-- A confirmation with a factor revoked since does not count; another factor is asked for.
SELECT pg_temp.prove('marko', 'webauthn', interval '1 minute');
SELECT pg_temp.enrol('marko', 'totp');
UPDATE identity.webauthn_credential SET revoked_at = clock_timestamp() WHERE user_id = pg_temp.id('marko');
SELECT is(pg_temp.fresh('marko'), 'second_factor_required', 'a confirmation with a revoked key does not count');
UPDATE identity.totp_credential SET revoked_at = clock_timestamp() WHERE user_id = pg_temp.id('marko');
SELECT is(pg_temp.fresh('marko'), 'may go on', 'with no factor left Marko is not asked');
-- A confirmation past its own end does not count either, however young.
SELECT pg_temp.prove('ana', 'webauthn', interval '2 minutes');
UPDATE identity.session_webauthn_confirmation f SET expires_at = clock_timestamp() - interval '1 second'
  FROM identity.session s WHERE s.id = f.session_id AND s.user_id = pg_temp.id('ana');
SELECT is(pg_temp.fresh('ana'), 'second_factor_required', 'an ended confirmation does not count');

-- The institution requires the factor of its teachers.
SELECT pg_temp.prove('iva', 'totp', interval '1 minute');
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_put(true)::text'), 'true', 'the setting is turned on');
SELECT is(pg_temp.fresh(a.name), a.expected, 'setting on: ' || a.name)
  FROM (VALUES ('marko', 'second_factor_enrolment_required'), ('nina', 'may go on'), ('dora', 'may go on'),
               ('petra', 'may go on')) a (name, expected);
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_put(false)::text'), 'true', 'the setting is turned off');

-- A published grade. Ana's doc-a on Z1 (K1, Vesna) is submitted.
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000586e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000586e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
CREATE FUNCTION pg_temp.put(p_actor text, p_grade text, p_reason text, p_publish boolean)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT collaboration.put_work_grade('doc-a', %L, %L, %L)::text $q$, p_grade, p_reason, p_publish));
$$;
CREATE FUNCTION pg_temp.shown() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(grade, ' ' ORDER BY recorded_at, id) FROM collaboration.work_grade
   WHERE document_id = 'doc-a' AND published
$$;

SELECT is(pg_temp.fresh('vesna'), 'second_factor_required', 'Vesna''s confirmation is older than 15 minutes');
SELECT is(pg_temp.put('vesna', '3', NULL, false), 'true', 'a draft grade is not asked for it');
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text
    FROM collaboration.publish_assessment('doc-a', 0, '[]', 'Izmišljeno obrazloženje.') $$),
  'true', 'the justification is published');
SELECT is(pg_temp.put('vesna', '3', NULL, true), 'true', 'nor is the first publication');
SELECT is(pg_temp.put('vesna', '3', NULL, true), 'false', 'nor the same grade again');
SELECT is(pg_temp.put('vesna', '4', 'Ponovni pregled.', false), 'true', 'nor a draft beside the published grade');
SELECT is(pg_temp.put('vesna', '4', NULL, true), 'ZD422: invalid input', 'the older refusals come first');
SELECT is(pg_temp.put(a.name, '4', 'Ispravak.', true), 'ZD403: forbidden',
  a.name || ', with no relation to the work, is refused as before')
  FROM (VALUES ('ana'), ('marko'), ('iva'), ('petra')) a (name);
CREATE TEMP TABLE before AS SELECT count(*) AS n FROM collaboration.work_grade;
SELECT is(pg_temp.put('vesna', '4', 'Ispravak.', true), 'ZD428: second_factor_required',
  'a change of the published grade asks for a fresh confirmation');
SELECT is(pg_temp.shown(), '3', 'and changes nothing the student sees');
SELECT is((SELECT count(*) FROM collaboration.work_grade), (SELECT n FROM before), 'and stores no row');
SELECT pg_temp.prove('vesna', 'totp', interval '1 minute');
SELECT is(pg_temp.put('vesna', '4', 'Ispravak.', true), 'true', 'after the confirmation the same change is stored');
SELECT is(pg_temp.shown(), '3 4', 'and the student sees it');

-- No factor: as before, until the institution requires it.
UPDATE identity.totp_credential SET revoked_at = clock_timestamp() WHERE user_id = pg_temp.id('vesna');
SELECT is(pg_temp.put('vesna', '5', 'Drugi ispravak.', true), 'true', 'a teacher with no factor changes it as before');
SELECT pg_temp.prove('iva', 'totp', interval '1 minute');
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_put(true)::text'), 'true', 'the setting is turned on');
SELECT is(pg_temp.put('vesna', '2', 'Treći ispravak.', true), 'ZD428: second_factor_enrolment_required',
  'a teacher who must have a factor and has none is asked to enrol one');
SELECT is(pg_temp.shown(), '3 4 5', 'and the published grade stays');

-- The factors themselves: with an active factor, each change asks for a confirmation
-- at most 15 minutes old; the first factor is enrolled without one.
CREATE FUNCTION pg_temp.auth(p_actor text, p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_auth', 'anon',
    replace(p_sql, '{h}', format('%L::bytea', sha256(convert_to(t.token, 'UTF8')))))
    FROM tok t WHERE t.name = p_actor
$$;
CREATE FUNCTION pg_temp.change(p_actor text, p_what text, p_id text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE p_what
    WHEN 'begin' THEN pg_temp.auth(p_actor, format(
      'SELECT identity.begin_totp_enrolment({h}, %L::uuid, %L::bytea, %L::bytea)::text',
      p_id, decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex')))
    WHEN 'confirm' THEN pg_temp.auth(p_actor, format(
      $q$ SELECT identity.confirm_totp_session({h}, %L::uuid, 10,
            ARRAY(SELECT sha256(convert_to('n' || i, 'UTF8')) FROM generate_series(1, 10) i)) $q$, p_id))
    WHEN 'codes' THEN pg_temp.auth(p_actor,
      $q$ SELECT identity.replace_totp_recovery_codes({h},
            ARRAY(SELECT sha256(convert_to('c' || i, 'UTF8')) FROM generate_series(1, 10) i))::text $q$)
    WHEN 'key' THEN left(pg_temp.ask(p_actor,
      $q$ SELECT CASE WHEN identity.add_webauthn_credential('\x5861', '\x0102', 0) IS NOT NULL THEN 'true' END $q$), 20)
  END
$$;
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_put(false)::text'), 'true', 'the setting is turned off');
DELETE FROM identity.totp_credential t USING (SELECT pg_temp.id('vesna') AS id) v WHERE t.user_id = v.id;
DELETE FROM identity.session_webauthn_confirmation f USING identity.session s
 WHERE s.id = f.session_id AND s.user_id = pg_temp.id('vesna');
SELECT is(pg_temp.change('vesna', 'begin', '00000000-0000-4000-8000-000000586f01'), 'true', 'the first factor is begun as before');
SELECT is(pg_temp.change('vesna', 'confirm', '00000000-0000-4000-8000-000000586f01'), 'enrolled', 'and confirmed as before');
SELECT pg_temp.prove('vesna', 'totp', interval '15 minutes');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.my_second_factor() ->> 'confirmed' $$), 'true', 'the session stays confirmed');
CREATE TEMP TABLE codes AS SELECT code_hash FROM identity.totp_recovery_code;
SELECT is(left(pg_temp.change('vesna', w.what, '00000000-0000-4000-8000-000000586f02'), 5), 'ZD403',
  w.what || ' asks for a confirmation younger than 15 minutes')
  FROM (VALUES ('codes'), ('begin'), ('key')) w (what);
SELECT set_eq('SELECT code_hash FROM identity.totp_recovery_code', 'SELECT code_hash FROM codes',
  'the recovery codes stay as they were');
SELECT pg_temp.prove('vesna', 'totp', interval '14 minutes 30 seconds');
SELECT is(pg_temp.change('vesna', w.what, '00000000-0000-4000-8000-000000586f02'), 'true', w.what || ' after a fresh confirmation')
  FROM (VALUES ('codes'), ('begin')) w (what);
UPDATE identity.session_webauthn_confirmation f SET confirmed_at = statement_timestamp() - interval '15 minutes'
  FROM identity.session s WHERE s.id = f.session_id AND s.user_id = pg_temp.id('vesna');
SELECT is(left(pg_temp.change('vesna', 'confirm', '00000000-0000-4000-8000-000000586f02'), 5), 'ZD403',
  'the replacement begun in time is not confirmed once the confirmation is 15 minutes old');
SELECT is((SELECT count(*)::integer FROM identity.totp_credential
            WHERE id = '00000000-0000-4000-8000-000000586f01' AND revoked_at IS NULL), 1, 'the factor in use stays');
UPDATE identity.session_webauthn_confirmation f SET confirmed_at = statement_timestamp() - interval '1 minute'
  FROM identity.session s WHERE s.id = f.session_id AND s.user_id = pg_temp.id('vesna');
SELECT is(pg_temp.change('vesna', 'key', NULL), 'true', 'a security key is added after a fresh confirmation');
SELECT is(pg_temp.change('vesna', 'confirm', '00000000-0000-4000-8000-000000586f02'), 'enrolled',
  'and the replacement is confirmed after one');

SELECT * FROM finish();
ROLLBACK;
