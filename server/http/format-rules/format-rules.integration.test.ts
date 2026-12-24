import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LEKTA_FIRST_RELEASE,
  type LektaPackage,
  type LektaRulesOf,
  type WithActor,
} from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createFormatRulesRoutesFor } from "./index.ts";

const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const ID = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b";
const PATH = `/student/assignments/${ID}/format-rules`;
const FROZEN_ROW = {
  version: 2,
  titlePage: ["title", "author"],
  sections: [
    { title: "Uvod", hint: "Predstavite temu." },
    { title: "Zaključak", hint: "" },
  ],
  citationStyle: "fpzg",
};

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Answer = {
  requirements: object[] | Error;
  template: object[] | Error;
  /** settings.read_institution_values() rows (SRV-LEKTA-VEZA); none stored by default. */
  settings?: object[] | Error;
  /** The Lekta catalogue; the bundled one by default. */
  packageOf?: LektaRulesOf;
  /** institution.work_rules_choice_of rows (SRV-PRAVILA-FAKULTETA); unit by default. */
  choice?: object[] | Error;
  /** app.my_citation_style rows (ARH-E5); only the second version of the route reads them. */
  style?: object[] | Error;
  /** app.my_submitted_citation_style rows (D-332); only the third version reads them. */
  submittedStyle?: object[] | Error;
  /** app.my_submitted_rules rows (LEKTA-PRAVILA-PRI-PREDAJI); a work in progress by default. */
  submittedRules?: object[] | Error;
  /** app.my_submission_citation_styles rows (D-332); only the submission styles route reads them. */
  submissionStyles?: object[] | Error;
};

/** The word range comes from app.my_assignment_requirements, the skeleton from the template. */
async function serve(answer: Answer) {
  await running?.close();
  const query = vi.fn(async (sql: string) => {
    const rows = sql.includes("app.my_submitted_rules")
      ? (answer.submittedRules ?? [])
      : sql.includes("my_assignment_requirements")
        ? answer.requirements
        : sql.includes("app.my_submission_citation_styles")
          ? (answer.submissionStyles ?? new Error("the format rules never read this list"))
          : sql.includes("app.my_citation_style")
            ? (answer.style ?? new Error("the first version never reads the style"))
            : sql.includes("app.my_submitted_citation_style")
              ? (answer.submittedStyle ??
                new Error("only the third version reads the style of the work"))
              : sql.includes("assignment_institution_config")
                ? []
                : sql.includes("work_rules_choice_of")
                  ? (answer.choice ?? [{ mode: "unit", profileId: null }])
                  : sql.includes("student_workspace")
                    ? [{}]
                    : sql.includes("read_institution_values")
                      ? (answer.settings ?? [])
                      : answer.template;
    if (rows instanceof Error) throw rows;
    return rows;
  });
  const withActor: WithActor = (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await query(sql);
        void values;
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createFormatRulesRoutesFor({ withActor }, answer.packageOf),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1`;
  const send = (path: string, headers: Record<string, string> = { cookie: COOKIE }) =>
    fetch(`${base}${path}`, { headers });
  return { send, query };
}

const failure = (code: string) => Object.assign(new Error(code), { code });
/** One row of app.my_assignment_requirements; its columns are snake_case. */
const requirementsRow = (outcome: string, min: number | null, max: number | null) => [
  Object.fromEntries([
    ["outcome", outcome],
    ["word_min", min],
    ["word_max", max],
  ]),
];
const RANGE = requirementsRow("found", 800, 1200);
const NOT_ENROLLED = requirementsRow("not_found", null, null);

it("composes the word range with the frozen skeleton", async () => {
  const { send } = await serve({ requirements: RANGE, template: [FROZEN_ROW] });
  const response = await send(PATH);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    wordMin: 800,
    wordMax: 1200,
    minSources: 0,
    requiredSections: ["Uvod", "Zaključak"],
    citationStyle: "fpzg",
    font: null,
    size: null,
    spacing: null,
  });
});

it("keeps the open ends of the word range null and has no sections without a template", async () => {
  const { send } = await serve({
    requirements: requirementsRow("found", null, 500),
    template: [],
  });
  expect(await (await send(PATH)).json()).toMatchObject({
    wordMin: null,
    wordMax: 500,
    requiredSections: [],
    citationStyle: "fpzg",
  });
});

// SRV-LEKTA-VEZA: the rules package of the institution's Lekta profile. The package is
// invented and passed as the catalogue, so a new extract of a real package changes nothing here;
// the stored profile is a real id because only those pass the settings catalogue.
const profile = (value: unknown) => [{ key: "lekta.profile", value }];
const PROFILE = "agr-diplomski";
const izvor = { datoteka: "izmisljeni-izvor.json", lokator: "odjeljak 1" };
const rule = (checkId: string, vrijednost: unknown, status: "potvrdeno" | "nepotvrdeno") => ({
  id: `${PROFILE}--${checkId}`,
  ruleId: `${PROFILE}--${checkId}`,
  checkId,
  podrucje: "format",
  category: checkId === "citation-style" ? "citation" : "format",
  opis: `Izmisljeno pravilo ${checkId}`,
  label: `Izmisljeno pravilo ${checkId}`,
  vrijednost,
  status,
  izvor,
});
const INVENTED: LektaPackage = {
  packageVersion: "3.2.1",
  lektaCommit: "0123456789ab",
  jezik: "hr",
  fakultet: "izmisljeni",
  profil: PROFILE,
  izvori: [{ datoteka: izvor.datoteka, sha256: "b".repeat(64) }],
  pravila: [
    rule("font", ["Izmisljeni Font", "Drugi Font"], "potvrdeno"),
    rule("font-size", 11, "potvrdeno"),
    rule("line-spacing", 2, "nepotvrdeno"),
    rule("citation-style", "apa", "nepotvrdeno"),
  ],
};
const INVENTED_CATALOG = (id: string | null) => (id === PROFILE ? INVENTED : null);

it("fills font, size and spacing from the verified rules of the institution's package", async () => {
  const { send } = await serve({
    requirements: RANGE,
    template: [FROZEN_ROW],
    settings: profile(PROFILE),
    packageOf: INVENTED_CATALOG,
  });
  const response = await send(PATH);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    wordMin: 800,
    wordMax: 1200,
    minSources: 0,
    requiredSections: ["Uvod", "Zaključak"],
    citationStyle: "fpzg",
    font: "Izmisljeni Font",
    size: 11,
    // the spacing rule and the citation style are unverified: listed, never applied
    spacing: null,
    facultyRules: {
      profileId: PROFILE,
      packageVersion: "3.2.1",
      citationStyle: null,
      titlePageTemplateId: null,
      declarationId: null,
      rules: INVENTED.pravila.map((r) => ({
        ruleId: r.ruleId,
        label: r.label,
        category: r.category,
        value: r.vrijednost,
        status: r.status === "potvrdeno" ? "verified" : "unverified",
      })),
    },
  });
});

it("serves the bundled catalogue by default", async () => {
  const { send } = await serve({
    requirements: RANGE,
    template: [],
    settings: profile("efzg-zavrsni"),
  });
  const body = (await (await send(PATH)).json()) as { facultyRules?: { profileId: string } };
  expect(body.facultyRules?.profileId).toBe("efzg-zavrsni");
});

// A catalogue without any package: whatever paketi/ holds, the profile has none.
const NO_PACKAGES = () => null;

it.each([
  ["no profile is set", [], undefined],
  ["the profile has no package", profile(PROFILE), NO_PACKAGES],
  ["the stored profile is not in the catalogue", profile("izmisljeni-profil"), undefined],
])("keeps the answer as before when %s", async (_name, settings, packageOf) => {
  const { send } = await serve({
    requirements: RANGE,
    template: [FROZEN_ROW],
    settings,
    ...(packageOf === undefined ? {} : { packageOf }),
  });
  const body = (await (await send(PATH)).json()) as Record<string, unknown>;
  expect(body).toMatchObject({ font: null, size: null, spacing: null });
  expect(body).not.toHaveProperty("facultyRules");
});

// SRV-PRAVILA-FAKULTETA: the student's choice for the work decides whose package applies.
it("follows the student's choice of another faculty's profile", async () => {
  const { send } = await serve({
    requirements: RANGE,
    template: [],
    settings: profile("efzg-zavrsni"),
    choice: [{ mode: "other", profileId: PROFILE }],
    packageOf: INVENTED_CATALOG,
  });
  const body = (await (await send(PATH)).json()) as Record<string, unknown>;
  expect(body).toMatchObject({ font: "Izmisljeni Font", size: 11 });
  expect((body.facultyRules as { profileId: string }).profileId).toBe(PROFILE);
});

it("has no faculty rules when the student writes freely, though the institution has a package", async () => {
  const { send } = await serve({
    requirements: RANGE,
    template: [FROZEN_ROW],
    settings: profile(PROFILE),
    choice: [{ mode: "free", profileId: null }],
    packageOf: INVENTED_CATALOG,
  });
  const body = (await (await send(PATH)).json()) as Record<string, unknown>;
  expect(body).toMatchObject({ requiredSections: ["Uvod", "Zaključak"], font: null, size: null });
  expect(body).not.toHaveProperty("facultyRules");
});

it("keeps the institution's package when the read of the choice is refused", async () => {
  const { send } = await serve({
    requirements: RANGE,
    template: [],
    settings: profile(PROFILE),
    choice: failure("ZD403"),
    packageOf: INVENTED_CATALOG,
  });
  const body = (await (await send(PATH)).json()) as { facultyRules?: { profileId: string } };
  expect(body.facultyRules?.profileId).toBe(PROFILE);
});

it("answers 503 when the read of the choice fails otherwise, without its detail", async () => {
  const { send } = await serve({
    requirements: RANGE,
    template: [],
    settings: profile(PROFILE),
    choice: new Error("secret detail"),
    packageOf: INVENTED_CATALOG,
  });
  const response = await send(PATH);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret detail");
});

it("answers 503 when the profile read fails, without its detail", async () => {
  const { send } = await serve({
    requirements: RANGE,
    template: [],
    settings: new Error("secret detail"),
  });
  const response = await send(PATH);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret detail");
});

it("answers a foreign assignment of an institution with a package as 404, reading nothing else", async () => {
  const { send, query } = await serve({
    requirements: NOT_ENROLLED,
    template: [FROZEN_ROW],
    settings: profile(PROFILE),
    packageOf: INVENTED_CATALOG,
  });
  const response = await send(PATH);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("Izmisljen");
  expect(query).toHaveBeenCalledTimes(1);
});

it("answers a foreign assignment as 404 and never reads its template", async () => {
  const { send, query } = await serve({ requirements: NOT_ENROLLED, template: [FROZEN_ROW] });
  const response = await send(PATH);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("Uvod");
  expect(query).toHaveBeenCalledTimes(1);
});

it("still answers the word range for an assignment the template read does not know", async () => {
  const { send } = await serve({ requirements: RANGE, template: failure("ZD403") });
  const response = await send(PATH);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ wordMin: 800, requiredSections: [] });
});

it.each([
  [
    "no session in the database (word range)",
    { requirements: failure("ZD401"), template: [] },
    401,
  ],
  [
    "no session in the database (template)",
    { requirements: RANGE, template: failure("ZD401") },
    401,
  ],
  ["a failing range read", { requirements: new Error("secret detail"), template: [] }, 503],
  ["a failing template read", { requirements: RANGE, template: new Error("secret detail") }, 503],
  ["input the template read refuses", { requirements: RANGE, template: failure("ZD422") }, 503],
])("maps %s", async (_name, answer, status) => {
  const { send } = await serve(answer);
  const response = await send(PATH);
  expect(response.status).toBe(status);
  expect(await response.text()).not.toContain("secret detail");
});

it("answers a malformed assignment id as 404 without asking the database", async () => {
  const { send, query } = await serve({ requirements: RANGE, template: [] });
  expect((await send("/student/assignments/nije-uuid/format-rules")).status).toBe(404);
  expect(query).not.toHaveBeenCalled();
});

it("refuses a query before the database, and needs a session", async () => {
  const { send, query } = await serve({ requirements: RANGE, template: [] });
  expect((await send(`${PATH}?x=1`)).status).toBe(422);
  expect((await send(PATH, {})).status).toBe(401);
  expect(query).not.toHaveBeenCalled();
});

it("reads an upper-case id as its lower-case form", async () => {
  const { send } = await serve({ requirements: RANGE, template: [] });
  expect((await send(`/student/assignments/${ID.toUpperCase()}/format-rules`)).status).toBe(200);
});

// ARH-E5: the later versions give the same rules, v2 with the current style of the
// institution and v3 (D-332) with the style of the work; each asks its own reader.
describe.each([
  ["v2", "app.my_citation_style", "style", {}],
  ["v3", "app.my_submitted_citation_style", "submittedStyle", { printVersion: 4 }],
] as const)("GET …/format-rules/%s", (version, reader, answers, printed) => {
  const LATER = `${PATH}/${version}`;
  const readsStyle = (query: { mock: { calls: string[][] } }) =>
    query.mock.calls.some(([sql]) => sql!.includes(reader));

  it.each(["fpzg", "apa", "chicago", "ieee", "vancouver", "fusnote"])(
    "gives %s as the database resolves it, and the rest as the first version does",
    async (style) => {
      const { send } = await serve({
        requirements: RANGE,
        template: [FROZEN_ROW],
        [answers]: [{ style, printVersion: 4 }],
      });
      const [first, later] = [await send(PATH), await send(LATER)];
      expect([first.status, later.status]).toEqual([200, 200]);
      const body = (await first.json()) as { citationStyle: string };
      expect(body.citationStyle).toBe("fpzg");
      expect(await later.json()).toEqual({ ...body, citationStyle: style, ...printed });
    },
  );

  it("answers a foreign assignment as 404 and never reads its style", async () => {
    const { send, query } = await serve({
      requirements: NOT_ENROLLED,
      template: [],
      [answers]: [{ style: "apa" }],
    });
    const response = await send(LATER);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("apa");
    expect(readsStyle(query)).toBe(false);
  });

  it.each([
    ["no session in the database", failure("ZD401"), 401],
    ["a refused relation", failure("ZD403"), 404],
    ["a failing read", new Error("secret detail"), 503],
    ["no style", [{ style: null }], 503],
    ["a style outside the list", [{ style: "secret detail", printVersion: 1 }], 503],
  ])("maps %s", async (_name, style, status) => {
    const { send } = await serve({ requirements: RANGE, template: [], [answers]: style });
    const response = await send(LATER);
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("secret detail");
  });

  it("refuses a query, a malformed id and a missing session before the database", async () => {
    const { send, query } = await serve({ requirements: RANGE, template: [] });
    expect((await send(`${LATER}?x=1`)).status).toBe(422);
    expect((await send(`/student/assignments/nije-uuid/format-rules/${version}`)).status).toBe(404);
    expect((await send(LATER, {})).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
});

// LEKTA-PRAVILA-PRI-PREDAJI: v3 alone gives a submitted work the rules of its submission.
describe("the faculty's rules of a submitted work", () => {
  const OLDER: LektaPackage = { ...INVENTED, packageVersion: "3.0.0" };
  const rulesOf: LektaRulesOf = (id, release) => {
    if (release === undefined) return INVENTED_CATALOG(id);
    if (release !== "aaaaaaaaaaaa" && release !== LEKTA_FIRST_RELEASE)
      throw new Error("secret detail");
    return id === PROFILE ? OLDER : null;
  };
  const ask = async (version: string, submittedRules: object[], settings = profile(PROFILE)) => {
    const { send } = await serve({
      requirements: RANGE,
      template: [FROZEN_ROW],
      settings,
      packageOf: rulesOf,
      style: [{ style: "apa" }],
      submittedStyle: [{ style: "apa", printVersion: null }],
      submittedRules,
    });
    const response = await send(`${PATH}${version}`);
    const body = (await response.json()) as { facultyRules?: { packageVersion: string } };
    return [response.status, body.facultyRules?.packageVersion];
  };
  const recorded = [{ release: "aaaaaaaaaaaa", profileId: PROFILE }];

  it("keeps the recorded release and profile in v3 and names the rules of now before it", async () => {
    expect(await ask("/v3", recorded)).toEqual([200, "3.0.0"]);
    expect(await ask("/v3", recorded, profile("drugi-profil"))).toEqual([200, "3.0.0"]);
    expect(await ask("/v3", [])).toEqual([200, "3.2.1"]);
    for (const version of ["", "/v2"]) expect(await ask(version, recorded)).toEqual([200, "3.2.1"]);
  });

  it("keeps the first release when the click named none, and no rules where none held", async () => {
    expect(await ask("/v3", [{ release: null, profileId: PROFILE }])).toEqual([200, "3.0.0"]);
    for (const release of [null, "aaaaaaaaaaaa"])
      expect(await ask("/v3", [{ release, profileId: null }])).toEqual([200, undefined]);
  });

  it("is 503 for a release the server never had, never other rules", async () => {
    const unknown = [{ release: "ffffffffffff", profileId: PROFILE }];
    expect(await ask("/v3", unknown)).toEqual([503, undefined]);
  });
});

// D-332: the style of every submission of the caller, each frozen at its own moment.
describe("GET …/submissions/citation-styles", () => {
  const STYLES = `/student/assignments/${ID}/submissions/citation-styles`;
  const FIRST = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a01";
  const SECOND = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a02";
  const styles = (submissionStyles: object[] | Error) =>
    serve({ requirements: RANGE, template: [], submissionStyles });

  it("gives the id, the style and the version of every submission and nothing else", async () => {
    const { send } = await styles([
      {
        submissionId: FIRST,
        style: "apa",
        printVersion: 1,
        requestedAt: "2026-10-01T10:00:00.000Z",
      },
      { submissionId: SECOND, style: "ieee", printVersion: 0 },
    ]);
    const response = await send(STYLES);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      submissions: [
        { submissionId: FIRST, citationStyle: "apa", printVersion: 1 },
        { submissionId: SECOND, citationStyle: "ieee", printVersion: null },
      ],
    });
  });

  it("gives an empty list when nothing was submitted", async () => {
    const response = await (await styles([])).send(STYLES);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ submissions: [] });
  });

  it.each([
    ["no session in the database", failure("ZD401"), 401],
    ["a refused relation", failure("ZD403"), 404],
    ["a failing read", new Error("secret detail"), 503],
    ["no style", [{ submissionId: FIRST, style: null }], 503],
    [
      "a style outside the list",
      [{ submissionId: FIRST, style: "secret detail", printVersion: 1 }],
      503,
    ],
    ["no print version", [{ submissionId: FIRST, style: "apa" }], 503],
  ])("maps %s", async (_name, answer, status) => {
    const response = await (await styles(answer)).send(STYLES);
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("secret detail");
  });

  it("refuses a malformed id and a missing session before the database", async () => {
    const { send, query } = await styles([]);
    const malformed = "/student/assignments/nije-uuid/submissions/citation-styles";
    expect((await send(malformed)).status).toBe(404);
    expect((await send(STYLES, {})).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
});
