-- ED-POB-142-SRV (20270101110000): a picture its author has marked as blurred. Who is not the author gets
-- the newest copy in place of the original, by id, in the list and so in every export; the author keeps
-- reading the original. A submission made before the copy is never changed, so the picture in it stays as
-- submitted; what is submitted after the copy shows the copy.
-- The database never says that the copy is blurred, only that its author marked it so.
-- K1/Z1 of institution.inc: Ana, Dora and Boris are students, Vesna teaches the course, Marko the group of
-- Ana and is her mentor on ZM1, Iva is an administrator. Every person, hash and file is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- The attachments: the letter of the hash, whose, of which assignment, which file.
CREATE TEMP TABLE file (name text, letter text, who text, work text, type text) ON COMMIT DROP;
INSERT INTO file VALUES
  ('first', 'a', 'ana', 'z1', 'image/png'), ('second', 'b', 'ana', 'z1', 'image/jpeg'),
  ('copy1', 'c', 'ana', 'z1', 'image/png'), ('copy2', 'd', 'ana', 'z1', 'image/jpeg'),
  ('copy3', 'e', 'ana', 'z1', 'image/png'), ('alone', 'f', 'ana', 'z1', 'image/png'),
  ('drawn', '1', 'ana', 'z1', 'image/svg+xml'), ('spare', '2', 'ana', 'z1', 'image/png'),
  ('dora1', '3', 'dora', 'z1', 'image/png'), ('dora2', '4', 'dora', 'z1', 'image/png'),
  ('mentor1', '5', 'ana', 'zm1', 'image/png'), ('mentor2', '6', 'ana', 'zm1', 'image/png'), ('mentor3', '9', 'ana', 'zm1', 'image/png'),
  ('boris1', '7', 'boris', 'z1', 'image/png'), ('boris2', '8', 'boris', 'z1', 'image/png');
GRANT SELECT ON file TO PUBLIC;
INSERT INTO ref SELECT name, gen_random_uuid()::text FROM file;
INSERT INTO ref VALUES ('unknown', gen_random_uuid()::text);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
INSERT INTO institution.work_attachment (id, institution_id, assignment_id, student_id, media_type, byte_size, sha256, storage_ref, created_at)
SELECT pg_temp.id(name), pg_temp.id('fak_a'), pg_temp.id(work), pg_temp.id(who), type, 100 + ascii(letter), repeat(letter, 64),
       'privitci/' || name, now() + ascii(letter) * interval '1 microsecond'
  FROM file;
INSERT INTO ref VALUES ('g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa 1') $$));
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$), 'ok', 'fixture: Marko teaches G1');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_student({g1}, {ana}) $$), 'ok', 'fixture: Ana joins G1');

CREATE FUNCTION pg_temp.short(r text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
$$;
CREATE FUNCTION pg_temp.blur(p_actor text, p_work text, p_copy text, p_original text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.short(pg_temp.ask(p_actor, format(
    'SELECT CASE WHEN created THEN ''new'' ELSE ''same'' END FROM institution.add_attachment_blur(%s, %s, %s)', p_work, p_copy, p_original)))
$$;
-- The file served: the letter of its hash, '*' when marked as blurred; its size and place must be of that file, its id the one asked for.
CREATE FUNCTION pg_temp.read(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.short(pg_temp.ask(p_actor, format(
    'SELECT left(r.sha256, 1) || CASE WHEN r.blurred THEN ''*'' ELSE '''' END
            || CASE WHEN r.id = {%1$s} AND r.byte_size = 100 + ascii(f.letter) AND r.media_type = f.type
                     AND r.storage_ref = ''privitci/'' || f.name THEN '''' ELSE '' mixed'' END
       FROM institution.read_work_attachment({%1$s}) r JOIN pg_temp.file f ON f.letter = left(r.sha256, 1)', p_name)))
$$;
-- The list: for every row the letter of its own hash and, when another file is served, '>' and that file.
CREATE FUNCTION pg_temp.list(p_actor text, p_work text, p_student text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.short(pg_temp.ask(p_actor, format(
    'SELECT string_agg(left(r.sha256, 1) || CASE WHEN f.letter <> left(r.sha256, 1) THEN ''>'' || f.letter ELSE '''' END
                       || CASE WHEN r.blurred THEN ''*'' ELSE '''' END
                       || CASE WHEN r.byte_size = 100 + ascii(f.letter) AND r.media_type = f.type THEN '''' ELSE '' mixed'' END, '' '' ORDER BY r.created_at, r.id)
       FROM institution.work_attachments(%s, %s) r JOIN pg_temp.file f ON ''privitci/'' || f.name = r.storage_ref', p_work, p_student)))
$$;
CREATE FUNCTION pg_temp.mine(p_actor text, p_work text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.short(pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(c.name || ''<'' || coalesce(o.name, ''-'') || CASE WHEN m.original_in_submission THEN ''!'' ELSE '''' END, '' '' ORDER BY m.created_at, c.name), ''-'')
       FROM institution.my_attachment_blurs(%s) m JOIN pg_temp.ref_name c ON c.id = m.copy_id::text
       LEFT JOIN pg_temp.ref_name o ON o.id = m.original_id::text', p_work)))
$$;
CREATE TEMP TABLE ref_name ON COMMIT DROP AS SELECT r.name, r.val AS id FROM ref r JOIN file USING (name);
GRANT SELECT ON ref_name TO PUBLIC;

-- 1. Catalogue: the table, its RLS, who may call what.
SELECT table_owner_is('institution', 'work_attachment_blur', 'ductus_identity', 'the owner role owns the rows');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'institution.work_attachment_blur'::regclass),
  'ENABLE and FORCE ROW LEVEL SECURITY');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
       FROM (SELECT rolname::text FROM pg_roles
              WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_app')
             UNION ALL SELECT 'public') AS r
      CROSS JOIN unnest(ARRAY['institution.add_attachment_blur(uuid,uuid,uuid)', 'institution.my_attachment_blurs(uuid)',
                              'institution.work_attachments(uuid,uuid)', 'institution.read_work_attachment(uuid)',
                              'institution.attachment_served(uuid,uuid[],uuid)']) f
      WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owner execute the functions');
SELECT ok(NOT has_function_privilege('ductus_app', f, 'EXECUTE'), 'the web role does not call ' || f)
  FROM unnest(ARRAY['institution.attachment_served(uuid,uuid[],uuid)', 'app.submitted_picture(uuid,uuid[],uuid,timestamptz)']) f;
SELECT is_empty(
  $$ SELECT rolname::text FROM pg_roles
      WHERE rolname LIKE 'ductus\_%' AND rolname NOT IN ('ductus_evidence', 'ductus_identity')
        AND NOT rolcanlogin AND has_function_privilege(oid, 'app.submitted_picture(uuid,uuid[],uuid,timestamptz)', 'EXECUTE') $$,
  'nor does any role but the two owners ask whether a submission holds a picture');

-- 2. Before any copy everyone who may read the work reads the original, unmarked.
SELECT is(pg_temp.read(a.who, 'first'), 'a', a.who || ' reads the picture as added') FROM (VALUES ('ana'), ('vesna'), ('marko')) AS a (who);

-- 3. Who may tie two attachments, and which ones.
SELECT is(pg_temp.blur(c.who, c.work, c.copy, c.original), c.said, format('%s: %s for %s on %s is %s', c.who, c.copy, c.original, c.work, c.said))
  FROM (VALUES
    ('anon', '{z1}', '{copy1}', '{first}', 'ZD401'), ('vesna', '{z1}', '{copy1}', '{first}', 'ZD403'), ('marko', '{z1}', '{copy1}', '{first}', 'ZD403'),
    ('dora', '{z1}', '{copy1}', '{first}', 'ZD403'), ('iva', '{z1}', '{copy1}', '{first}', 'ZD403'), ('tomo', '{z1}', '{copy1}', '{first}', 'ZD403'),
    ('ana', '{z1}', '{dora2}', '{first}', 'ZD403'), ('ana', '{z1}', '{copy1}', '{dora1}', 'ZD403'), ('ana', '{z1}', '{mentor2}', '{first}', 'ZD403'),
    ('ana', '{zm1}', '{copy1}', '{first}', 'ZD403'), ('ana', '{z1}', '{unknown}', '{first}', 'ZD403'), ('ana', '{z1}', '{copy1}', '{unknown}', 'ZD403'),
    ('ana', 'NULL', '{copy1}', '{first}', 'ZD403'), ('ana', '{z1}', 'NULL', '{first}', 'ZD422'), ('ana', '{z1}', '{first}', '{first}', 'ZD422'),
    ('ana', '{z1}', '{copy1}', '{drawn}', 'ZD422'), ('ana', '{z1}', '{drawn}', 'NULL', 'ZD422')
  ) AS c (who, work, copy, original, said);
SELECT is((SELECT count(*) FROM institution.work_attachment_blur), 0::bigint, 'a refusal writes nothing');

-- 4. The copy stands in for the original for everyone but the author.
SELECT is(pg_temp.blur('ana', '{z1}', '{copy1}', '{first}'), 'new', 'Ana ties a copy to the first picture');
SELECT is(pg_temp.blur('ana', '{z1}', '{copy1}', '{first}'), 'same', 'the same again changes nothing');
SELECT is(pg_temp.blur('ana', '{z1}', '{copy1}', c.original), 'ZD422', 'a copy keeps the original it was given: ' || c.original)
  FROM (VALUES ('{second}'), ('NULL')) AS c (original);
SELECT is(pg_temp.read(c.who, c.name), c.said, format('%s asks for %s: %s', c.who, c.name, c.said))
  FROM (VALUES ('ana', 'first', 'a'), ('ana', 'copy1', 'c*'), ('vesna', 'first', 'c*'), ('vesna', 'copy1', 'c*'), ('marko', 'first', 'c*'),
               ('vesna', 'second', 'b'), ('dora', 'first', 'ZD403'), ('dora', 'copy1', 'ZD403'), ('iva', 'first', 'ZD403'),
               ('tomo', 'first', 'ZD403'), ('lea', 'first', 'ZD403'), ('anon', 'first', 'ZD401')) AS c (who, name, said);
SELECT is(pg_temp.list('ana', '{z1}', 'NULL'), '1 2 a b c* d e f', 'Ana''s own list holds every file as it is');
SELECT is(pg_temp.list(a.who, '{z1}', '{ana}'), '1 2 a>c* b c* d e f', a.who || ' gets the copy under the original, in the list an export reads')
  FROM (VALUES ('vesna'), ('marko')) AS a (who);
SELECT is(pg_temp.list('dora', '{z1}', '{ana}'), 'ZD403', 'a classmate gets no list');

-- 5. Blurred again: the newest copy, also for who holds the id of the earlier one.
SELECT is(pg_temp.blur('ana', '{z1}', '{copy2}', '{copy1}'), 'ZD422', 'a copy that has an original is not an original itself');
SELECT is(pg_temp.blur('ana', '{z1}', '{first}', '{second}'), 'ZD422', 'an original does not become a copy');
SELECT is(pg_temp.blur('ana', '{z1}', '{copy2}', '{first}'), 'new', 'Ana ties a second copy to the first picture');
SELECT is(pg_temp.read('vesna', n.name), 'd*', 'Vesna asks for ' || n.name || ' and gets the newest copy') FROM (VALUES ('first'), ('copy1'), ('copy2')) AS n (name);
SELECT is(pg_temp.read('ana', 'copy1'), 'c*', 'Ana still reads the earlier copy');

-- 6. The original never left the device: the server holds the copy and says so.
SELECT is(pg_temp.blur('ana', '{z1}', '{alone}', 'NULL'), 'new', 'Ana marks a copy whose original she did not upload');
SELECT is(pg_temp.blur('ana', '{z1}', '{alone}', '{spare}'), 'ZD422', 'and does not add an original later');
SELECT is(pg_temp.read(a.who, 'alone'), 'f*', a.who || ' reads it, marked') FROM (VALUES ('ana'), ('vesna')) AS a (who);
SELECT is(pg_temp.blur('ana', '{z1}', '{copy3}', '{alone}'), 'new', 'such a copy can be blurred again');
SELECT is(pg_temp.read('vesna', 'alone'), 'e*', 'and is then replaced as an original is');

-- 7. The mentor, by the same rule.
SELECT is(pg_temp.read('marko', 'mentor1'), '5', 'the mentor reads the picture as added');
SELECT is(pg_temp.blur('ana', '{zm1}', '{mentor2}', '{mentor1}'), 'new', 'Ana ties a copy on the mentored work');
SELECT is(pg_temp.read('marko', 'mentor1'), '6*', 'the mentor gets the copy');
SELECT is(pg_temp.list('marko', '{zm1}', '{ana}'), '5>6* 6* 9', 'in the list too');
SELECT is(pg_temp.read('vesna', 'mentor1'), 'ZD403', 'the teacher of K1 reads neither');

-- 8. What a submission in force holds stays as submitted, when it was recorded before the picture was blurred.
CREATE FUNCTION pg_temp.submit(p_owner text, p_work text, p_body text, p_at timestamptz) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_doc text := 'doc-' || p_owner || '-' || p_work;
  v_hash text := encode(sha256(convert_to(p_body, 'UTF8')), 'hex');
  v_version integer := (SELECT current_version FROM institution.assignment WHERE id = pg_temp.id(p_work));
  v_due timestamptz;
  v_request uuid := gen_random_uuid();
BEGIN
  SELECT due_at INTO v_due FROM institution.assignment_version WHERE assignment_id = pg_temp.id(p_work) AND version_no = v_version;
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-' || v_doc, pg_temp.id('fak_a'), pg_temp.id(p_work), pg_temp.id(p_owner));
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
  VALUES (v_doc, pg_temp.id('fak_a'), 'project-' || v_doc, pg_temp.id(p_owner), 1, v_hash);
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
  VALUES (v_doc, pg_temp.id('fak_a'), 0, NULL, pg_temp.id(p_owner), v_hash), (v_doc, pg_temp.id('fak_a'), 1, 0, pg_temp.id(p_owner), v_hash);
  INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
  VALUES (v_doc, pg_temp.id('fak_a'), 1, p_body, v_hash, now());
  INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id, revision, content_hash, requested_at, due_at)
  VALUES (v_request, pg_temp.id('fak_a'), pg_temp.id(p_work), v_version, 'project-' || v_doc, v_doc, pg_temp.id(p_owner), 1, v_hash, now(), v_due);
  INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision, artifact_hash, requested_at, due_at, request_due_at, recorded_at)
  VALUES (v_request, pg_temp.id('fak_a'), pg_temp.id(p_owner), pg_temp.id(p_work), v_version, 1, v_hash, now(), v_due, v_due, p_at);
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
END $$;
CREATE FUNCTION pg_temp.text_with(VARIADIC p_names text[]) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'blockquote', 'content',
           jsonb_agg(jsonb_build_object('type', 'image', 'attachmentId', pg_temp.id(n))))))::text FROM unnest(p_names) n
$$;
-- Dora submits with her picture; a mention of an id outside a picture counts for nothing.
SELECT pg_temp.submit('dora', 'z1', pg_temp.text_with('dora1'), now());
SELECT is(pg_temp.blur('dora', '{z1}', '{dora2}', '{dora1}'), 'new', 'Dora ties a copy to a picture she has already submitted');
SELECT is(pg_temp.read('vesna', 'dora1'), '3', 'the teacher still reads what was submitted');
SELECT is(pg_temp.read('vesna', 'dora2'), '4*', 'and the copy as a copy');
SELECT is(pg_temp.list('vesna', '{z1}', '{dora}'), '3 4*', 'the list says the same');
SELECT is(pg_temp.mine('dora', '{z1}'), 'dora2<dora1!', 'Dora is told that a submission holds the original');
SELECT is(pg_temp.read('ana', 'dora1'), 'ZD403', 'a submission opens the picture to no one else');

-- The other order: Ana submits after both copies, and her text still names the original and the earlier copy.
SELECT pg_temp.submit('ana', 'z1', jsonb_set(pg_temp.text_with('copy1', 'first')::jsonb, '{note}', to_jsonb(pg_temp.id('second')))::text, clock_timestamp());
SELECT is(pg_temp.read(a.who, n.name), 'd*', format('submitted after the copies: %s asks for %s and gets the newest copy', a.who, n.name))
  FROM (VALUES ('vesna'), ('marko')) AS a (who), (VALUES ('copy1'), ('first'), ('copy2')) AS n (name);
SELECT is(pg_temp.list(a.who, '{z1}', '{ana}'), '1 2 a>d* b c>d* d* e* f>e*', 'nor is the original in the list of ' || a.who)
  FROM (VALUES ('vesna'), ('marko')) AS a (who);
SELECT is(pg_temp.read('ana', 'first'), 'a', 'Ana reads her original');
SELECT is(pg_temp.mine('ana', '{z1}'), 'copy1<first copy2<first alone<- copy3<alone', 'Ana is told that no reader sees the original');
SELECT is(pg_temp.mine(c.who, c.work), c.said, format('the list on %s for %s: %s', c.work, c.who, c.said))
  FROM (VALUES ('ana', '{zm1}', 'mentor2<mentor1'), ('boris', '{z1}', '-'), ('vesna', '{z1}', 'ZD403'), ('marko', '{z1}', 'ZD403'),
               ('tomo', '{z1}', 'ZD403'), ('iva', '{z1}', 'ZD403'), ('anon', '{z1}', 'ZD401'), ('ana', 'NULL', 'ZD403')) AS c (who, work, said);

-- Between two copies: the submitted earlier copy stays as submitted, the original is not opened by the same text.
SELECT pg_temp.submit('ana', 'zm1', pg_temp.text_with('mentor1', 'mentor2'), clock_timestamp());
SELECT is(pg_temp.blur('ana', '{zm1}', '{mentor3}', '{mentor1}'), 'new', 'Ana ties a newer copy after she submitted the earlier one');
SELECT is(pg_temp.read('marko', c.name), c.said, format('the mentor asks for %s: %s', c.name, c.said))
  FROM (VALUES ('mentor1', '9*'), ('mentor2', '6*'), ('mentor3', '9*')) AS c (name, said);
SELECT is(pg_temp.list('marko', '{zm1}', '{ana}'), '5>9* 6* 9*', 'the list says the same');

-- 9. A shared document: the picture is of the member who added it, the submission of the one who holds the document.
SELECT is(pg_temp.blur('boris', '{z1}', '{boris2}', '{boris1}'), 'new', 'Boris ties a copy to his picture');
SELECT is(pg_temp.read('vesna', 'boris1'), '8*', 'the teacher gets the copy while there is no document yet');
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
INSERT INTO ref VALUES ('team', gen_random_uuid()::text);
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES (pg_temp.id('team'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id(m), 'join', pg_temp.id('vesna'), 'teacher' FROM unnest(ARRAY['dora', 'boris']) m;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-dora-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id('dora'));
RESET ROLE;
SELECT is(pg_temp.read('vesna', 'boris1'), '8*', 'the teacher gets the copy of a member''s picture');
SELECT is(pg_temp.read('dora', 'boris1'), 'ZD403', 'another member reads neither, as before');
SELECT is(pg_temp.mine('boris', '{z1}'), 'boris2<boris1', 'the shared document was submitted without it');

-- 10. Withdrawn: the picture is no longer submitted, so the copy stands in again.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region)
VALUES ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1');
INSERT INTO evidence.signing_key (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-blur', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'), date_trunc('minute', now()) - interval '1 day');
INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id, withdrawn_at, due_at,
                                            key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
SELECT gen_random_uuid(), s.id, s.institution_id, s.principal_id, s.assignment_id, now(), now() + interval '1 day', 'key-blur', '1', now(), 'withdrawn',
       encode(sha256(convert_to('withdrawn', 'UTF8')), 'hex')
  FROM evidence.submission s WHERE s.principal_id = pg_temp.id('dora');
RESET ROLE;
SELECT is(pg_temp.read('vesna', 'dora1'), '4*', 'after the withdrawal the teacher gets the copy');
SELECT is(pg_temp.mine('dora', '{z1}'), 'dora2<dora1', 'and Dora is told so');

-- 11. Append-only, even for the owner role; a mistaken grant reaches no row; no read is logged.
SELECT throws_ok(s.sql, 'ZD403', NULL, s.label)
  FROM (VALUES ('UPDATE institution.work_attachment_blur SET original_id = NULL', 'no row is changed'),
               ('DELETE FROM institution.work_attachment_blur', 'no row is removed'),
               ('TRUNCATE institution.work_attachment_blur', 'the table is not truncated')) AS s (sql, label);
SELECT is(substr(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.work_attachment_blur'), 1, 5), '42501', 'the web role does not read the table');
GRANT SELECT, INSERT ON institution.work_attachment_blur TO ductus_app;
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.work_attachment_blur'), '0', 'mistaken grant: SELECT sees no row');
SELECT is(substr(pg_temp.ask('ana', 'INSERT INTO institution.work_attachment_blur (copy_id, institution_id) VALUES ({spare}, {fak_a})'), 1, 5), '42501',
  'mistaken grant: INSERT is refused by RLS');
SELECT is((SELECT count(*) FROM audit.access_log), 0::bigint, 'nothing here writes the access log');
SELECT ok(EXISTS (SELECT 1 FROM app.institution_exit_sources() s WHERE s::text LIKE '%institution.work_attachment_blur%'),
  'the rows leave with the institution');

SELECT * FROM finish();
ROLLBACK;
