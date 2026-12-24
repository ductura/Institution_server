-- migrate:up
-- FAK-3-SRV, part 2a (attack plan Ductus#2098): the guidelines a work follows, decided in one place.
-- Nothing reads it yet; part 2b moves the readers of lekta.profile to it.
--
--   institution.rules_profile     the profiles of the served Lekta catalogue: the faculty each belongs
--                       to, the kinds of work it is written for, and the kinds for which every work
--                       of the faculty follows it by itself. The rows are those of
--                       server/domain/faculty-profiles; a test holds the two equal
--   institution.work_rules_of     the profile of one work, where it comes from, or why there is none
--
-- The order: the student's choice for the work; the institution's lekta.profile, where it fits; the
-- profile of the faculty that runs the course; none. The setting fits a kind of work it is written
-- for. Where several faculties share a home organisation it must also belong to the faculty of the
-- work, so one faculty's setting never reaches another's work. An essay and a short paper have no
-- guidelines of their own: those for a seminar paper are only offered, and the student decides (D-349).
--
-- The caller decides access and whose choice counts (p_principal_id, the person whose document it is).

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.rules_profile (
  id text PRIMARY KEY CHECK (char_length(id) <= 120 AND id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  unit_id text NOT NULL REFERENCES institution.faculty_unit (id),
  work_types text[] NOT NULL CHECK (
    array_position(work_types, NULL) IS NULL
    AND work_types <@ ARRAY['seminar_paper', 'bachelor_thesis', 'master_thesis', 'specialist_thesis', 'doctoral_thesis']),
  applied_to text[] NOT NULL CHECK (array_position(applied_to, NULL) IS NULL AND applied_to <@ work_types),
  -- False while Lekta has confirmed only a part of the profile.
  confirmed boolean NOT NULL
);
CREATE INDEX rules_profile_unit ON institution.rules_profile (unit_id);

ALTER TABLE institution.rules_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.rules_profile FORCE ROW LEVEL SECURITY;
CREATE POLICY rules_profile_owner ON institution.rules_profile
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.rules_profile FROM PUBLIC, ductus_app;

INSERT INTO institution.rules_profile (id, unit_id, work_types, applied_to, confirmed) VALUES
  ('adu-dramaturgija-diplomski', 'adu', '{master_thesis}', '{}', false),
  ('adu-kazalisna-rezija-diplomski', 'adu', '{master_thesis}', '{}', false),
  ('adu-montaza-diplomski', 'adu', '{master_thesis}', '{}', false),
  ('adu-produkcija-diplomski', 'adu', '{master_thesis}', '{}', false),
  ('adu-snimanje-diplomski', 'adu', '{master_thesis}', '{}', false),
  ('agr-diplomski', 'agr', '{master_thesis}', '{master_thesis}', false),
  ('agr-doktorski', 'agr', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('agr-zavrsni', 'agr', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('algebra-bernays-seminarski', 'algebra', '{seminar_paper}', '{}', false),
  ('algebra-diplomski', 'algebra', '{master_thesis}', '{}', true),
  ('algebra-diplomski-odnosi-s-javnoscu', 'algebra', '{master_thesis}', '{}', true),
  ('algebra-specijalisticki', 'algebra', '{specialist_thesis}', '{specialist_thesis}', true),
  ('algebra-zavrsni', 'algebra', '{bachelor_thesis}', '{}', true),
  ('alu-diplomski', 'alu', '{master_thesis}', '{}', false),
  ('alu-doktorski', 'alu', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('alu-grafika-diplomski', 'alu', '{master_thesis}', '{}', false),
  ('alu-kiparstvo-diplomski', 'alu', '{master_thesis}', '{}', false),
  ('alu-konzerviranje-diplomski', 'alu', '{master_thesis}', '{}', false),
  ('alu-konzerviranje-seminarski', 'alu', '{seminar_paper}', '{}', false),
  ('alu-novi-mediji-diplomski', 'alu', '{master_thesis}', '{}', false),
  ('alu-slikarstvo-diplomski', 'alu', '{master_thesis}', '{}', false),
  ('apuri-diplomski', 'apuri', '{master_thesis}', '{master_thesis}', true),
  ('apuri-zavrsni', 'apuri', '{bachelor_thesis}', '{bachelor_thesis}', true),
  ('arca-ikmp-seminarski', 'arca', '{seminar_paper}', '{}', false),
  ('arca-zavrsni', 'arca', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('arh-diplomski', 'arh', '{master_thesis}', '{}', false),
  ('arh-doktorski', 'arh', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('aspira-diplomski', 'aspira', '{master_thesis}', '{}', false),
  ('aspira-diplomski-en', 'aspira', '{master_thesis}', '{}', false),
  ('aspira-zavrsni', 'aspira', '{bachelor_thesis}', '{}', false),
  ('aspira-zavrsni-en', 'aspira', '{bachelor_thesis}', '{}', false),
  ('bak-diplomski', 'bak', '{master_thesis}', '{master_thesis}', false),
  ('bak-zavrsni', 'bak', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('biolos-diplomski', 'biolos', '{master_thesis}', '{master_thesis}', false),
  ('biolos-zavrsni', 'biolos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('biotech-diplomski', 'biotech', '{master_thesis}', '{master_thesis}', false),
  ('biotech-doktorski', 'biotech', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('biotech-zavrsni', 'biotech', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('cps-ekoinzenjerstvo-specijalisticki', 'cps', '{specialist_thesis}', '{}', false),
  ('dizajn-diplomski', 'arh', '{master_thesis}', '{}', false),
  ('effectus-diplomski', 'effectus', '{master_thesis}', '{master_thesis}', false),
  ('effectus-seminarski', 'effectus', '{seminar_paper}', '{seminar_paper}', false),
  ('effectus-zavrsni', 'effectus', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('efos-diplomski', 'efos', '{master_thesis}', '{master_thesis}', false),
  ('efos-doktorski', 'efos', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('efos-opci-akademski-rad', 'efos', '{seminar_paper}', '{}', false),
  ('efos-seminarski', 'efos', '{seminar_paper}', '{}', false),
  ('efos-specijalisticki', 'efos', '{specialist_thesis}', '{specialist_thesis}', false),
  ('efos-zavrsni', 'efos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('efri-diplomski', 'efri', '{master_thesis}', '{master_thesis}', false),
  ('efri-doktorski', 'efri', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('efri-specijalisticki', 'efri', '{specialist_thesis}', '{specialist_thesis}', false),
  ('efri-zavrsni', 'efri', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('efst-diplomski', 'efst', '{master_thesis}', '{master_thesis}', false),
  ('efst-opci-akademski-rad', 'efst', '{seminar_paper}', '{}', false),
  ('efst-seminarski', 'efst', '{seminar_paper}', '{}', false),
  ('efst-specijalisticki', 'efst', '{specialist_thesis}', '{specialist_thesis}', false),
  ('efst-zavrsni', 'efst', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('efzg-diplomski', 'efzg', '{master_thesis}', '{}', false),
  ('efzg-doktorski', 'efzg', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('efzg-seminarski', 'efzg', '{seminar_paper}', '{seminar_paper}', false),
  ('efzg-specijalisticki', 'efzg', '{specialist_thesis}', '{specialist_thesis}', false),
  ('efzg-strucni-racunovodstvo', 'efzg', '{master_thesis}', '{}', false),
  ('efzg-zavrsni', 'efzg', '{bachelor_thesis}', '{}', false),
  ('erf-diplomski', 'erf', '{master_thesis}', '{master_thesis}', false),
  ('erf-doktorski', 'erf', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('evtos-diplomski', 'evtos', '{master_thesis}', '{master_thesis}', false),
  ('evtos-zavrsni', 'evtos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fazos-diplomski', 'fazos', '{master_thesis}', '{master_thesis}', false),
  ('fazos-doktorski', 'fazos', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fazos-zavrsni', 'fazos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fbf-doktorski', 'fbf', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fbf-specijalisticki', 'fbf', '{specialist_thesis}', '{specialist_thesis}', false),
  ('fdmri-diplomski', 'fdmri', '{master_thesis}', '{master_thesis}', false),
  ('fdmri-zavrsni', 'fdmri', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fdmz-diplomski', 'fdmz', '{master_thesis}', '{master_thesis}', false),
  ('fer-diplomski', 'fer', '{master_thesis}', '{}', false),
  ('fer-doktorski', 'fer', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fer-seminarski', 'fer', '{seminar_paper}', '{}', false),
  ('fer-zavrsni', 'fer', '{bachelor_thesis}', '{}', false),
  ('ferit-diplomski', 'ferit', '{master_thesis}', '{master_thesis}', false),
  ('ferit-doktorski', 'ferit', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('ferit-zavrsni', 'ferit', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fesb-diplomski', 'fesb', '{master_thesis}', '{master_thesis}', false),
  ('fesb-zavrsni', 'fesb', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fetpu-diplomski', 'fetpu', '{master_thesis}', '{master_thesis}', false),
  ('fetpu-seminarski', 'fetpu', '{seminar_paper}', '{seminar_paper}', false),
  ('fetpu-zavrsni', 'fetpu', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('ffos-diplomski', 'ffos', '{master_thesis}', '{}', false),
  ('ffos-germanistika-diplomski', 'ffos', '{master_thesis}', '{}', false),
  ('ffos-germanistika-zavrsni', 'ffos', '{bachelor_thesis}', '{}', false),
  ('ffos-informatologija-diplomski', 'ffos', '{master_thesis}', '{}', false),
  ('ffos-informatologija-seminarski', 'ffos', '{seminar_paper}', '{}', false),
  ('ffos-informatologija-zavrsni', 'ffos', '{bachelor_thesis}', '{}', false),
  ('ffos-jezikoslovlje-doktorski', 'ffos', '{doctoral_thesis}', '{}', false),
  ('ffos-knjizevnost-doktorski', 'ffos', '{doctoral_thesis}', '{}', false),
  ('ffos-pedagogija-doktorski', 'ffos', '{doctoral_thesis}', '{}', false),
  ('ffos-povijest-diplomski', 'ffos', '{master_thesis}', '{}', false),
  ('ffos-povijest-zavrsni', 'ffos', '{bachelor_thesis}', '{}', false),
  ('ffos-psihologija-diplomski', 'ffos', '{master_thesis}', '{}', false),
  ('ffos-psihologija-zavrsni', 'ffos', '{bachelor_thesis}', '{}', false),
  ('ffos-zavrsni', 'ffos', '{bachelor_thesis}', '{}', false),
  ('ffpu-diplomski', 'ffpu', '{master_thesis}', '{master_thesis}', true),
  ('ffpu-zavrsni', 'ffpu', '{bachelor_thesis}', '{bachelor_thesis}', true),
  ('ffri-diplomski', 'ffri', '{master_thesis}', '{}', false),
  ('ffri-doktorski', 'ffri', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('ffri-germanistika-diplomski', 'ffri', '{master_thesis}', '{}', false),
  ('ffri-germanistika-seminarski', 'ffri', '{seminar_paper}', '{}', false),
  ('ffri-germanistika-zavrsni', 'ffri', '{bachelor_thesis}', '{}', false),
  ('ffri-kroatistika-zavrsni', 'ffri', '{bachelor_thesis}', '{}', false),
  ('ffri-kulturalni-diplomski', 'ffri', '{master_thesis}', '{}', false),
  ('ffri-pedagogija-seminarski', 'ffri', '{seminar_paper}', '{}', false),
  ('ffri-povum-diplomski', 'ffri', '{master_thesis}', '{}', false),
  ('ffri-povum-zavrsni', 'ffri', '{bachelor_thesis}', '{}', false),
  ('ffri-psihologija-diplomski', 'ffri', '{master_thesis}', '{}', false),
  ('ffri-zavrsni', 'ffri', '{bachelor_thesis}', '{}', false),
  ('ffrz-bakalaureatski', 'ffrz', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('ffrz-diplomski', 'ffrz', '{master_thesis}', '{master_thesis}', false),
  ('ffrz-doktorski', 'ffrz', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('ffst-diplomski', 'ffst', '{master_thesis}', '{master_thesis}', false),
  ('ffst-zavrsni', 'ffst', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('ffzg-arheologija-graduate', 'ffzg', '{master_thesis}', '{}', false),
  ('ffzg-arheologija-seminarski', 'ffzg', '{seminar_paper}', '{}', false),
  ('ffzg-doktorski', 'ffzg', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('ffzg-etnologija-graduate', 'ffzg', '{master_thesis}', '{}', false),
  ('ffzg-etnologija-seminarski', 'ffzg', '{seminar_paper}', '{}', false),
  ('ffzg-filozofija-diplomski', 'ffzg', '{master_thesis}', '{}', false),
  ('ffzg-informacijske-zavrsni', 'ffzg', '{bachelor_thesis}', '{}', false),
  ('ffzg-kroatistika-graduate', 'ffzg', '{master_thesis}', '{}', false),
  ('ffzg-lingvistika-diplomski', 'ffzg', '{master_thesis}', '{}', false),
  ('ffzg-pedagogija-graduate', 'ffzg', '{master_thesis}', '{}', false),
  ('ffzg-povijest-umjetnosti-diplomski', 'ffzg', '{master_thesis}', '{}', false),
  ('ffzg-psihologija-diplomski', 'ffzg', '{master_thesis}', '{}', false),
  ('ffzg-skandinavistika-seminarski', 'ffzg', '{seminar_paper}', '{}', false),
  ('ffzg-sociologija-diplomski', 'ffzg', '{master_thesis}', '{}', false),
  ('ffzg-svedski-zavrsni', 'ffzg', '{bachelor_thesis}', '{}', false),
  ('fgag-diplomski', 'fgag', '{master_thesis}', '{master_thesis}', false),
  ('fgag-doktorski', 'fgag', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fgag-zavrsni', 'fgag', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fhs-diplomski', 'fhs', '{master_thesis}', '{master_thesis}', false),
  ('fhs-doktorski', 'fhs', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fhs-povijest-seminarski', 'fhs', '{seminar_paper}', '{}', false),
  ('fhs-zavrsni', 'fhs', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fipu-diplomski', 'fipu', '{master_thesis}', '{master_thesis}', true),
  ('fipu-zavrsni', 'fipu', '{bachelor_thesis}', '{bachelor_thesis}', true),
  ('fizos-diplomski', 'fizos', '{master_thesis}', '{master_thesis}', false),
  ('fizri-diplomski', 'fizri', '{master_thesis}', '{master_thesis}', false),
  ('fizri-doktorski', 'fizri', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fizri-zavrsni', 'fizri', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fkit-diplomski', 'fkit', '{master_thesis}', '{master_thesis}', false),
  ('fkit-doktorski', 'fkit', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fkit-zavrsni', 'fkit', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fmtu-diplomski', 'fmtu', '{master_thesis}', '{master_thesis}', false),
  ('fmtu-doktorski', 'fmtu', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fmtu-zavrsni', 'fmtu', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('foi-diplomski', 'foi', '{master_thesis}', '{master_thesis}', false),
  ('foi-zavrsni', 'foi', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('foozos-diplomski', 'foozos', '{master_thesis}', '{master_thesis}', false),
  ('foozos-doktorski', 'foozos', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('foozos-vuoou-specijalisticki', 'foozos', '{specialist_thesis}', '{}', false),
  ('foozpu-diplomski', 'foozpu', '{master_thesis}', '{master_thesis}', false),
  ('foozpu-seminarski', 'foozpu', '{seminar_paper}', '{seminar_paper}', false),
  ('foozpu-zavrsni', 'foozpu', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('forenzika-diplomski', 'forenzika', '{master_thesis}', '{master_thesis}', false),
  ('fpz-diplomski', 'fpz', '{master_thesis}', '{master_thesis}', false),
  ('fpz-doktorski', 'fpz', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fpz-zavrsni', 'fpz', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fpzg-doktorski-politologija', 'fpzg', '{doctoral_thesis}', '{doctoral_thesis}', true),
  ('fpzg-mes-master-thesis', 'fpzg', '{master_thesis}', '{}', true),
  ('fpzg-nacionalna-sigurnost-diplomski', 'fpzg', '{master_thesis}', '{}', true),
  ('fpzg-novinarstvo-diplomski', 'fpzg', '{master_thesis}', '{}', true),
  ('fpzg-novinarstvo-zavrsni-av', 'fpzg', '{bachelor_thesis}', '{}', false),
  ('fpzg-novinarstvo-zavrsni-tekst', 'fpzg', '{bachelor_thesis}', '{}', true),
  ('fpzg-opci-akademski-rad', 'fpzg', '{seminar_paper}', '{seminar_paper}', false),
  ('fpzg-politologija-diplomski', 'fpzg', '{master_thesis}', '{}', true),
  ('fpzg-politologija-zavrsni', 'fpzg', '{bachelor_thesis}', '{}', true),
  ('fpzg-specijalisticki-odnosi-s-javnoscu', 'fpzg', '{specialist_thesis}', '{}', true),
  ('fpzg-specijalisticki-prilagodba-eu', 'fpzg', '{specialist_thesis}', '{}', true),
  ('fpzg-specijalisticki-sigurnosna-politika-rh', 'fpzg', '{specialist_thesis}', '{}', true),
  ('fpzg-specijalisticki-vanjska-politika-diplomacija', 'fpzg', '{specialist_thesis}', '{}', true),
  ('fpzpu-diplomski', 'fpzpu', '{master_thesis}', '{master_thesis}', false),
  ('fpzpu-zavrsni', 'fpzpu', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fsb-diplomski', 'fsb', '{master_thesis}', '{}', false),
  ('fsb-doktorski', 'fsb', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('fsb-opci-akademski-rad', 'fsb', '{seminar_paper}', '{}', false),
  ('fsb-polimeri-seminarski', 'fsb', '{seminar_paper}', '{}', false),
  ('fsb-specijalisticki', 'fsb', '{specialist_thesis}', '{specialist_thesis}', false),
  ('fsb-zavrsni', 'fsb', '{bachelor_thesis}', '{}', false),
  ('ftrr-diplomski', 'ftrr', '{master_thesis}', '{master_thesis}', false),
  ('ftrr-seminarski', 'ftrr', '{seminar_paper}', '{seminar_paper}', false),
  ('ftrr-zavrsni', 'ftrr', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('fzsri-diplomski', 'fzsri', '{master_thesis}', '{master_thesis}', false),
  ('fzsri-zavrsni', 'fzsri', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('geof-diplomski', 'geof', '{master_thesis}', '{master_thesis}', false),
  ('geof-doktorski', 'geof', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('geoteh-diplomski', 'geoteh', '{master_thesis}', '{master_thesis}', false),
  ('geoteh-doktorski', 'geoteh', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('geoteh-zavrsni', 'geoteh', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('grad-diplomski', 'grad', '{master_thesis}', '{master_thesis}', false),
  ('grad-doktorski', 'grad', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('grad-specijalisticki', 'grad', '{specialist_thesis}', '{specialist_thesis}', false),
  ('grad-zavrsni', 'grad', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('gradri-diplomski', 'gradri', '{master_thesis}', '{master_thesis}', false),
  ('gradri-doktorski', 'gradri', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('gradri-zavrsni', 'gradri', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('grafos-diplomski', 'grafos', '{master_thesis}', '{master_thesis}', false),
  ('grafos-zavrsni', 'grafos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('grf-diplomski', 'grf', '{master_thesis}', '{master_thesis}', false),
  ('grf-doktorski', 'grf', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('grf-zavrsni', 'grf', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('hks-diplomski', 'hks', '{master_thesis}', '{master_thesis}', false),
  ('hks-medicinski-specijalisticki', 'hks', '{specialist_thesis}', '{}', false),
  ('inf-diplomski', 'inf', '{master_thesis}', '{master_thesis}', false),
  ('inf-doktorski', 'inf', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('inf-zavrsni', 'inf', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('iv-diplomski', 'iv', '{master_thesis}', '{master_thesis}', false),
  ('iv-zavrsni', 'iv', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('kbf-diplomski', 'kbf', '{master_thesis}', '{master_thesis}', false),
  ('kbf-doktorski', 'kbf', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('kbf-zavrsni', 'kbf', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('kbfdj-diplomski', 'kbfdj', '{master_thesis}', '{master_thesis}', false),
  ('kbfst-diplomski', 'kbfst', '{master_thesis}', '{master_thesis}', false),
  ('kbfst-doktorski', 'kbfst', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('kemos-diplomski', 'kemos', '{master_thesis}', '{master_thesis}', false),
  ('kemos-zavrsni', 'kemos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('kif-diplomski', 'kif', '{master_thesis}', '{master_thesis}', false),
  ('kif-doktorski', 'kif', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('kif-specijalisticki', 'kif', '{specialist_thesis}', '{specialist_thesis}', false),
  ('kifos-diplomski', 'kifos', '{master_thesis}', '{master_thesis}', false),
  ('kifos-zavrsni', 'kifos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('kifst-diplomski', 'kifst', '{master_thesis}', '{}', false),
  ('kifst-doktorski', 'kifst', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('ktfst-diplomski', 'ktfst', '{master_thesis}', '{master_thesis}', false),
  ('ktfst-doktorski', 'ktfst', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('ktfst-zavrsni', 'ktfst', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('libertas-diplomski', 'libertas', '{master_thesis}', '{}', false),
  ('libertas-diplomski-en', 'libertas', '{master_thesis}', '{}', false),
  ('libertas-seminarski', 'libertas', '{seminar_paper}', '{seminar_paper}', false),
  ('libertas-zavrsni', 'libertas', '{bachelor_thesis}', '{}', false),
  ('libertas-zavrsni-en', 'libertas', '{bachelor_thesis}', '{}', false),
  ('logri-diplomski', 'logri', '{master_thesis}', '{master_thesis}', false),
  ('logri-seminarski', 'logri', '{seminar_paper}', '{}', false),
  ('mapu-glazbena-pedagogija-diplomski', 'mapu', '{master_thesis}', '{}', true),
  ('mapu-glazbena-pedagogija-zavrsni', 'mapu', '{bachelor_thesis}', '{}', true),
  ('math-uniri-diplomski', 'matematika', '{master_thesis}', '{}', true),
  ('math-uniri-diplomski-en', 'matematika', '{master_thesis}', '{}', true),
  ('math-uniri-zavrsni', 'matematika', '{bachelor_thesis}', '{bachelor_thesis}', true),
  ('mathos-diplomski', 'mathos', '{master_thesis}', '{master_thesis}', true),
  ('mathos-zavrsni', 'mathos', '{bachelor_thesis}', '{bachelor_thesis}', true),
  ('medri-doktorski', 'medri', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('medri-farmacija-diplomski', 'medri', '{master_thesis}', '{}', false),
  ('medri-medicina-diplomski', 'medri', '{master_thesis}', '{}', false),
  ('medri-menadzment-zdravstvo-specijalisticki', 'medri', '{specialist_thesis}', '{}', false),
  ('medri-promocija-zdravlja-specijalisticki', 'medri', '{specialist_thesis}', '{}', false),
  ('medri-psihijatrija-specijalisticki', 'medri', '{specialist_thesis}', '{}', false),
  ('medri-sanitarno-diplomski', 'medri', '{master_thesis}', '{}', false),
  ('mef-diplomski', 'mef', '{master_thesis}', '{master_thesis}', false),
  ('mef-doktorski', 'mef', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('mefos-diplomski', 'mefos', '{master_thesis}', '{master_thesis}', false),
  ('mefos-zavrsni', 'mefos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('mefst-diplomski', 'mefst', '{master_thesis}', '{master_thesis}', false),
  ('mefst-doktorski', 'mefst', '{doctoral_thesis}', '{}', false),
  ('mefst-tribe-doktorski', 'mefst', '{doctoral_thesis}', '{}', false),
  ('mev-diplomski', 'mev', '{master_thesis}', '{}', false),
  ('mev-zavrsni', 'mev', '{bachelor_thesis}', '{}', false),
  ('mev-zavrsni-drustveni', 'mev', '{bachelor_thesis}', '{}', false),
  ('mfpu-diplomski', 'mfpu', '{master_thesis}', '{master_thesis}', true),
  ('more-diplomski', 'more', '{master_thesis}', '{master_thesis}', false),
  ('more-zavrsni', 'more', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('muza-diplomski', 'muza', '{master_thesis}', '{master_thesis}', false),
  ('muza-doktorski', 'muza', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('mvi-diplomski', 'mvi', '{master_thesis}', '{master_thesis}', false),
  ('mvi-prijediplomski', 'mvi', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('mvi-seminarski', 'mvi', '{seminar_paper}', '{seminar_paper}', false),
  ('oss-diplomski', 'oss', '{master_thesis}', '{}', false),
  ('oss-specijalisticki', 'oss', '{specialist_thesis}', '{}', false),
  ('oss-zavrsni', 'oss', '{bachelor_thesis}', '{}', false),
  ('ozs-diplomski', 'ozs', '{master_thesis}', '{master_thesis}', false),
  ('ozs-zavrsni', 'ozs', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('par-diplomski', 'par', '{master_thesis}', '{master_thesis}', false),
  ('par-zavrsni', 'par', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('pbf-diplomski', 'pbf', '{master_thesis}', '{master_thesis}', false),
  ('pbf-doktorski', 'pbf', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('pfri-diplomski', 'pfri', '{master_thesis}', '{master_thesis}', false),
  ('pfri-doktorski', 'pfri', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('pfri-seminarski', 'pfri', '{seminar_paper}', '{}', false),
  ('pfri-zavrsni', 'pfri', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('pfst-diplomski', 'pfst', '{master_thesis}', '{master_thesis}', false),
  ('pfst-zavrsni', 'pfst', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('pmf-biologija-graduate', 'pmf', '{master_thesis}', '{}', false),
  ('pmf-biologija-zavrsni', 'pmf', '{bachelor_thesis}', '{}', false),
  ('pmf-doktorski', 'pmf', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('pmf-fizika-graduate', 'pmf', '{master_thesis}', '{}', false),
  ('pmf-geofizika-graduate', 'pmf', '{master_thesis}', '{}', false),
  ('pmf-geografija-diplomski', 'pmf', '{master_thesis}', '{}', false),
  ('pmf-geologija-graduate', 'pmf', '{master_thesis}', '{}', false),
  ('pmf-geologija-seminarski', 'pmf', '{seminar_paper}', '{}', false),
  ('pmf-geologija-zavrsni', 'pmf', '{}', '{}', false),
  ('pmf-matematika-graduate', 'pmf', '{master_thesis}', '{}', false),
  ('pmfst-diplomski', 'pmfst', '{master_thesis}', '{}', false),
  ('pmfst-zavrsni', 'pmfst', '{bachelor_thesis}', '{}', false),
  ('pravo-doktorski-pravne-znanosti', 'pravo', '{doctoral_thesis}', '{}', false),
  ('pravo-integrirani-diplomski', 'pravo', '{master_thesis}', '{}', true),
  ('pravo-javna-uprava-diplomski', 'pravo', '{master_thesis}', '{}', true),
  ('pravo-javna-uprava-prijediplomski', 'pravo', '{bachelor_thesis}', '{}', true),
  ('pravo-opci-pravni-akademski-rad', 'pravo', '{seminar_paper}', '{}', false),
  ('pravo-porezni-prijediplomski', 'pravo', '{bachelor_thesis}', '{}', true),
  ('pravo-socijalna-politika-diplomski', 'pravo', '{master_thesis}', '{}', true),
  ('pravo-socijalne-djelatnosti-doktorski', 'pravo', '{doctoral_thesis}', '{}', false),
  ('pravo-socijalne-djelatnosti-specijalisticki', 'pravo', '{specialist_thesis}', '{}', false),
  ('pravo-socijalni-opci-akademski-rad', 'pravo', '{seminar_paper}', '{}', false),
  ('pravo-socijalni-rad-diplomski', 'pravo', '{master_thesis}', '{}', true),
  ('pravo-socijalni-rad-zavrsni', 'pravo', '{bachelor_thesis}', '{}', true),
  ('pravo-specijalisticki-pravni-opci', 'pravo', '{specialist_thesis}', '{}', false),
  ('pravos-diplomski', 'pravos', '{master_thesis}', '{master_thesis}', false),
  ('pravos-doktorski', 'pravos', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('pravos-radno-pravo-seminarski', 'pravos', '{seminar_paper}', '{}', false),
  ('pravos-zavrsni', 'pravos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('pravri-diplomski', 'pravri', '{master_thesis}', '{master_thesis}', false),
  ('pravri-doktorski', 'pravri', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('pravri-opci-akademski-rad', 'pravri', '{seminar_paper}', '{seminar_paper}', false),
  ('pravri-specijalisticki', 'pravri', '{specialist_thesis}', '{specialist_thesis}', false),
  ('pravri-zavrsni', 'pravri', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('ptfos-diplomski', 'ptfos', '{master_thesis}', '{master_thesis}', false),
  ('pvzg-specijalisticki', 'pvzg', '{master_thesis}', '{master_thesis}', false),
  ('pvzg-zavrsni', 'pvzg', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('rgnf-diplomski', 'rgnf', '{master_thesis}', '{master_thesis}', false),
  ('rgnf-doktorski', 'rgnf', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('rgnf-zavrsni', 'rgnf', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('riteh-diplomski', 'riteh', '{master_thesis}', '{master_thesis}', false),
  ('riteh-doktorski', 'riteh', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('riteh-zavrsni', 'riteh', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('rrif-seminarski', 'rrif', '{seminar_paper}', '{}', false),
  ('rrif-specijalisticki-seminarski', 'rrif', '{seminar_paper}', '{}', false),
  ('rrif-zavrsni', 'rrif', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('securus-zavrsni', 'securus', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('sfzg-diplomski', 'sfzg', '{master_thesis}', '{master_thesis}', false),
  ('sfzg-doktorski', 'sfzg', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('simet-zavrsni', 'simet', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('sois-ft-vojno-inzenjerstvo-diplomski', 'sois-ft', '{master_thesis}', '{}', false),
  ('sois-ft-vojno-inzenjerstvo-zavrsni', 'sois-ft', '{bachelor_thesis}', '{}', false),
  ('sois-ft-vojno-pomorstvo-diplomski', 'sois-ft', '{master_thesis}', '{}', false),
  ('sois-ft-vojno-vodjenje-diplomski', 'sois-ft', '{master_thesis}', '{}', false),
  ('sois-ft-vojno-vodjenje-zavrsni', 'sois-ft', '{bachelor_thesis}', '{}', false),
  ('sumfak-diplomski', 'sumfak', '{master_thesis}', '{master_thesis}', false),
  ('sumfak-doktorski', 'sumfak', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('sumfak-zavrsni', 'sumfak', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('tfpu-diplomski', 'tfpu', '{master_thesis}', '{master_thesis}', false),
  ('tfpu-zavrsni', 'tfpu', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('ttf-diplomski', 'ttf', '{master_thesis}', '{}', false),
  ('ttf-dizajn-diplomski', 'ttf', '{master_thesis}', '{}', false),
  ('ttf-dizajn-zavrsni', 'ttf', '{bachelor_thesis}', '{}', false),
  ('ttf-doktorski', 'ttf', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('ttf-zavrsni', 'ttf', '{bachelor_thesis}', '{}', false),
  ('uaos-diplomski', 'uaos', '{master_thesis}', '{master_thesis}', false),
  ('uaos-kmm-seminarski', 'uaos', '{seminar_paper}', '{}', false),
  ('uaos-odnosi-s-javnoscu-specijalisticki', 'uaos', '{specialist_thesis}', '{}', false),
  ('uaos-zavrsni', 'uaos', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('ufri-diplomski', 'ufri', '{master_thesis}', '{master_thesis}', false),
  ('ufri-katedra-druzstvenih-seminarski', 'ufri', '{seminar_paper}', '{}', false),
  ('ufzg-diplomski', 'ufzg', '{master_thesis}', '{master_thesis}', false),
  ('ufzg-doktorski', 'ufzg', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('ufzg-zavrsni', 'ufzg', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('umas-diplomski', 'umas', '{master_thesis}', '{master_thesis}', false),
  ('umas-zavrsni', 'umas', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('unidu-ekonomija-diplomski', 'unidu', '{master_thesis}', '{}', false),
  ('unidu-ekonomija-zavrsni', 'unidu', '{bachelor_thesis}', '{}', false),
  ('unidu-elektro-diplomski', 'unidu', '{master_thesis}', '{}', false),
  ('unidu-elektro-zavrsni', 'unidu', '{bachelor_thesis}', '{}', false),
  ('unidu-fepr-seminarski', 'unidu', '{seminar_paper}', '{}', false),
  ('unidu-komunikologija-diplomski', 'unidu', '{master_thesis}', '{}', false),
  ('unidu-komunikologija-zavrsni', 'unidu', '{bachelor_thesis}', '{}', false),
  ('unidu-marikultura-diplomski', 'unidu', '{master_thesis}', '{}', false),
  ('unidu-povijest-zavrsni', 'unidu', '{bachelor_thesis}', '{}', false),
  ('unidu-sestrinstvo-zavrsni', 'unidu', '{bachelor_thesis}', '{}', false),
  ('unidu-umjetnost-diplomski', 'unidu', '{master_thesis}', '{}', false),
  ('unidu-umjetnost-zavrsni', 'unidu', '{bachelor_thesis}', '{}', false),
  ('unin-biomedicina-diplomski', 'unin', '{master_thesis}', '{}', false),
  ('unin-biomedicina-zavrsni', 'unin', '{bachelor_thesis}', '{}', false),
  ('unin-doktorski', 'unin', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('unin-drustveni-diplomski', 'unin', '{master_thesis}', '{}', false),
  ('unin-drustveni-zavrsni', 'unin', '{bachelor_thesis}', '{}', false),
  ('unin-tehnicki-diplomski', 'unin', '{master_thesis}', '{}', false),
  ('unin-tehnicki-zavrsni', 'unin', '{bachelor_thesis}', '{}', false),
  ('unisb-btho-diplomski', 'btho', '{master_thesis}', '{master_thesis}', false),
  ('unisb-btho-zavrsni', 'btho', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('unisb-odhz-diplomski', 'odhz', '{master_thesis}', '{master_thesis}', false),
  ('unisb-odhz-zavrsni', 'odhz', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('unisb-sfsb-diplomski', 'sfsb', '{master_thesis}', '{master_thesis}', false),
  ('unisb-sfsb-zavrsni', 'sfsb', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('unisb-teho-diplomski', 'teho', '{master_thesis}', '{master_thesis}', false),
  ('unisb-teho-zavrsni', 'teho', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('unizd-arheologija-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-arheologija-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-ekologija-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-ekologija-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-etnologija-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-filozofija-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-filozofija-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-francuski-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-francuski-seminarski', 'unizd', '{seminar_paper}', '{}', false),
  ('unizd-geografija-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-germanistika-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-germanistika-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-hispanistika-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-informacijske-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-informacijske-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-klasicna-filologija-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-klasicna-filologija-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-pedagogija-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-pomorski-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-pomorski-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-povijest-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-povijest-umj-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-povijest-umj-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-povijest-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-psihologija-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-psihologija-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-sociologija-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-talijanistika-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-tko-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-turizam-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-turizam-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('unizd-ucitelji-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-zdravstvo-diplomski', 'unizd', '{master_thesis}', '{}', false),
  ('unizd-zdravstvo-zavrsni', 'unizd', '{bachelor_thesis}', '{}', false),
  ('vef-diplomski', 'vef', '{master_thesis}', '{master_thesis}', false),
  ('vef-doktorski', 'vef', '{doctoral_thesis}', '{doctoral_thesis}', false),
  ('vef-specijalisticki', 'vef', '{specialist_thesis}', '{specialist_thesis}', false),
  ('veleknin-diplomski', 'veleknin', '{master_thesis}', '{master_thesis}', false),
  ('veleknin-zavrsni', 'veleknin', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('veleri-diplomski', 'veleri', '{master_thesis}', '{master_thesis}', false),
  ('veleri-zavrsni', 'veleri', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vevu-diplomski', 'vevu', '{master_thesis}', '{master_thesis}', false),
  ('vevu-fizioterapija-seminarski', 'vevu', '{seminar_paper}', '{}', false),
  ('vevu-zavrsni', 'vevu', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vguk-diplomski', 'vguk', '{master_thesis}', '{master_thesis}', false),
  ('vguk-zavrsni', 'vguk', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vhzk-zavrsni', 'vhzk', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vkjs-diplomski', 'vkjs', '{master_thesis}', '{master_thesis}', false),
  ('vkjs-seminarski', 'vkjs', '{seminar_paper}', '{seminar_paper}', false),
  ('vkjs-zavrsni', 'vkjs', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vnt-diplomski', 'vnt', '{master_thesis}', '{master_thesis}', false),
  ('vnt-seminarski', 'vnt', '{seminar_paper}', '{}', false),
  ('vnt-zavrsni', 'vnt', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vsig-diplomski', 'vsig', '{master_thesis}', '{master_thesis}', false),
  ('vsig-zavrsni', 'vsig', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vsite-diplomski', 'vsite', '{master_thesis}', '{master_thesis}', false),
  ('vsite-zavrsni', 'vsite', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vss-diplomski', 'vss', '{master_thesis}', '{master_thesis}', false),
  ('vss-zavrsni', 'vss', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vub-diplomski', 'vub', '{master_thesis}', '{master_thesis}', false),
  ('vub-sestrinstvo-diplomski-seminarski', 'vub', '{seminar_paper}', '{}', false),
  ('vub-sestrinstvo-seminarski', 'vub', '{seminar_paper}', '{}', false),
  ('vub-zavrsni-sestrinstvo', 'vub', '{bachelor_thesis}', '{}', false),
  ('vub-zavrsni-tehnicki', 'vub', '{bachelor_thesis}', '{}', false),
  ('vuka-lovstvo-seminarski', 'vuka', '{seminar_paper}', '{}', false),
  ('vuka-lovstvo-zavrsni', 'vuka', '{bachelor_thesis}', '{}', false),
  ('vuka-poslovni-diplomski', 'vuka', '{master_thesis}', '{}', false),
  ('vuka-poslovni-opci-akademski-rad', 'vuka', '{seminar_paper}', '{}', false),
  ('vuka-poslovni-specijalisticki', 'vuka', '{specialist_thesis}', '{}', false),
  ('vuka-poslovni-zavrsni', 'vuka', '{bachelor_thesis}', '{}', false),
  ('vuka-prehrambena-zavrsni', 'vuka', '{bachelor_thesis}', '{}', false),
  ('vuka-sigurnost-diplomski', 'vuka', '{master_thesis}', '{}', false),
  ('vuka-sigurnost-zavrsni', 'vuka', '{bachelor_thesis}', '{}', false),
  ('vuka-strojarski-diplomski', 'vuka', '{master_thesis}', '{}', false),
  ('vuka-strojarski-zavrsni', 'vuka', '{bachelor_thesis}', '{}', false),
  ('vus-diplomski', 'vus', '{master_thesis}', '{master_thesis}', false),
  ('vus-zavrsni', 'vus', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vuv-diplomski', 'vuv', '{master_thesis}', '{master_thesis}', false),
  ('vuv-seminarski', 'vuv', '{seminar_paper}', '{seminar_paper}', false),
  ('vuv-zavrsni', 'vuv', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('vvg-diplomski', 'vvg', '{master_thesis}', '{master_thesis}', false),
  ('vvg-zavrsni', 'vvg', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('zsem-diplomski', 'zsem', '{master_thesis}', '{master_thesis}', false),
  ('zsem-zavrsni', 'zsem', '{bachelor_thesis}', '{}', false),
  ('zsem-zavrsni-en', 'zsem', '{bachelor_thesis}', '{}', false),
  ('zvu-specijalisticki', 'zvu', '{master_thesis}', '{master_thesis}', false),
  ('zvu-zavrsni', 'zvu', '{bachelor_thesis}', '{bachelor_thesis}', false);

-- source: student, institution, faculty, none. reason, only with source none:
--   free          the student chose no guidelines
--   unavailable   the chosen profile is no longer served; the choice stays recorded
--   university    the university runs the course, so no faculty's guidelines hold
--   no_unit       the faculty of the work is not known
--   offered       an essay or a short paper: the student may take those in offered
--   study         the guidelines depend on the study; offered names them
--   no_profile    the faculty has none for this kind of work
-- confirmed is null without a profile. No row for a work that does not exist.
CREATE FUNCTION institution.work_rules_of(p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (mode text, profile_id text, source text, reason text, confirmed boolean, offered text[])
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_type text;
  v_by_university boolean;
  v_unit text;
  v_shared boolean;
  v_profile institution.rules_profile;
BEGIN
  -- A home organisation of one faculty names the faculty by itself, also for a mentorship.
  SELECT a.institution_id, v.work_type, coalesce(c.run_by_university, false), coalesce(c.unit_id, own.id),
         EXISTS (SELECT 1 FROM institution.faculty_unit u WHERE u.home_org = i.aai_home_org AND u.shares_home_org)
    INTO v_institution, v_type, v_by_university, v_unit, v_shared
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
    JOIN identity.institution i ON i.id = a.institution_id
    LEFT JOIN institution.course c ON c.id = a.course_id AND c.institution_id = a.institution_id
    LEFT JOIN institution.faculty_unit own ON own.home_org = i.aai_home_org AND NOT own.shares_home_org
   WHERE a.id = p_assignment_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_by_university THEN
    v_unit := NULL;
  END IF;

  offered := ARRAY(
    SELECT r.id FROM institution.rules_profile r
     WHERE r.unit_id = v_unit
       AND CASE WHEN v_type IN ('essay', 'short_paper') THEN 'seminar_paper' ELSE v_type END = ANY (r.work_types)
     ORDER BY r.id);

  SELECT c.mode, c.profile_id INTO mode, profile_id
    FROM institution.work_rules_choice c
   WHERE c.institution_id = v_institution AND c.assignment_id = p_assignment_id AND c.student_id = p_principal_id;
  mode := coalesce(mode, 'unit');

  IF mode = 'free' THEN
    reason := 'free';
  ELSIF mode = 'other' THEN
    SELECT * INTO v_profile FROM institution.rules_profile r WHERE r.id = profile_id;
    IF FOUND THEN
      source := 'student';
    ELSE
      reason := 'unavailable';
    END IF;
  ELSE
    SELECT r.* INTO v_profile
      FROM settings.value v
      JOIN institution.rules_profile r ON jsonb_typeof(v.value) = 'string' AND r.id = v.value #>> '{}'
     WHERE v.level = 'institution' AND v.institution_id = v_institution AND v.key = 'lekta.profile'
       AND v_type = ANY (r.work_types)
       AND NOT v_by_university
       AND (NOT v_shared OR r.unit_id = v_unit);
    IF FOUND THEN
      source := 'institution';
    ELSE
      SELECT * INTO v_profile FROM institution.rules_profile r WHERE r.unit_id = v_unit AND v_type = ANY (r.applied_to);
      IF FOUND THEN
        source := 'faculty';
      ELSE
        reason := CASE
          WHEN v_by_university THEN 'university'
          WHEN v_unit IS NULL THEN 'no_unit'
          WHEN cardinality(offered) = 0 THEN 'no_profile'
          WHEN v_type IN ('essay', 'short_paper') THEN 'offered'
          ELSE 'study'
        END;
      END IF;
    END IF;
  END IF;

  source := coalesce(source, 'none');
  profile_id := v_profile.id;
  confirmed := v_profile.confirmed;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION institution.work_rules_of(uuid, uuid) FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.work_rules_of(uuid, uuid);
DROP TABLE institution.rules_profile;
RESET ROLE;
