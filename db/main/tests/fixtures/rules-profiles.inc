-- FAK-3-SRV (20261227810000): invented Lekta profiles for the tests of the guidelines a work
-- follows, and the assignments of institution.inc as seminar papers. A setting or a choice names a
-- profile of institution.rules_profile, and a setting never reaches an essay (D-349).
INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org)
VALUES ('demo-test', 'Fakultet Demo (test)', 'demo-test.example', false);
INSERT INTO institution.rules_profile (id, unit_id, work_types, applied_to, confirmed)
SELECT id, 'demo-test', '{seminar_paper,bachelor_thesis,master_thesis}', '{}', true
  FROM unnest(ARRAY['demo-profil-a', 'demo-profil-b', 'demo-profil-c', 'demo-a', 'demo-b', 'demo-c']) id;
ALTER TABLE institution.assignment_version DISABLE TRIGGER USER;
UPDATE institution.assignment_version SET work_type = 'seminar_paper'
 WHERE assignment_id IN (pg_temp.id('z1'), pg_temp.id('z2'), pg_temp.id('z3'));
ALTER TABLE institution.assignment_version ENABLE TRIGGER USER;
