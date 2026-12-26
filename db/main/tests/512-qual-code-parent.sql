-- STE-KOD-2-SRV: the hierarchy of the codebook of qualitative coding. A code stands
-- under another code of the same person's codebook or at the top; never under itself or
-- a code below it, never under a code of another student, of a teacher or of another
-- institution, and a refused parent does not say whose it was. The place in the codebook
-- stays the owner's. Personas of institution.inc: Ana and Dora students of K1, Boris in no
-- course, Vesna teacher of K1, Petra of another institution. Every text is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(47);

CREATE FUNCTION pg_temp.make(p_actor text, p_name text) RETURNS uuid
LANGUAGE sql AS $$ SELECT pg_temp.ask(p_actor, format('SELECT app.create_qual_code(%L, '''')', p_name))::uuid $$;
CREATE TEMP TABLE code (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO code VALUES ('a', pg_temp.make('ana', 'A'));
INSERT INTO code VALUES ('b', pg_temp.make('ana', 'B'));
INSERT INTO code VALUES ('c', pg_temp.make('ana', 'C'));
INSERT INTO code VALUES ('d', pg_temp.make('ana', 'D'));
INSERT INTO code VALUES ('dora', pg_temp.make('dora', 'Dora'));
INSERT INTO code VALUES ('boris', pg_temp.make('boris', 'Boris'));
INSERT INTO code VALUES ('vesna', pg_temp.make('vesna', 'Vesna'));
INSERT INTO code VALUES ('petra', pg_temp.make('petra', 'Petra'));
INSERT INTO code VALUES ('unknown', '00000000-0000-4000-8000-0000000000ff');

-- 'ok' or the whole refusal; the parent '' is the top.
CREATE FUNCTION pg_temp.put(p_actor text, p_code text, p_parent text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN r ELSE 'ok' END
    FROM (SELECT pg_temp.ask(p_actor, format('SELECT app.set_qual_code_parent(%L, %L)',
            (SELECT id FROM code WHERE k = p_code), (SELECT id FROM code WHERE k = p_parent))) AS r) x
$$;
-- The codebook as name, place and the name of the parent.
CREATE FUNCTION pg_temp.tree(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    WITH q AS MATERIALIZED (SELECT * FROM app.qual_codes())
    SELECT string_agg(q.name || q.ord || coalesce('<' || p.name, ''), ',' ORDER BY q.ord)
      FROM q LEFT JOIN q p ON p.id = q.parent_id $q$)
$$;

SELECT is(pg_temp.tree('ana'), 'A1,B2,C3,D4', 'a new code stands at the top');

-- The parent is of the same codebook.
SELECT is(pg_temp.put('ana', 'b', 'a'), 'ok', 'Ana puts B under A');
SELECT is(pg_temp.put('ana', 'c', 'b'), 'ok', 'and C under B');
SELECT is(pg_temp.put('ana', 'c', 'b'), 'ok', 'the same again changes nothing');
SELECT is(pg_temp.tree('ana'), 'A1,B2<A,C3<B,D4', 'the codebook says what stands under what, the places stay');
SELECT is(pg_temp.put('ana', 'd', p.k), 'ZD422: invalid input', format('Ana''s code cannot stand under a code that is not hers (%s)', p.k))
  FROM (VALUES ('dora'), ('boris'), ('vesna'), ('petra'), ('unknown')) AS p (k);

-- No loop, however long.
SELECT is(pg_temp.put('ana', 'a', p.k), 'ZD422: invalid input', format('A cannot stand under %s: a loop', p.k))
  FROM (VALUES ('a'), ('b'), ('c')) AS p (k);
SELECT is(pg_temp.tree('ana'), 'A1,B2<A,C3<B,D4', 'the refusals left the codebook as it was');

-- Whose code it is: nobody else puts it anywhere, whatever their role, and the refusal
-- is the one of a code that does not exist.
SELECT is(pg_temp.put(c.actor, 'd', c.parent), c.result, format('%s moves the code of Ana under %s: %s', c.actor, c.parent, c.result))
  FROM (VALUES ('dora', 'dora', 'ZD404: not found'), ('dora', '', 'ZD404: not found'), ('dora', 'a', 'ZD404: not found'),
               ('boris', 'boris', 'ZD404: not found'), ('boris', '', 'ZD404: not found'),
               ('vesna', 'vesna', 'ZD404: not found'), ('vesna', '', 'ZD404: not found'),
               ('petra', 'petra', 'ZD404: not found'), ('petra', '', 'ZD404: not found')) AS c (actor, parent, result);
SELECT is(left(pg_temp.put('anon', 'd', c.parent), 5), 'ZD401', format('without a session nothing moves (%s)', c.parent))
  FROM (VALUES ('a'), ('')) AS c (parent);
SELECT is(pg_temp.put('ana', 'unknown', 'a'), 'ZD404: not found', 'an unknown code is the same refusal');
SELECT is(pg_temp.put('ana', '', 'a'), 'ZD404: not found', 'and so is no code');
SELECT is(pg_temp.put('dora', 'dora', 'a'), 'ZD422: invalid input', 'Dora cannot put her code under one of Ana''s');
SELECT is(pg_temp.put('petra', 'petra', 'a'), 'ZD422: invalid input', 'nor can a person of another institution');
SELECT is(pg_temp.tree('ana'), 'A1,B2<A,C3<B,D4', 'Ana''s codebook is as it was');
SELECT is(pg_temp.tree('dora'), 'Dora1', 'and so is Dora''s');

-- A move in the codebook does not touch the hierarchy.
SELECT is(pg_temp.ask('ana', format('SELECT 1 FROM app.move_qual_code(%L, 1)', (SELECT id FROM code WHERE k = 'c'))), '1', 'Ana moves C to the first place');
SELECT is(pg_temp.tree('ana'), 'C1<B,A2,B3<A,D4', 'C still stands under B');

-- What stood under a deleted code goes up one level; nothing else is lost.
SELECT is(pg_temp.put('ana', 'd', 'b'), 'ok', 'D stands under B too');
SELECT is(pg_temp.ask('ana', format('SELECT app.delete_qual_code(%L, false)', (SELECT id FROM code WHERE k = 'b'))), '0', 'Ana deletes B');
SELECT is(pg_temp.tree('ana'), 'C1<A,A2,D3<A', 'C and D stand under A now');
SELECT is(pg_temp.ask('ana', format('SELECT app.delete_qual_code(%L, false)', (SELECT id FROM code WHERE k = 'a'))), '0', 'Ana deletes A');
SELECT is(pg_temp.tree('ana'), 'C1,D2', 'and then at the top');
SELECT is(pg_temp.put('ana', 'd', 'b'), 'ZD422: invalid input', 'a deleted code is no parent');
SELECT is(pg_temp.put('ana', 'd', 'c'), 'ok', 'D stands under C');
SELECT is(pg_temp.put('ana', 'd', ''), 'ok', 'and goes back to the top');
SELECT is(pg_temp.tree('ana'), 'C1,D2', 'the codebook is flat again');
-- What was below may now stand above.
SELECT is(pg_temp.put('ana', 'c', 'd'), 'ok', 'C stands under D');
SELECT is(pg_temp.put('ana', 'd', 'c'), 'ZD422: invalid input', 'and D no longer under C');

-- The table itself holds the owner and the institution, whoever writes it.
SELECT throws_ok(format('UPDATE institution.qual_code SET parent_id = %L WHERE id = %L',
    (SELECT id FROM code WHERE k = p.k), (SELECT id FROM code WHERE k = 'd')), '23503', NULL, format('the foreign key refuses a parent of %s', p.k))
  FROM (VALUES ('dora'), ('petra')) AS p (k);
SELECT throws_ok(format('UPDATE institution.qual_code SET parent_id = id WHERE id = %L', (SELECT id FROM code WHERE k = 'd')),
  '23514', NULL, 'and the check a code under itself');

SELECT * FROM finish();
ROLLBACK;
