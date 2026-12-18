// The invented demo accounts of the fake OIDC provider (local and CI only,
// D-09). They carry the attribute names AAI@EduHr releases, in its shape
// (DAN-483): hrEduPersonUniqueID and hrEduPersonHomeOrg as one-member
// arrays, hrEduPersonAffiliation as an array of hrEdu004 values. Given and
// family name are the OIDC `profile` claims `given_name` and `family_name`
// (#757 D1); the surnames include Croatian digraphs and diacritics for
// sorting tests. Every person, name and organisation here is invented.
// Ported from Ductus infra/fake-oidc/accounts.mjs (DAN-729).

export type DemoAccount = {
  readonly name: string;
  readonly givenName: string;
  readonly familyName: string;
  readonly affiliation: string;
  readonly homeOrg: string;
};

/** The claims of a demo account, the hrEdu ones as arrays like AAI@EduHr. */
export type DemoAccountClaims = {
  sub: string;
  name: string;
  given_name: string;
  family_name: string;
  hrEduPersonUniqueID: string[];
  hrEduPersonHomeOrg: string[];
  hrEduPersonAffiliation: string[];
  /**
   * IDE-F1-SRV-LAZNI-FAKULTETI: `<student|employee>@<domain>`, the attribute
   * server/identity/session/home-scope.ts reads the home scope from. Released
   * by the simulated accounts only; the fixed demo accounts keep their claims.
   */
  eduPersonScopedAffiliation?: string[];
  /**
   * SRV-MENTOR-PRAVO: the level, year and length of study of a student, as
   * server/external/srce-auth/study-status.ts reads them (the category from the
   * hrEdu register code list; year and length NEPROVJERENO names).
   * Every demo student is in the last year of a three-year undergraduate
   * programme, so the request for a mentor is open locally as before.
   */
  hrEduPersonStudentCategory?: string[];
  hrEduPersonStudyYear?: string[];
  hrEduPersonStudyDuration?: string[];
};

/** The study claims of a demo student (SRV-MENTOR-PRAVO); none for staff. */
export function demoStudyClaims(affiliation: string): Partial<DemoAccountClaims> {
  return affiliation === "student"
    ? {
        hrEduPersonStudentCategory: ["redoviti student:preddiplomski sveučilišni studij"],
        hrEduPersonStudyYear: ["3"],
        hrEduPersonStudyDuration: ["3"],
      }
    : {};
}

export const DEMO_HOME_ORG = "demo.ductus.test";
// The second invented institution of db/local/seed.sql ("Demo fakultet B").
export const DEMO_HOME_ORG_B = "b.demo.ductus.test";
// The third invented institution: Fakultet strojarstva i brodogradnje, Sveučilište u
// Zagrebu (db/main/local/demo-fsb.sql). The institution comes from the account's
// home organisation, never from code.
export const DEMO_HOME_ORG_FSB = "fsb.demo.ductus.test";

// IDE-F1-SRV-LAZNI-FAKULTETI: the home organisations of the invented faculties
// of the file accounts (db/main/local/lazni-oidc-racuni.json): medicine,
// economics and forestry (sumfak), plus one institution no seed knows, so a
// login of an unknown institution can be tried. They are scopes of the login
// only; the institution always comes from the account's home organisation.
export const DEMO_HOME_ORG_MEDICINA = "medicina.demo.ductus.test";
export const DEMO_HOME_ORG_EKONOMIJA = "ekonomija.demo.ductus.test";
export const DEMO_HOME_ORG_SUMFAK = "sumfak.demo.ductus.test";
export const DEMO_HOME_ORG_NEPOZNATA = "nepoznata.demo.ductus.test";

// hrEdu004 values (NEPROVJERENO, see TEACHER_AFFILIATIONS in
// src/server/auth/claims.ts). A teacher affiliation is the right to have a
// teacher role confirmed, never the role itself.
const STUDENT = "student";
const STAFF = "djelatnik";

export const ACCOUNTS: Readonly<Record<string, DemoAccount>> = Object.freeze({
  "demo-student": Object.freeze({
    name: "Demo studentica",
    givenName: "Lucija",
    familyName: "Đaković",
    affiliation: STUDENT,
    homeOrg: DEMO_HOME_ORG,
  }),
  // Studentica 2 studies at FSB (home organisation fsb.demo.ductus.test); the former
  // demo-fakultet student of this slot is demo-student-12.
  "demo-student-2": Object.freeze({
    name: "Demo student 2",
    givenName: "Marta",
    familyName: "Kotlić",
    affiliation: STUDENT,
    homeOrg: DEMO_HOME_ORG_FSB,
  }),
  "demo-teacher": Object.freeze({
    name: "Demo nastavnik",
    givenName: "Petar",
    familyName: "Kranjčec",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG,
  }),
  // K-4d (#655): a second teacher of the same institution who teaches none of
  // the first teacher's courses. The name never contains "Demo nastavnik".
  "demo-teacher-2": Object.freeze({
    name: "Demo nastavnica",
    givenName: "Maja",
    familyName: "Džombić",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG,
  }),
  // SEED-OIDC-OPERATER: the invented local operator. Only a staff member here;
  // db/main/local/seed.sql signs this subject in and appoints it a second
  // administrator of demo-fakultet, the stand-in for the operator (the model
  // has no operator role of its own). The affiliation grants nothing. The
  // button says what the account is (QA-DEMO-CISTO): the subject stays.
  "demo-operater": Object.freeze({
    name: "Demo administrator ustanove",
    givenName: "Oto",
    familyName: "Operić",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG,
  }),
  // DEMO-TEME-DUCTURA: the invented network engineer, kept apart from the
  // administrator. Only a staff member here; db/main/local/seed.sql signs it in
  // and the administrator appoints it network engineer (never administrator),
  // so it sees ids and technical data, no names.
  "demo-mrezni-inzenjer": Object.freeze({
    name: "Demo mrežni inženjer",
    givenName: "Iva",
    familyName: "Kabelić",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG,
  }),
  // DEMO-BOGATO: the teachers and students of db/main/local/demo-bogato.sql
  // (the rich presentation demo of demo-fakultet). Same subjects and names as
  // that file; no name contains another account's name.
  "demo-profesor": Object.freeze({
    name: "Demo profesor",
    givenName: "Zoran",
    familyName: "Kamenjak",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG,
  }),
  "demo-docentica": Object.freeze({
    name: "Demo docentica",
    givenName: "Tea",
    familyName: "Mrežić",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG,
  }),
  "demo-asistentica": Object.freeze({
    name: "Demo asistentica",
    givenName: "Nina",
    familyName: "Pavlačić",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG,
  }),
  "demo-student-8": Object.freeze({
    name: "Demo student 8",
    givenName: "Ena",
    familyName: "Brodarić",
    affiliation: STUDENT,
    homeOrg: DEMO_HOME_ORG,
  }),
  "demo-student-9": Object.freeze({
    name: "Demo student 9",
    givenName: "Filip",
    familyName: "Mlinarić",
    affiliation: STUDENT,
    homeOrg: DEMO_HOME_ORG,
  }),
  "demo-student-10": Object.freeze({
    name: "Demo student 10",
    givenName: "Klara",
    familyName: "Ožegović",
    affiliation: STUDENT,
    homeOrg: DEMO_HOME_ORG,
  }),
  "demo-student-11": Object.freeze({
    name: "Demo student 11",
    givenName: "Toma",
    familyName: "Bilješko",
    affiliation: STUDENT,
    homeOrg: DEMO_HOME_ORG,
  }),
  // The account that held the demo-student-2 slot in demo-fakultet before
  // studentica 2 moved to FSB: same person, same seeds, new subject.
  "demo-student-12": Object.freeze({
    name: "Demo student 12",
    givenName: "Marko",
    familyName: "Ljubić",
    affiliation: STUDENT,
    homeOrg: DEMO_HOME_ORG,
  }),
  // DAN-483: the accounts of the second institution. Their names contain no
  // other account's name, so a button found by name is always one button.
  "demo-b-teacher": Object.freeze({
    name: "Ustanova B: nastavnica",
    givenName: "Nevena",
    familyName: "Ćurlin",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG_B,
  }),
  // DAN-526 (M2.E2E): a second staff member of the second institution, so its
  // administrator has someone else to confirm as a teacher.
  "demo-b-teacher-2": Object.freeze({
    name: "Ustanova B: asistent",
    givenName: "Tin",
    familyName: "Žagar",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG_B,
  }),
  "demo-b-student": Object.freeze({
    name: "Ustanova B: student",
    givenName: "Dino",
    familyName: "Šimunac",
    affiliation: STUDENT,
    homeOrg: DEMO_HOME_ORG_B,
  }),
  // The staff of the third institution, FSB (db/main/local/demo-fsb.sql).
  "demo-fsb-admin": Object.freeze({
    name: "FSB: administratorica",
    givenName: "Dubravka",
    familyName: "Upravić",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG_FSB,
  }),
  "demo-fsb-nastavnik": Object.freeze({
    name: "FSB: nastavnik mehanike",
    givenName: "Tomislav",
    familyName: "Strojić",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG_FSB,
  }),
  "demo-fsb-nastavnica": Object.freeze({
    name: "FSB: nastavnica termodinamike",
    givenName: "Jelena",
    familyName: "Brodić",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG_FSB,
  }),
  "demo-fsb-docent": Object.freeze({
    name: "FSB: docent brodogradnje",
    givenName: "Ivan",
    familyName: "Zavarić",
    affiliation: STAFF,
    homeOrg: DEMO_HOME_ORG_FSB,
  }),
});

export const DEMO_ACCOUNTS = ACCOUNTS;

// Only an own, declared key is an account (#184): `in` and a plain index also
// see what every object inherits, such as `toString` or `__proto__`.
/** True only for an own, declared demo account id. */
export function isDemoAccountId(id: unknown): id is string {
  return typeof id === "string" && Object.hasOwn(ACCOUNTS, id);
}

/** The declared demo account, or undefined for anything else. */
export function findDemoAccount(id: unknown): DemoAccount | undefined {
  return isDemoAccountId(id) ? ACCOUNTS[id] : undefined;
}

// The realm of the unique id is the account's own home organisation, so an
// account belongs to exactly one institution.
/** The OIDC claims of a declared demo account, or undefined for anything else. */
export function demoAccountClaims(id: unknown): DemoAccountClaims | undefined {
  const account = findDemoAccount(id);
  if (!account || typeof id !== "string") return undefined;
  return {
    sub: id,
    name: account.name,
    given_name: account.givenName,
    family_name: account.familyName,
    hrEduPersonUniqueID: [`${id}@${account.homeOrg}`],
    hrEduPersonHomeOrg: [account.homeOrg],
    hrEduPersonAffiliation: [account.affiliation],
    ...demoStudyClaims(account.affiliation),
  };
}
