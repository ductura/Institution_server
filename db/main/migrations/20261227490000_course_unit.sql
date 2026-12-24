-- migrate:up
-- FAK-15-SRV, part 1: a course carries its faculty (unit, "sastavnica"). Rules, citation and title
-- page do not read it yet; that is FAK-3-SRV. Decisions O1 to O8:
-- ductura/.github docs/plan/FAKULTET-AUTOMATSKI.md; attack plan: Ductus#2080.
--
--   institution.faculty_unit    the units of server/domain/faculty-directory, by the AAI@EduHr home
--                               organisation of their people. shares_home_org: the units of a
--                               university without a domain of their own; nothing here picks one.
--                               faculty-unit-seed.test.ts holds the rows equal to directory.json.
--   institution.course.unit_id  the unit; NULL says it is not known: a shared home organisation where
--                               nobody has chosen, or one the directory does not know
--
-- One place decides, whoever inserts the course (a teacher, an administrator, a new academic year)
-- and whichever version of the server calls: the trigger fills the only unit of the institution's
-- home organisation, and refuses a unit of another one. A unit once written is never emptied.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.faculty_unit (
  id text PRIMARY KEY CHECK (char_length(id) <= 120 AND id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL CHECK (institution.is_plain_label(name)),
  home_org text,
  shares_home_org boolean NOT NULL,
  CHECK (home_org IS NOT NULL OR NOT shares_home_org)
);
-- A home organisation is either one unit's own or shared; both are found by it.
CREATE UNIQUE INDEX faculty_unit_own_home_org ON institution.faculty_unit (home_org) WHERE NOT shares_home_org;
CREATE INDEX faculty_unit_home_org ON institution.faculty_unit (home_org);

ALTER TABLE institution.faculty_unit ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.faculty_unit FORCE ROW LEVEL SECURITY;
CREATE POLICY faculty_unit_owner ON institution.faculty_unit
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.faculty_unit FROM PUBLIC, ductus_app;

INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('adu', 'Akademija dramske umjetnosti', 'adu.hr', false),
  ('agr', 'Agronomski fakultet', 'agr.hr', false),
  ('agromed', 'Agromediteranski fakultet', 'unist.hr', true),
  ('algebra', 'Sveučilište Algebra Bernays', 'algebra.hr', false),
  ('alu', 'Akademija likovnih umjetnosti', 'alu.hr', false),
  ('apuri', 'Akademija primijenjenih umjetnosti u Rijeci', 'uniri.hr', true),
  ('arca', 'Veleučilište Arca', 'velarca.hr', false),
  ('arh', 'Arhitektonski fakultet', 'arhitekt.hr', false),
  ('aspira', 'Veleučilište Aspira', 'aspira.hr', false),
  ('bak', 'Veleučilište Baltazar Zaprešić', 'bak.hr', false),
  ('biolos', 'Odjel za biologiju u Osijeku', 'unios.hr', true),
  ('biotech', 'Fakultet biotehnologije i razvoja lijekova, Rijeka', 'uniri.hr', true),
  ('btho', 'Biotehnički odjel u Slavonskom Brodu', 'unisb.hr', true),
  ('cps', 'Centar za poslijediplomske studije', 'unizg.hr', true),
  ('ebus', 'Europska poslovna škola Zagreb', 'epsz.hr', false),
  ('effectus', 'EFFECTUS veleučilište', 'vsfp.hr', false),
  ('efos', 'Ekonomski fakultet u Osijeku', 'efos.hr', false),
  ('efri', 'Ekonomski fakultet u Rijeci', 'uniri.hr', true),
  ('efst', 'Ekonomski fakultet u Splitu', 'efst.hr', false),
  ('efzg', 'Ekonomski fakultet', 'efzg.hr', false),
  ('erf', 'Edukacijsko-rehabilitacijski fakultet', 'erf.hr', false),
  ('evtos', 'Evanđeosko teološko veleučilište', 'etvos.hr', false),
  ('fazos', 'Fakultet agrobiotehničkih znanosti Osijek', 'fazos.hr', false),
  ('fbf', 'Farmaceutsko-biokemijski fakultet', 'pharma.hr', false),
  ('fdmri', 'Fakultet dentalne medicine Rijeka', 'uniri.hr', true),
  ('fdmz', 'Fakultet za dentalnu medicinu i zdravstvo Osijek', 'fdmz.hr', false),
  ('fer', 'Fakultet elektrotehnike i računarstva', 'fer.hr', false),
  ('ferit', 'Fakultet elektrotehnike, računarstva i informacijskih tehnologija Osijek', 'etfos.hr', false),
  ('fesb', 'Fakultet elektrotehnike, strojarstva i brodogradnje u Splitu', 'fesb.hr', false),
  ('fetpu', 'Fakultet ekonomije i turizma Dr. Mijo Mirković, Pula', 'unipu.hr', true),
  ('ffos', 'Filozofski fakultet Osijek', 'ffos.hr', false),
  ('ffpu', 'Filozofski fakultet u Puli', 'unipu.hr', true),
  ('ffri', 'Filozofski fakultet u Rijeci', 'uniri.hr', true),
  ('ffrz', 'Fakultet filozofije i religijskih znanosti', 'ffrz.hr', false),
  ('ffst', 'Filozofski fakultet u Splitu', 'ffst.hr', false),
  ('ffzg', 'Filozofski fakultet', 'ffzg.hr', false),
  ('fgag', 'Fakultet građevinarstva, arhitekture i geodezije u Splitu', 'gradst.hr', false),
  ('fhs', 'Fakultet hrvatskih studija', 'fhs.hr', false),
  ('fipu', 'Fakultet informatike u Puli', 'unipu.hr', true),
  ('fizos', 'Odjel za fiziku u Osijeku', 'unios.hr', true),
  ('fizri', 'Fakultet za fiziku u Rijeci', 'uniri.hr', true),
  ('fkit', 'Fakultet kemijskog inženjerstva i tehnologije', 'fkit.hr', false),
  ('fmtu', 'Fakultet za menadžment u turizmu i ugostiteljstvu, Opatija', 'uniri.hr', true),
  ('foi', 'Fakultet organizacije i informatike', 'foi.hr', false),
  ('foozos', 'Fakultet za odgojne i obrazovne znanosti Osijek', 'foozos.hr', false),
  ('foozpu', 'Fakultet za odgojne i obrazovne znanosti, Pula', 'unipu.hr', true),
  ('forenzika', 'Fakultet za forenzične znanosti', 'unist.hr', true),
  ('fpz', 'Fakultet prometnih znanosti', 'fpz.hr', false),
  ('fpzg', 'Fakultet političkih znanosti', 'fpzg.hr', false),
  ('fpzpu', 'Fakultet prirodnih znanosti u Puli', 'unipu.hr', true),
  ('fsb', 'Fakultet strojarstva i brodogradnje', 'fsb.hr', false),
  ('ftrr', 'Fakultet turizma i ruralnog razvoja u Požegi', 'ftrr.hr', false),
  ('fzsri', 'Fakultet zdravstvenih studija u Rijeci', 'uniri.hr', true),
  ('geof', 'Geodetski fakultet', 'geof.hr', false),
  ('geoteh', 'Geotehnički fakultet', 'gfv.hr', false),
  ('grad', 'Građevinski fakultet', 'grad.hr', false),
  ('gradri', 'Građevinski fakultet u Rijeci', 'uniri.hr', true),
  ('grafos', 'Građevinski i arhitektonski fakultet Osijek', 'gfos.hr', false),
  ('grf', 'Grafički fakultet', 'grf.hr', false),
  ('hig', 'Samostalni sveučilišni studij Hotelijerstvo i gastronomija', 'unist.hr', true),
  ('hks', 'Hrvatsko katoličko sveučilište', 'unicath.hr', false),
  ('inf', 'Fakultet informatike i digitalnih tehnologija, Rijeka', 'uniri.hr', true),
  ('iv', 'Istarsko veleučilište', 'iv.hr', false),
  ('kbf', 'Katolički bogoslovni fakultet', 'kbf.hr', false),
  ('kbfdj', 'Katolički bogoslovni fakultet u Đakovu', 'djkbf.hr', false),
  ('kbfst', 'Katolički bogoslovni fakultet u Splitu', 'kbf-st.hr', false),
  ('kemos', 'Odjel za kemiju u Osijeku', 'unios.hr', true),
  ('kif', 'Kineziološki fakultet', 'kif.hr', false),
  ('kifos', 'Kineziološki fakultet Osijek', 'kifos.hr', false),
  ('kifst', 'Kineziološki fakultet u Splitu', 'kifst.hr', false),
  ('ktfst', 'Kemijsko-tehnološki fakultet u Splitu', 'ktf-split.hr', false),
  ('libertas', 'Sveučilište Libertas', 'libertas.hr', false),
  ('logri', 'Fakultet za logopediju Rijeka', 'uniri.hr', true),
  ('mapu', 'Muzička akademija u Puli', 'unipu.hr', true),
  ('matematika', 'Fakultet za matematiku u Rijeci', 'uniri.hr', true),
  ('mathos', 'Fakultet primijenjene matematike i informatike u Osijeku', 'unios.hr', true),
  ('medri', 'Medicinski fakultet u Rijeci', 'uniri.hr', true),
  ('mef', 'Medicinski fakultet', 'mef.hr', false),
  ('mefos', 'Medicinski fakultet Osijek', 'mefos.hr', false),
  ('mefst', 'Medicinski fakultet u Splitu', 'mefst.hr', false),
  ('mev', 'Međimursko veleučilište u Čakovcu', 'mev.hr', false),
  ('mfpu', 'Medicinski fakultet u Puli', 'unipu.hr', true),
  ('more', 'Fakultet znanosti o moru u Splitu', 'unist.hr', true),
  ('muza', 'Muzička akademija', 'muza.hr', false),
  ('mvi', 'Teološki fakultet Matija Vlačić Ilirik', 'tfmvi.hr', false),
  ('odhz', 'Odjel društveno-humanističkih znanosti u Slavonskom Brodu', 'unisb.hr', true),
  ('oss', 'Sveučilišni odjel za stručne studije u Splitu', 'unist.hr', true),
  ('ozs', 'Fakultet zdravstvenih znanosti u Splitu', 'unist.hr', true),
  ('par', 'Veleučilište PAR', 'par.hr', false),
  ('pbf', 'Prehrambeno-biotehnološki fakultet', 'pbf.hr', false),
  ('pfri', 'Pomorski fakultet u Rijeci', 'uniri.hr', true),
  ('pfst', 'Pomorski fakultet u Splitu', 'pfst.hr', false),
  ('pmf', 'Prirodoslovno-matematički fakultet', 'pmf.hr', false),
  ('pmfst', 'Prirodoslovno-matematički fakultet u Splitu', 'pmfst.hr', false),
  ('pravo', 'Pravni fakultet', 'pravo.hr', false),
  ('pravos', 'Pravni fakultet Osijek', 'pravos.hr', false),
  ('pravri', 'Pravni fakultet u Rijeci', 'uniri.hr', true),
  ('pravst', 'Pravni fakultet u Splitu', 'pravst.hr', false),
  ('ptfos', 'Prehrambeno-tehnološki fakultet Osijek', 'ptfos.hr', false),
  ('pvzg', 'Poslovno veleučilište Zagreb', 'pvzg.hr', false),
  ('rgnf', 'Rudarsko-geološko-naftni fakultet', 'rgn.hr', false),
  ('rit', 'RIT Croatia', 'ritcroatia.hr', false),
  ('riteh', 'Tehnički fakultet u Rijeci', 'uniri.hr', true),
  ('rrif', 'Veleučilište RRiF', 'rvs.hr', false),
  ('securus', 'Veleučilište menadžmenta i sigurnosti Securus', 'vs-securus.hr', false),
  ('sfsb', 'Strojarski fakultet u Slavonskom Brodu', 'unisb.hr', true),
  ('sfzg', 'Stomatološki fakultet', 'sfzg.hr', false),
  ('simet', 'Metalurški fakultet', 'simet.hr', false),
  ('sois-ft', 'Sveučilište obrane i sigurnosti "Dr. Franjo Tuđman"', 'sois-ft.hr', false),
  ('sumfak', 'Fakultet šumarstva i drvne tehnologije', 'sumfak.hr', false),
  ('teho', 'Tehnički odjel u Slavonskom Brodu', 'unisb.hr', true),
  ('tfpu', 'Tehnički fakultet u Puli', 'unipu.hr', true),
  ('ttf', 'Tekstilno-tehnološki fakultet', 'ttf.hr', false),
  ('tvz', 'Tehničko veleučilište u Zagrebu', 'tvz.hr', false),
  ('uaos', 'Akademija za umjetnost i kulturu u Osijeku', 'uaos.hr', false),
  ('ufri', 'Učiteljski fakultet u Rijeci', 'uniri.hr', true),
  ('ufzg', 'Učiteljski fakultet', 'ufzg.hr', false),
  ('umas', 'Umjetnička akademija u Splitu', 'umas.hr', false),
  ('unidu', 'Sveučilište u Dubrovniku', 'unidu.hr', false),
  ('unin', 'Sveučilište Sjever', 'unin.hr', false),
  ('unizd', 'Sveučilište u Zadru', 'unizd.hr', false),
  ('vef', 'Veterinarski fakultet', 'vef.hr', false),
  ('veleknin', 'Veleučilište Marko Marulić u Kninu', 'veleknin.hr', false),
  ('veleri', 'Veleučilište u Rijeci', 'veleri.hr', false),
  ('vern', 'Sveučilište VERN''', 'univern.hr', false),
  ('vevu', 'Veleučilište Lavoslav Ružička u Vukovaru', 'vevu.hr', false),
  ('vguk', 'Veleučilište u Križevcima', 'vguk.hr', false),
  ('vhzk', 'Veleučilište Hrvatsko zagorje Krapina', 'vhzk.hr', false),
  ('vkjs', 'Veleučilište kriminalistike i javne sigurnosti', 'fkz.hr', false),
  ('vnt', 'Veleučilište Nikola Tesla u Gospiću', 'velegs-nikolatesla.hr', false),
  ('vsig', 'Veleučilište Ivanić-Grad', 'vsig.hr', false),
  ('vsite', 'Veleučilište suvremenih informacijskih tehnologija', 'vsite.hr', false),
  ('vss', 'Veleučilište studija sigurnosti', 'vss.hr', false),
  ('vub', 'Veleučilište u Bjelovaru', 'vub.hr', false),
  ('vuka', 'Veleučilište u Karlovcu', 'vuka.hr', false),
  ('vus', 'Veleučilište u Šibeniku', 'vus.hr', false),
  ('vuv', 'Veleučilište u Virovitici', 'vuv.hr', false),
  ('vvg', 'Veleučilište Velika Gorica', 'vvg.hr', false),
  ('zsem', 'Zagrebačka škola ekonomije i managementa', 'zsem.hr', false),
  ('zvu', 'Zdravstveno veleučilište', NULL, false);

ALTER TABLE institution.course ADD COLUMN unit_id text;
-- Validated in the next migration: in this transaction it would hold a lock against every read.
ALTER TABLE institution.course ADD CONSTRAINT course_unit_fkey
  FOREIGN KEY (unit_id) REFERENCES institution.faculty_unit (id) NOT VALID;

-- The existing courses of an institution that is one faculty. The rest stay NULL: an administrator
-- decides (O3). No audit row: nobody chose this.
UPDATE institution.course c SET unit_id = u.id
  FROM identity.institution i
  JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org AND NOT u.shares_home_org
 WHERE i.id = c.institution_id;

-- SECURITY DEFINER: a role that RLS refuses is refused by RLS, not by a missing right on these tables.
CREATE FUNCTION institution.course_unit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.unit_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM identity.institution i
        JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org
       WHERE i.id = NEW.institution_id AND u.id = NEW.unit_id
    ) THEN
      RAISE EXCEPTION 'a course has a unit of its own institution' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.unit_id := (
      SELECT u.id FROM identity.institution i
        JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org AND NOT u.shares_home_org
       WHERE i.id = NEW.institution_id
    );
  ELSIF OLD.unit_id IS NOT NULL THEN
    RAISE EXCEPTION 'the unit of a course is never emptied' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER course_unit BEFORE INSERT OR UPDATE OF institution_id, unit_id
  ON institution.course FOR EACH ROW EXECUTE FUNCTION institution.course_unit();
REVOKE ALL ON FUNCTION institution.course_unit() FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP TRIGGER course_unit ON institution.course;
DROP FUNCTION institution.course_unit();
ALTER TABLE institution.course DROP COLUMN unit_id;
DROP TABLE institution.faculty_unit;
RESET ROLE;
