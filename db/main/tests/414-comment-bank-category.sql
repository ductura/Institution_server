-- NTE-BAN-1-SRV (20261225500000): a category on an entry of the comment bank.
-- Null or one of structure, citation, language, content; only the author sets
-- it and reads it (D-130, C-23). The earlier forms of create and update leave
-- it alone. Every person and text below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- 1. The column: null by default, four values and nothing else.
SELECT col_is_null('collaboration', 'comment_template', 'category', 'the category may be null');
SELECT col_hasnt_default('collaboration', 'comment_template', 'category', 'the category has no default: none until the teacher picks one');

-- 2. Saving with a category; the listing carries it.
INSERT INTO ref SELECT 'c1', pg_temp.ask('vesna', $$ SELECT template_id FROM collaboration.create_comment_template('Navedite izvor.', 'must', NULL, 'citation') $$);
SELECT matches((SELECT val FROM ref WHERE name = 'c1'), '^[0-9a-f-]{36}$', 'Vesna saves an entry with a category');
INSERT INTO ref SELECT 'c2', pg_temp.ask('vesna', $$ SELECT template_id FROM collaboration.create_comment_template('Bez kategorije.', 'q', 'Oznaka', NULL) $$);
INSERT INTO ref SELECT 'c3', pg_temp.ask('vesna', $$ SELECT template_id FROM collaboration.create_comment_template('Stari oblik.', 'sugg') $$);
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(body || ':' || coalesce(category, '-'), ' / ' ORDER BY created_at, template_id) FROM collaboration.list_comment_templates() $$),
  'Navedite izvor.:citation / Bez kategorije.:- / Stari oblik.:-',
  'the listing carries the category; null without one and from the earlier form');
SELECT matches(pg_temp.ask('vesna', format($$ SELECT template_id FROM collaboration.create_comment_template('Tekst.', 'q', NULL, %L) $$, a.c)),
  '^[0-9a-f-]{36}$', format('category %s is accepted', a.c))
FROM (VALUES ('structure'), ('language'), ('content')) AS a (c);

-- 3. Refused input: a value outside the four, a case variant, an empty one.
SELECT is(pg_temp.ask('vesna', format($$ SELECT template_id FROM collaboration.create_comment_template('Tekst.', 'q', NULL, %L) $$, a.c)), 'ZD422: invalid input',
  format('category %L is refused', a.c))
FROM (VALUES ('grammar'), ('Citation'), (''), (' content')) AS a (c);

-- 4. Replacing: the new update sets or clears it, the earlier one keeps it.
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.update_comment_template({c2}, 'Sada jezik.', 'q', 'Oznaka', 'language')::text $$), '',
  'Vesna sets the category of an entry');
SELECT is(pg_temp.ask('vesna', $$ SELECT category FROM collaboration.list_comment_templates() WHERE template_id = {c2} $$), 'language', 'the category is stored');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.update_comment_template({c2}, 'Stari klijent.', 'q', NULL)::text $$), '',
  'the earlier four-argument update still replaces text, kind and label');
SELECT is(pg_temp.ask('vesna', $$ SELECT body || ':' || category FROM collaboration.list_comment_templates() WHERE template_id = {c2} $$),
  'Stari klijent.:language', 'and leaves the category as it was');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.update_comment_template({c2}, 'Bez.', 'q', NULL, NULL)::text $$), '',
  'a null category clears it');
SELECT is(pg_temp.ask('vesna', $$ SELECT category IS NULL FROM collaboration.list_comment_templates() WHERE template_id = {c2} $$), 'true', 'the category is gone');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.update_comment_template({c2}, 'T.', 'q', NULL, 'grammar') $$), 'ZD422: invalid input',
  'a category outside the four is refused on replace');
SELECT is(pg_temp.ask('vesna', $$ SELECT body FROM collaboration.list_comment_templates() WHERE template_id = {c2} $$), 'Bez.', 'a refused replacement changes nothing');

-- 5. Only the author: another teacher, the student, an administrator; no session.
SELECT is(pg_temp.ask(a.name, $$ SELECT collaboration.update_comment_template({c1}, 'Tuđe.', 'q', NULL, 'content') $$), 'ZD403: forbidden',
  a.name || ' cannot replace Vesna''s entry')
FROM (VALUES ('marko'), ('ana'), ('petra')) AS a (name);
SELECT is(pg_temp.ask('marko', $$ SELECT collaboration.update_comment_template({c1}, ' ', 'loud', NULL, 'grammar') $$), 'ZD403: forbidden',
  'another''s entry is refused before the input is looked at');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_comment_templates() WHERE template_id = {c1} $$), '0',
  a.name || ' does not see Vesna''s entry or its category')
FROM (VALUES ('marko'), ('ana'), ('petra')) AS a (name);
SELECT is(pg_temp.ask('ana', $$ SELECT template_id FROM collaboration.create_comment_template('Studentica.', 'q', NULL, 'content') $$), 'ZD403: forbidden',
  'a student saves no entry');
SELECT matches(pg_temp.ask('anon', $$ SELECT template_id FROM collaboration.create_comment_template('T.', 'q', NULL, 'content') $$), '^ZD401',
  'saving needs a session');
SELECT matches(pg_temp.ask('anon', $$ SELECT collaboration.update_comment_template({c1}, 'T.', 'q', NULL, NULL) $$), '^ZD401',
  'replacing needs a session');

-- 6. The web role reaches the table only through the functions.
SELECT is_empty(
  $$ SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) AS p
      WHERE has_column_privilege('ductus_app', 'collaboration.comment_template', 'category', p) $$,
  'the web role neither reads nor writes the category directly');

SELECT * FROM finish();
ROLLBACK;
