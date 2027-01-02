-- ED-FAK-02 (20270102320000): Harvard and ISO 690 are styles of ours wherever a
-- style is named: the setting, a work template and a student's own choice.
-- K1/Z1 (fak-a) and K3/Z3 (fak-b) of institution.inc. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
SELECT no_plan();

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

-- 1. The student chooses while nobody else did; MLA is still no style.
SELECT is(pg_temp.ask('ana', format('SELECT app.set_work_citation_style(%L, %L)', pg_temp.val('doc_ana'), v.style)),
          'saved', 'a student chooses ' || v.style)
  FROM (VALUES ('harvard'), ('iso690')) AS v (style);
SELECT is((SELECT style FROM institution.work_citation_style_choice ORDER BY id DESC LIMIT 1), 'iso690',
  'and the choice is stored');
SELECT throws_ok(
  $$ INSERT INTO institution.work_citation_style_choice (institution_id, assignment_id, student_id, style)
     SELECT institution_id, assignment_id, student_id, 'mla' FROM institution.work_citation_style_choice LIMIT 1 $$,
  '23514', NULL, 'the column takes no other style');

-- 2. The setting of the institution, read by the student and the teacher.
SELECT isnt(pg_temp.ask('iva', format('SELECT settings.set_value(''institution'', NULL, ''citation.style'', %L)::text', '"harvard"')),
            NULL, 'the administrator sets harvard');
SELECT is(pg_temp.both('ana') || ' / ' || pg_temp.both('ana', ''), 'harvard | harvard / harvard | harvard',
  'the student and the teacher read harvard');
SELECT is(settings.institution_chosen_citation_style(pg_temp.id('fak_a'), NULL), 'harvard', 'and it is a choice');

-- 3. A work template names one of the two.
SELECT is(pg_temp.ask('lea', $$ SELECT app.publish_styled_work_template('essay', 0, '["title"]', '[{"title":"Uvod","hint":""}]', 'iso690')::text $$),
          '1', 'a template that names iso690');
SELECT is((SELECT chosen_citation_style FROM institution.work_template_version
            WHERE institution_id = pg_temp.id('fak_b') AND work_type = 'essay'), 'iso690', 'is stored with it');

SELECT * FROM finish();
ROLLBACK;
