// Ported from Ductus infra/fake-oidc/accounts.test.mjs (DAN-729): the same
// cases, node:test replaced by vitest.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import {
  DEMO_ACCOUNTS,
  DEMO_HOME_ORG,
  DEMO_HOME_ORG_B,
  DEMO_HOME_ORG_EKONOMIJA,
  DEMO_HOME_ORG_FSB,
  DEMO_HOME_ORG_MEDICINA,
  DEMO_HOME_ORG_NEPOZNATA,
  DEMO_HOME_ORG_SUMFAK,
  demoAccountClaims,
  type DemoAccountClaims,
} from "./accounts.ts";
import { homeScopeFromClaims } from "../../../server/identity/index.ts";
import { parseSimulatedAccountsFile, simulatedAccountClaims } from "./simulated-accounts.ts";

function claimsOf(id: string): DemoAccountClaims {
  const claims = demoAccountClaims(id);
  if (!claims) throw new Error(`no demo account ${id}`);
  return claims;
}

test("fake OIDC provides two distinct synthetic student accounts", () => {
  const students = Object.entries(DEMO_ACCOUNTS).filter(
    ([, account]) => account.affiliation === "student",
  );
  expect(students.map(([id]) => id)).toStrictEqual([
    "demo-student",
    "demo-student-2",
    "demo-student-8",
    "demo-student-9",
    "demo-student-10",
    "demo-student-11",
    "demo-student-12",
    "demo-b-student",
  ]);
  expect(new Set(students.map(([, account]) => account.name)).size).toBe(students.length);

  for (const [id, account] of students) {
    expect(demoAccountClaims(id)).toStrictEqual({
      sub: id,
      name: account.name,
      given_name: account.givenName,
      family_name: account.familyName,
      hrEduPersonUniqueID: [`${id}@${account.homeOrg}`],
      hrEduPersonHomeOrg: [account.homeOrg],
      hrEduPersonAffiliation: ["student"],
      hrEduPersonStudentCategory: ["redoviti student:preddiplomski sveučilišni studij"],
      hrEduPersonStudyYear: ["3"],
      hrEduPersonStudyDuration: ["3"],
    });
  }
});

test("the synthetic teacher releases the staff affiliation, not an authorized role", () => {
  expect(demoAccountClaims("demo-teacher")).toStrictEqual({
    sub: "demo-teacher",
    name: "Demo nastavnik",
    given_name: "Petar",
    family_name: "Kranjčec",
    hrEduPersonUniqueID: [`demo-teacher@${DEMO_HOME_ORG}`],
    hrEduPersonHomeOrg: [DEMO_HOME_ORG],
    hrEduPersonAffiliation: ["djelatnik"],
  });
});

test("the second synthetic teacher is another staff member of the same home organization", () => {
  expect(demoAccountClaims("demo-teacher-2")).toStrictEqual({
    sub: "demo-teacher-2",
    name: "Demo nastavnica",
    given_name: "Maja",
    family_name: "Džombić",
    hrEduPersonUniqueID: [`demo-teacher-2@${DEMO_HOME_ORG}`],
    hrEduPersonHomeOrg: [DEMO_HOME_ORG],
    hrEduPersonAffiliation: ["djelatnik"],
  });
  // Playwright matches a button name as a case-insensitive substring: no
  // account name may contain another, or one click would find two buttons.
  const names = Object.values(DEMO_ACCOUNTS).map((account) => account.name.toLowerCase());
  for (const name of names)
    expect(names.filter((other) => other.includes(name)).length, name).toBe(1);
});

// SEED-OIDC-OPERATER: the operator of db/main/local/seed.sql signs in with the
// same subject and names the seed stores (scripts/lokalno/config.test.ts reads
// the seed); the claims carry only the staff affiliation, never a role.
test("the invented local operator is a staff member of the first institution", () => {
  expect(demoAccountClaims("demo-operater")).toStrictEqual({
    sub: "demo-operater",
    name: "Demo administrator ustanove",
    given_name: "Oto",
    family_name: "Operić",
    hrEduPersonUniqueID: [`demo-operater@${DEMO_HOME_ORG}`],
    hrEduPersonHomeOrg: [DEMO_HOME_ORG],
    hrEduPersonAffiliation: ["djelatnik"],
  });
});

// DEMO-TEME-DUCTURA: the network engineer of db/main/local/seed.sql is its own
// staff account, not the administrator's.
test("the invented network engineer is a separate staff member of the first institution", () => {
  expect(demoAccountClaims("demo-mrezni-inzenjer")).toStrictEqual({
    sub: "demo-mrezni-inzenjer",
    name: "Demo mrežni inženjer",
    given_name: "Iva",
    family_name: "Kabelić",
    hrEduPersonUniqueID: [`demo-mrezni-inzenjer@${DEMO_HOME_ORG}`],
    hrEduPersonHomeOrg: [DEMO_HOME_ORG],
    hrEduPersonAffiliation: ["djelatnik"],
  });
});

// DEMO-BOGATO: db/main/local/demo-bogato.sql signs in these accounts with the
// same subjects and names; they belong to the first institution, the staff
// carry only the staff affiliation and the students only the student one.
test("the accounts of the rich demo match db/main/local/demo-bogato.sql", () => {
  const sql = readFileSync(
    fileURLToPath(new URL("../../../db/main/local/demo-bogato.sql", import.meta.url)),
    "utf8",
  );
  const list = (name: string): string[] => {
    const match = new RegExp(`${name} constant text\\[\\] := ARRAY\\[([^\\]]*)\\]`, "u").exec(sql);
    if (!match?.[1]) throw new Error(`no ${name} in demo-bogato.sql`);
    return [...match[1].matchAll(/'([^']*)'/gu)].map((m) => m[1] ?? "");
  };
  const subjects = list("c_subjects");
  const given = list("c_given");
  const family = list("c_family");
  expect(subjects).toHaveLength(12);
  subjects.forEach((id, index) => {
    const claims = claimsOf(id);
    expect(claims.given_name, id).toBe(given[index]);
    expect(claims.family_name, id).toBe(family[index]);
    expect(claims.hrEduPersonHomeOrg, id).toStrictEqual([DEMO_HOME_ORG]);
    expect(claims.hrEduPersonAffiliation, id).toStrictEqual([index < 6 ? "djelatnik" : "student"]);
  });
  // The list students have no account: nobody signs in as them.
  expect(Object.keys(DEMO_ACCOUNTS).filter((id) => id.startsWith("demo-popis"))).toStrictEqual([]);
});

// DAN-483: the AAI@EduHr shape, one institution per account, and a second
// invented institution with its own staff member and student.
test("every demo account belongs to exactly one of the three invented institutions", () => {
  const orgs = new Set<string>();
  for (const [id, account] of Object.entries(DEMO_ACCOUNTS)) {
    const claims = claimsOf(id);
    for (const key of [
      "hrEduPersonUniqueID",
      "hrEduPersonHomeOrg",
      "hrEduPersonAffiliation",
    ] as const) {
      expect(Array.isArray(claims[key]) && claims[key].length === 1, `${id} ${key}`).toBe(true);
    }
    const [homeOrg] = claims.hrEduPersonHomeOrg;
    expect([DEMO_HOME_ORG, DEMO_HOME_ORG_B, DEMO_HOME_ORG_FSB], id).toContain(homeOrg);
    expect(homeOrg, id).toBe(account.homeOrg);
    expect(claims.hrEduPersonUniqueID[0], id).toBe(`${id}@${homeOrg}`);
    expect(["student", "djelatnik"], id).toContain(claims.hrEduPersonAffiliation[0]);
    if (homeOrg !== undefined) orgs.add(homeOrg);
  }
  expect(DEMO_HOME_ORG).not.toBe(DEMO_HOME_ORG_B);
  expect(orgs.size).toBe(3);
  // Studentica 2 studies at FSB; the institution comes from her account alone.
  expect(claimsOf("demo-student-2").hrEduPersonHomeOrg).toStrictEqual([DEMO_HOME_ORG_FSB]);
  expect(claimsOf("demo-student-2").given_name).toBe("Marta");
  expect(claimsOf("demo-fsb-admin").hrEduPersonHomeOrg).toStrictEqual([DEMO_HOME_ORG_FSB]);
  expect(claimsOf("demo-b-teacher").hrEduPersonAffiliation).toStrictEqual(["djelatnik"]);
  expect(claimsOf("demo-b-teacher").hrEduPersonHomeOrg).toStrictEqual([DEMO_HOME_ORG_B]);
  expect(claimsOf("demo-b-teacher-2").hrEduPersonAffiliation).toStrictEqual(["djelatnik"]);
  expect(claimsOf("demo-b-teacher-2").hrEduPersonHomeOrg).toStrictEqual([DEMO_HOME_ORG_B]);
  expect(claimsOf("demo-b-student").hrEduPersonAffiliation).toStrictEqual(["student"]);
  expect(claimsOf("demo-b-student").hrEduPersonHomeOrg).toStrictEqual([DEMO_HOME_ORG_B]);
});

// #757 D1: every demo account releases its given and family name as two
// separate strings under `profile`; the app never splits `name`.
test("every demo account has its own invented given and family name", () => {
  const pairs: string[] = [];
  for (const id of Object.keys(DEMO_ACCOUNTS)) {
    const claims = claimsOf(id);
    for (const key of ["given_name", "family_name"] as const) {
      expect(typeof claims[key], `${id} ${key}`).toBe("string");
      expect(claims[key], `${id} ${key}`).toBe(claims[key].trim());
      expect(claims[key].length > 0 && claims[key].length <= 255, `${id} ${key}`).toBe(true);
      expect(claims[key], `${id} ${key}`).not.toMatch(/\p{Cc}/u);
    }
    expect(claims.name, id).not.toBe(`${claims.given_name} ${claims.family_name}`);
    pairs.push(`${claims.given_name} ${claims.family_name}`);
  }
  expect(new Set(pairs).size).toBe(pairs.length);
  const surnames = Object.values(DEMO_ACCOUNTS).map((account) => account.familyName);
  expect(new Set(surnames).size).toBe(surnames.length);
  expect(surnames.some((surname) => /dž|lj|nj|[čćđšž]/i.test(surname))).toBe(true);
});

test("unknown and inherited object keys are not demo accounts", () => {
  expect(demoAccountClaims("not-a-demo-account")).toBeUndefined();
  expect(demoAccountClaims("constructor")).toBeUndefined();
});

// IDE-F1-SRV-LAZNI-FAKULTETI: the committed file accounts of four institutions
// (medicine, economics, forestry, an unknown one), a student and a teacher each,
// parsed by the same reader the fake provider uses.
test("the file accounts cover four faculties with a student and a teacher each", () => {
  const accounts = parseSimulatedAccountsFile(
    JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../../../db/main/local/lazni-oidc-racuni.json", import.meta.url)),
        "utf8",
      ),
    ),
  );
  const scopes = [
    DEMO_HOME_ORG_MEDICINA,
    DEMO_HOME_ORG_EKONOMIJA,
    DEMO_HOME_ORG_SUMFAK,
    DEMO_HOME_ORG_NEPOZNATA,
  ];
  for (const domain of scopes) {
    const roles = accounts.filter((a) => a.domain === domain).map((a) => a.role);
    expect(roles.sort(), domain).toStrictEqual(["nastavnik", "student"]);
    for (const account of accounts.filter((a) => a.domain === domain)) {
      const claims = simulatedAccountClaims(account);
      expect(claims.hrEduPersonHomeOrg).toStrictEqual([domain]);
      expect(claims.hrEduPersonAffiliation).toStrictEqual([
        account.role === "student" ? "student" : "djelatnik",
      ]);
      // A teacher releases the staff affiliation, never a role (C-23).
      // The home scope the server reads is the account's own domain (IDE-F1-SRV-AAI-SCOPE).
      expect(homeScopeFromClaims({ ...claims }), `${account.user} scope`).toBe(domain);
      expect(claims.hrEduPersonStudentCategory !== undefined).toBe(account.role === "student");
    }
  }
  // No scope is one of the three seeded demo institutions.
  for (const seeded of [DEMO_HOME_ORG, DEMO_HOME_ORG_B, DEMO_HOME_ORG_FSB])
    expect(scopes).not.toContain(seeded);
  // The unknown institution is in no file of db/main/local/ (but the accounts file itself).
  const localDir = fileURLToPath(new URL("../../../db/main/local/", import.meta.url));
  const seeds = readdirSync(localDir)
    .filter((name) => name !== "lazni-oidc-racuni.json" && statSync(`${localDir}${name}`).isFile())
    .map((name) => readFileSync(`${localDir}${name}`, "utf8"))
    .join("\n");
  expect(seeds).not.toContain(DEMO_HOME_ORG_NEPOZNATA);
  // Names are invented and unique across the whole file.
  const names = accounts.map((a) => `${a.givenName} ${a.familyName}`);
  expect(new Set(names).size).toBe(names.length);
});
