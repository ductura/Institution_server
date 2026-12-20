-- PAR-POR-KONTEKST-SRV (migration 20261226210000): a conversation may name the course or the work
-- it is about when it starts. Every member, the caller included, must have a relation to it (C-23);
-- otherwise, and for a course or work that is unknown or of another institution, the answer is the
-- same ZD404 as for an unknown account, at the same place of the path, and nothing is written.
-- Personas of institution.inc: Vesna teacher of K1, Marko teacher of K2 (fak-a), Ana and Dora
-- students in K1, Boris in no course, Iva administrator; Petra teacher of K3, Tomo student in K3
-- (fak-b). Added here: Ana's work on Z1 (doc-ctx-ana) and Tomo's on Z3 (doc-ctx-tomo). Synthetic
-- data only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-ctx-ana', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-ctx-tomo', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-ctx-ana', pg_temp.id('fak_a'), 'project-ctx-ana', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-ctx-tomo', pg_temp.id('fak_b'), 'project-ctx-tomo', pg_temp.id('tomo'), repeat('b', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-ctx-ana', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-ctx-tomo', pg_temp.id('fak_b'), 0, pg_temp.id('tomo'), repeat('b', 64));

CREATE FUNCTION pg_temp.code(p_answer text) RETURNS text LANGUAGE sql AS $$ SELECT split_part(p_answer, ':', 1) $$;
-- p_actor starts a conversation with p_others (an SQL array of placeholders) about p_course (an
-- SQL uuid or NULL) or p_work (an SQL text or NULL): the conversation id or "SQLSTATE: message".
CREATE FUNCTION pg_temp.try(p_actor text, p_others text, p_title text, p_course text, p_work text)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT conversation_id::text FROM institution.start_conversation(%s, %s, %L, %s, %s)',
    p_others, coalesce(quote_literal(p_title), 'NULL'), 'Izmišljeno: pitanje.', p_course, p_work))
$$;
-- As pg_temp.try, but rolled back: 'ok' or the error as "SQLSTATE: message".
CREATE FUNCTION pg_temp.start(p_actor text, p_others text, p_title text, p_course text, p_work text)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = (
      SELECT CASE WHEN a ~ '^[0-9a-f-]{36}$' THEN 'ok' ELSE a END
        FROM pg_temp.try(p_actor, p_others, p_title, p_course, p_work) a);
  EXCEPTION WHEN SQLSTATE 'P0099' THEN
    RETURN SQLERRM;
  END;
END
$$;
CREATE FUNCTION pg_temp.counts() RETURNS text LANGUAGE sql AS $$
  SELECT format('%s/%s/%s', (SELECT count(*) FROM institution.conversation),
                (SELECT count(*) FROM institution.conversation_member),
                (SELECT count(*) FROM institution.conversation_message))
$$;
CREATE FUNCTION pg_temp.contexts(p_actor text, p_ids text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(coalesce(course_id::text, '-') || '|' || coalesce(work_id, '-'), ',' ORDER BY conversation_id), '')
          FROM institution.my_conversation_contexts(%s) $q$, p_ids))
$$;

-- 0. Grants: the helper is the owner's alone; the web role starts and reads.
SELECT ok(NOT has_function_privilege('ductus_app',
            'institution.conversation_context_member(uuid,uuid,uuid,uuid,uuid)', 'EXECUTE')
          AND NOT has_function_privilege('public',
            'institution.conversation_context_member(uuid,uuid,uuid,uuid,uuid)', 'EXECUTE'),
  'the web role cannot ask the helper itself');
SELECT ok(has_function_privilege('ductus_app', 'institution.start_conversation(uuid[],text,text,uuid,text)', 'EXECUTE')
          AND NOT has_function_privilege('public', 'institution.start_conversation(uuid[],text,text,uuid,text)', 'EXECUTE'),
  'only the web role starts a conversation with a context');
SELECT ok(has_function_privilege('ductus_app', 'institution.my_conversation_contexts(uuid[])', 'EXECUTE')
          AND NOT has_function_privilege('public', 'institution.my_conversation_contexts(uuid[])', 'EXECUTE'),
  'only the web role reads the contexts');
SELECT is(pg_temp.code(pg_temp.ask('ana', $$ SELECT institution.conversation_context_member({ana}, {fak_a}, {k1}, NULL, NULL)::text $$)),
  '42501', 'calling the helper as the web role is refused');
SELECT is(pg_temp.counts(), '0/0/0', 'nothing yet');

-- 1. A course: every member must be a student of the course or of its teaching team.
SELECT is(pg_temp.start(c.actor, c.others, NULL, quote_literal(pg_temp.id(c.course)) || '::uuid', 'NULL'), c.result,
  format('%s with %s about %s: %s', c.actor, c.others, c.course, c.result))
FROM (VALUES
  ('ana', 'ARRAY[{vesna}]::uuid[]', 'k1', 'ok'),             -- student and teacher of K1
  ('vesna', 'ARRAY[{ana}, {dora}]::uuid[]', 'k1', 'ok'),     -- a group of K1
  ('ana', 'ARRAY[{dora}]::uuid[]', 'k1', 'ok'),              -- two students of K1
  ('ana', 'ARRAY[{boris}]::uuid[]', 'k1', 'ZD404: not found'),  -- Boris is in no course
  ('ana', 'ARRAY[{vesna}, {boris}]::uuid[]', 'k1', 'ZD404: not found'), -- one member is enough
  ('boris', 'ARRAY[{ana}]::uuid[]', 'k1', 'ZD404: not found'),  -- nor is the caller
  ('marko', 'ARRAY[{ana}]::uuid[]', 'k1', 'ZD404: not found'),  -- a teacher of another course
  ('iva', 'ARRAY[{ana}]::uuid[]', 'k1', 'ZD404: not found'),    -- the administrator alone is no relation
  ('ana', 'ARRAY[{vesna}]::uuid[]', 'k2', 'ZD404: not found'),  -- Ana is not in K2
  ('ana', 'ARRAY[{dora}]::uuid[]', 'k3', 'ZD404: not found'),   -- a course of another institution
  ('ana', 'ARRAY[{dora}]::uuid[]', 'nobody', 'ZD404: not found'), -- an unknown course
  ('tomo', 'ARRAY[{petra}]::uuid[]', 'k3', 'ok')             -- K3 within fak-b
) AS c (actor, others, course, result);
SELECT is(pg_temp.start('ana', 'ARRAY[{boris}]::uuid[]', NULL, '{k1}', 'NULL'),
          pg_temp.start('ana', 'ARRAY[{nobody}]::uuid[]', NULL, 'NULL', 'NULL'),
  'a member without a relation reads what an unknown account reads');
SELECT is(pg_temp.start('ana', 'ARRAY[{dora}]::uuid[]', NULL, '{nobody}', 'NULL'),
          pg_temp.start('ana', 'ARRAY[{nobody}]::uuid[]', NULL, 'NULL', 'NULL'),
  'and so does an unknown course');
SELECT is(pg_temp.counts(), '0/0/0', 'the cells left nothing behind');

-- 2. A work: its own student, or a teacher of the work. Ana's work is on Z1 of K1 (Vesna).
SELECT is(pg_temp.start(c.actor, c.others, NULL, 'NULL', quote_literal(c.work)), c.result,
  format('%s with %s about %s: %s', c.actor, c.others, c.work, c.result))
FROM (VALUES
  ('ana', 'ARRAY[{vesna}]::uuid[]', 'doc-ctx-ana', 'ok'),               -- the student and her teacher
  ('vesna', 'ARRAY[{ana}]::uuid[]', 'doc-ctx-ana', 'ok'),               -- the other way
  ('ana', 'ARRAY[{dora}]::uuid[]', 'doc-ctx-ana', 'ZD404: not found'),  -- a fellow student is no relation to the work
  ('vesna', 'ARRAY[{ana}, {dora}]::uuid[]', 'doc-ctx-ana', 'ZD404: not found'),
  ('dora', 'ARRAY[{vesna}]::uuid[]', 'doc-ctx-ana', 'ZD404: not found'), -- nor as the caller
  ('marko', 'ARRAY[{ana}]::uuid[]', 'doc-ctx-ana', 'ZD404: not found'), -- a teacher of another course
  ('iva', 'ARRAY[{ana}]::uuid[]', 'doc-ctx-ana', 'ZD404: not found'),   -- the administrator
  ('ana', 'ARRAY[{vesna}]::uuid[]', 'doc-ctx-tomo', 'ZD404: not found'), -- a work of another institution
  ('ana', 'ARRAY[{vesna}]::uuid[]', 'doc-nobody', 'ZD404: not found'),  -- an unknown work
  ('ana', 'ARRAY[{vesna}]::uuid[]', ' doc-ctx-ana', 'ZD404: not found'), -- an id that cannot be one
  ('ana', 'ARRAY[{vesna}]::uuid[]', '', 'ZD404: not found'),
  ('tomo', 'ARRAY[{petra}]::uuid[]', 'doc-ctx-tomo', 'ok')
) AS c (actor, others, work, result);
SELECT is(pg_temp.start('ana', 'ARRAY[{dora}]::uuid[]', NULL, 'NULL', quote_literal('doc-ctx-ana')),
          pg_temp.start('ana', 'ARRAY[{nobody}]::uuid[]', NULL, 'NULL', 'NULL'),
  'a member without a relation to the work reads what an unknown account reads');
SELECT is(pg_temp.start('ana', 'ARRAY[{vesna}]::uuid[]', NULL, 'NULL', quote_literal('doc-ctx-tomo')),
          pg_temp.start('ana', 'ARRAY[{nobody}]::uuid[]', NULL, 'NULL', 'NULL'),
  'and so does another institution''s work');
SELECT is(pg_temp.counts(), '0/0/0', 'the cells left nothing behind');

-- 3. Input first: both a course and a work, or invalid text, is ZD422 before any relation.
SELECT is(pg_temp.code(pg_temp.start('ana', 'ARRAY[{vesna}]::uuid[]', NULL, '{k1}', quote_literal('doc-ctx-ana'))),
  'ZD422', 'a course and a work at once is invalid input');
SELECT is(pg_temp.code(pg_temp.start('ana', 'ARRAY[{nobody}]::uuid[]', NULL, '{k1}', quote_literal('doc-ctx-ana'))),
  'ZD422', 'also with an unknown account: ZD422 comes before ZD404');
SELECT is(pg_temp.code(pg_temp.ask('ana', $$ SELECT conversation_id::text FROM institution.start_conversation(ARRAY[{boris}]::uuid[], NULL, E'\u200b', {k1}, NULL) $$)),
  'ZD422', 'invalid text with an unrelated member is ZD422');
SELECT is(pg_temp.code(pg_temp.start('anon', 'ARRAY[{vesna}]::uuid[]', NULL, '{k1}', 'NULL')),
  'ZD401', 'no session is ZD401');

-- 4. At the bound of new conversations a refused context is still ZD404: refused before the bound.
INSERT INTO institution.conversation (institution_id, kind, title, created_by)
SELECT pg_temp.id('fak_a'), 'group', 'Izmišljena grupa ' || g, pg_temp.id('dora') FROM generate_series(1, 30) g;
SELECT is(pg_temp.start('dora', 'ARRAY[{vesna}]::uuid[]', NULL, '{k1}', 'NULL'), 'ZD429: too many requests',
  'Dora is at her bound');
SELECT is(pg_temp.start('dora', 'ARRAY[{vesna}]::uuid[]', NULL, '{k2}', 'NULL'), 'ZD404: not found',
  'a course she is not in is still ZD404 at the bound');
SELECT is(pg_temp.start('dora', 'ARRAY[{vesna}]::uuid[]', NULL, 'NULL', quote_literal('doc-ctx-ana')), 'ZD404: not found',
  'and so is a work that is not hers');

-- 5. Stored and read back: one direct conversation per pair and context.
INSERT INTO ref SELECT 'plain', pg_temp.try('ana', 'ARRAY[{vesna}]::uuid[]', NULL, 'NULL', 'NULL');
INSERT INTO ref SELECT 'course', pg_temp.try('ana', 'ARRAY[{vesna}]::uuid[]', NULL, '{k1}', 'NULL');
INSERT INTO ref SELECT 'work', pg_temp.try('ana', 'ARRAY[{vesna}]::uuid[]', NULL, 'NULL', quote_literal('doc-ctx-ana'));
INSERT INTO ref SELECT 'group', pg_temp.try('vesna', 'ARRAY[{ana}, {dora}]::uuid[]', 'Izmišljena grupa K1', '{k1}', 'NULL');
SELECT is((SELECT count(DISTINCT val) FROM ref WHERE name IN ('plain', 'course', 'work', 'group')
            AND val ~ '^[0-9a-f-]{36}$'), 4::bigint,
  'without a context, about K1, about the work and the group of K1 are four conversations');
SELECT is(pg_temp.try('vesna', 'ARRAY[{ana}]::uuid[]', NULL, '{k1}', 'NULL'), pg_temp.id('course')::text,
  'starting the one about K1 again, from either side, takes the message there');
SELECT is(pg_temp.try('ana', 'ARRAY[{vesna}]::uuid[]', NULL, 'NULL', quote_literal('doc-ctx-ana')), pg_temp.id('work')::text,
  'and so does the one about the work');
SELECT is(pg_temp.try('vesna', 'ARRAY[{ana}]::uuid[]', NULL, 'NULL', 'NULL'), pg_temp.id('plain')::text,
  'and the one without a context');
SELECT is((SELECT array_agg(coalesce(c.context_course_id::text, '-') || '|' || coalesce(c.context_work_id, '-') ORDER BY c.created_at, c.id)
             FROM institution.conversation c WHERE c.id IN (pg_temp.id('plain'), pg_temp.id('course'), pg_temp.id('work'))),
  ARRAY['-|-', pg_temp.id('k1')::text || '|-', '-|doc-ctx-ana'], 'the context is stored as named');
SELECT is(pg_temp.contexts('ana', 'ARRAY[{plain}, {course}, {work}, {group}]::uuid[]'),
  (SELECT string_agg(v, ',' ORDER BY k) FROM (VALUES
     (pg_temp.id('course'), pg_temp.id('k1')::text || '|-'), (pg_temp.id('work'), '-|doc-ctx-ana'),
     (pg_temp.id('group'), pg_temp.id('k1')::text || '|-')) AS x (k, v)),
  'Ana reads the contexts of her own conversations; one without a context gives no row');
SELECT is(pg_temp.contexts('vesna', 'ARRAY[{course}, {work}]::uuid[]'),
  (SELECT string_agg(v, ',' ORDER BY k) FROM (VALUES
     (pg_temp.id('course'), pg_temp.id('k1')::text || '|-'), (pg_temp.id('work'), '-|doc-ctx-ana')) AS x (k, v)),
  'Vesna reads the same');
SELECT is(pg_temp.contexts('dora', 'ARRAY[{course}, {work}, {group}]::uuid[]'), pg_temp.id('k1')::text || '|-',
  'Dora reads only the group she is in');
SELECT is(pg_temp.contexts(c.actor, 'ARRAY[{course}, {work}, {group}]::uuid[]'), '',
  format('%s, no member, reads no context', c.actor))
FROM (VALUES ('marko'), ('iva'), ('boris'), ('petra'), ('tomo')) AS c (actor);
SELECT is(pg_temp.contexts('ana', 'ARRAY[{nobody}]::uuid[]'), '', 'an unknown id gives no row');
SELECT is(pg_temp.code(pg_temp.contexts('ana', 'NULL::uuid[]')), 'ZD422', 'no list is invalid input');
SELECT is(pg_temp.code(pg_temp.contexts('ana', 'ARRAY[NULL]::uuid[]')), 'ZD422', 'a null id is invalid input');
SELECT is(pg_temp.code(pg_temp.contexts('ana', '(SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 101))')),
  'ZD422', 'more than 100 ids are invalid input');
SELECT is(pg_temp.code(pg_temp.contexts('anon', 'ARRAY[{course}]::uuid[]')), 'ZD401', 'no session is ZD401');

-- 6. The context never changes, and a row cannot hold both.
SELECT throws_ok($$ UPDATE institution.conversation SET context_course_id = NULL WHERE id = pg_temp.id('course') $$,
  NULL, NULL, 'a conversation, its context included, is never changed');
SELECT throws_ok($$ INSERT INTO institution.conversation (institution_id, kind, title, created_by, context_course_id, context_work_id)
                    VALUES (pg_temp.id('fak_a'), 'group', NULL, pg_temp.id('ana'), pg_temp.id('k1'), 'doc-ctx-ana') $$,
  '23514', NULL, 'a conversation names at most one context');
SELECT throws_ok($$ INSERT INTO institution.conversation (institution_id, kind, title, created_by, context_course_id)
                    VALUES (pg_temp.id('fak_a'), 'group', NULL, pg_temp.id('ana'), pg_temp.id('k3')) $$,
  '23503', NULL, 'a course of another institution cannot be stored');

-- 7. messages.allow_from still decides who may start one; a context does not bypass it. Dora allows
-- staff only: Ana, a fellow student of K1, is refused a new conversation about K1, Vesna is not.
INSERT INTO settings.value (level, institution_id, user_id, key, value)
VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('dora'), 'messages.allow_from', '"staff"');
SELECT is(pg_temp.start('ana', 'ARRAY[{dora}]::uuid[]', NULL, '{k1}', 'NULL'), 'ZD404: not found',
  'Ana is refused by Dora''s setting, context or not');
SELECT is(pg_temp.start('vesna', 'ARRAY[{dora}]::uuid[]', NULL, '{k1}', 'NULL'), 'ok',
  'Vesna, her teacher, still reaches her about K1');

-- 8. A relation that ended closes the context: Dora leaves K1.
UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('dora') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.start('vesna', 'ARRAY[{dora}]::uuid[]', NULL, '{k1}', 'NULL'), 'ZD404: not found',
  'Dora, who left K1, can no longer be in a new conversation about it');
SELECT is(pg_temp.contexts('dora', 'ARRAY[{group}]::uuid[]'), pg_temp.id('k1')::text || '|-',
  'but she still reads the group she is in, and its context');

SELECT * FROM finish();
ROLLBACK;
