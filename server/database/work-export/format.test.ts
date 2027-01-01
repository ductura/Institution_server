// ED-PAPIR-WORD-SRV: the reader of the faculty's rules of an export. The submission
// before and after the text, under the caller's token; the profile of a found row becomes the package's format; no profile, an
// unknown package or not_found is null; a row it cannot vouch for throws. Every value is invented.
import { describe, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import {
  KNOWN_PRINT_VERSIONS,
  LEKTA_FIRST_RELEASE,
  RECORDED_PRINT_VERSION,
  type LektaPackage,
} from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { createWorkExportFormatReader } from "./format.ts";

const PACKAGE = {
  packageVersion: "7",
  pravila: [
    {
      ruleId: "demo-profil--margins",
      label: "Margine",
      category: "format",
      vrijednost: { top: 2, right: 2, bottom: 2, left: 3 },
      status: "potvrdeno",
    },
  ],
} as unknown as LektaPackage;

type Row = Record<string, unknown>;
const NONE: Row = {
  outcome: "none",
  submissionId: null,
  source: null,
  release: null,
  profileId: null,
};
const held = (over: Row = {}): Row => ({
  outcome: "submitted",
  submissionId: "s1",
  source: "click",
  release: "aaaaaaaaaaaa",
  profileId: "demo-profil",
  ...over,
});

/**
 * The answers about the citation style: a teacher has rows of OF_WORK_SUBMISSIONS, a student has
 * none and is asked for by the assignment of the own work.
 */
const TEACHER: Record<string, Row[]> = {
  "app.work_submission_citation_styles": [
    { assignmentId: "a1", submissionId: "s1", style: "apa", printVersion: 1 },
    { assignmentId: "a1", submissionId: "s2", style: "ieee", printVersion: 1 },
  ],
  "app.work_citation_style": [{ style: "vancouver" }],
  "app.work_chosen_citation_style": [{ outcome: "found", style: "vancouver", own: null }],
};
const STUDENT: Record<string, Row[]> = {
  "app.work_submission_citation_styles": [],
  "evidence.document": [{ assignmentId: "a1" }],
  "app.my_submission_citation_styles": TEACHER["app.work_submission_citation_styles"]!,
  "app.my_citation_style": [{ style: "vancouver" }],
  "app.work_chosen_citation_style": [{ outcome: "found", style: null, own: null }],
};
const styleOf = (styles: Record<string, Row[]>, sql: string): Row[] | undefined =>
  Object.entries(styles).find(([name]) => new RegExp(`${name}\\b`, "u").test(sql))?.[1];

/** `followed`: what app.work_export_rules answers before the text and, when it differs, after it. */
function reader(
  rows: Row[],
  known: string | null = "demo-profil",
  followed: readonly [Row[], Row[]?] = [[NONE]],
  styles: Record<string, Row[]> = TEACHER,
  versions: Row[] = [{ printVersion: 1 }],
  fields: Row[] = [{ title: "Ogledna tema", mentor: "Demo Mentor" }],
) {
  let asked = 0;
  const query = vi.fn(async (sql: string, _values?: readonly unknown[]) => {
    const answer = sql.includes("app.work_export_rules(")
      ? ((asked++ === 0 ? undefined : followed[1]) ?? followed[0])
      : sql.includes("app.work_export_format(")
        ? rows
        : sql.includes("app.work_export_print_version(")
          ? versions
          : sql.includes("app.work_export_print_fields(")
            ? fields
            : styleOf(styles, sql);
    if (answer === undefined) throw new Error(`not expected: ${sql}`);
    return { rows: answer, rowCount: answer.length };
  });
  const tokens: string[] = [];
  const withActor = (async (token: string, run: (tx: { query: typeof query }) => unknown) => {
    tokens.push(token);
    return run({ query });
  }) as unknown as WithActor;
  const packageOf = vi.fn((id: string | null, _release?: string) =>
    id === known ? PACKAGE : null,
  );
  const format = createWorkExportFormatReader(withRefs(withActor), packageOf);
  return {
    read: async (text: "saved" | "submitted" = "saved", revision: number | null = null) =>
      (await format("t", "doc-a", revision))(text),
    query,
    tokens,
    packageOf,
  };
}

describe("createWorkExportFormatReader", () => {
  const now = [{ outcome: "found", mode: "unit", profileId: "demo-profil" }];

  // FAK-4-SRV: a confirmed faculty style decides the print of a work, and of a submitted one only
  // from the version that records it.
  const efos = [{ outcome: "found", mode: "unit", profileId: "efos-diplomski" }];
  const submitted = held({ profileId: "efos-diplomski" });
  const unchosen = {
    ...TEACHER,
    "app.work_chosen_citation_style": [{ outcome: "found", style: null, own: null }],
  };

  it("prints a work that is not submitted by the confirmed spec of its faculty", async () => {
    expect(await reader(efos, "efos-diplomski", [[NONE]], unchosen).read()).toMatchObject({
      citationStyle: "apa",
      citationSpec: "hr:efos",
    });
  });

  it.each([
    [1, { citationStyle: "apa" }, false],
    [3, { citationStyle: "apa", citationSpec: "hr:efos" }, true],
  ])("reads a submission of print version %i by its own print", async (version, want, spec) => {
    const r = reader(efos, "efos-diplomski", [[submitted]], unchosen, [{ printVersion: version }]);
    const format = await r.read();
    expect(format).toMatchObject(want);
    expect("citationSpec" in format).toBe(spec);
  });

  it.each([
    [1, [[NONE]], "ieee"],
    [3, [[submitted]], "ieee"],
    [1, [[submitted]], "apa"],
  ] as const)(
    "prints the style the student chose where none is confirmed (print version %i)",
    async (version, followed, style) => {
      const chose = {
        ...TEACHER,
        "app.work_chosen_citation_style": [{ outcome: "found", style: null, own: "ieee" }],
      };
      const r = reader(now, null, [followed[0] as unknown as Row[]], chose, [
        { printVersion: version },
      ]);
      const format = await r.read();
      expect(format.citationStyle).toBe(style);
      expect("citationSpec" in format).toBe(false);
    },
  );

  it("asks under the caller's token before and after the text and returns the format of the work's profile", async () => {
    const r = reader(now);
    const format = await r.read("saved", 7);
    expect(r.tokens).toEqual(["t", "t"]);
    expect(r.query.mock.calls.map(([sql, values]) => [/app\.\w+/u.exec(sql)?.[0], values])).toEqual(
      [
        ["app.work_export_rules", ["doc-a", 7]],
        ["app.work_export_rules", ["doc-a", 7]],
        ["app.work_export_format", ["doc-a"]],
        ["app.work_submission_citation_styles", ["doc-a"]],
        ["app.work_citation_style", ["doc-a"]],
        ["app.work_export_print_fields", ["doc-a", null]],
        ["app.work_chosen_citation_style", ["doc-a", null]],
      ],
    );
    expect(r.packageOf.mock.calls).toEqual([["demo-profil"]]);
    expect(format).toMatchObject({
      faculty: { profileId: "demo-profil", packageVersion: "7" },
      citationStyle: "vancouver",
      fields: { title: "Ogledna tema", mentor: "Demo Mentor" },
    });
  });

  // ED-POB-132: what the fields "title" and "mentor" of the text print.
  it("reads the title and the mentor of the submission the print follows", async () => {
    const nameless = [{ title: "Ogledna tema", mentor: null }];
    const r = reader(now, "demo-profil", [[held()]], TEACHER, undefined, nameless);
    expect((await r.read()).fields).toEqual({ title: "Ogledna tema", mentor: null });
    expect(r.query.mock.calls.at(-1)?.[1]).toEqual(["doc-a", "s1"]);
  });

  it.each([
    ["no row", []],
    [
      "two rows",
      [
        { title: "A", mentor: null },
        { title: "A", mentor: null },
      ],
    ],
    ["no title", [{ title: null, mentor: null }]],
    ["a mentor that is not text", [{ title: "A", mentor: 7 }]],
  ])("prints no field from an answer with %s", async (_, rows) => {
    const r = reader(now, "demo-profil", [[NONE]], TEACHER, undefined, rows);
    await expect(r.read()).rejects.toThrow("work export print fields");
  });

  it("says the date is hidden only for a caller who may not be told who wrote the work", async () => {
    expect(await reader(now).read()).not.toHaveProperty("dateHidden");
    const withActor = (async (_token: string, run: (tx: { query: unknown }) => unknown) =>
      run({
        query: async (sql: string) => {
          const rows = sql.includes("work_export_rules")
            ? [NONE]
            : sql.includes("work_export_format")
              ? now
              : sql.includes("work_export_print_fields")
                ? [{ title: "Ogledna tema", mentor: null }]
                : (styleOf(TEACHER, sql) ?? []);
          return { rows, rowCount: rows.length };
        },
      })) as unknown as WithActor;
    const hidden = createWorkExportFormatReader(withRefs(withActor, { "label-a": "doc-a" }));
    expect(await (await hidden("t", "label-a", null))("saved")).toHaveProperty("dateHidden", true);
  });

  // LEKTA-PRAVILA-PRI-PREDAJI: the submission decides, whatever the work would follow now.
  it.each([
    ["the recorded release and profile", held(), "aaaaaaaaaaaa"],
    ["the first release when none was named", held({ release: null }), LEKTA_FIRST_RELEASE],
    ["the rules found when the record began", held({ source: "found" }), "aaaaaaaaaaaa"],
  ])("reads %s of a submitted version", async (_, row, asked) => {
    const other = [{ outcome: "found", mode: "unit", profileId: "drugi" }];
    const r = reader(other, "demo-profil", [[row]]);
    expect((await r.read()).faculty).toMatchObject({ profileId: "demo-profil" });
    expect(r.packageOf.mock.calls).toEqual([["demo-profil", asked]]);
  });

  it("is null for a version submitted without rules, and never the rules of now without a record", async () => {
    expect(
      (await reader(now, "demo-profil", [[held({ profileId: null })]]).read()).faculty,
    ).toBeNull();
    const none = held({ source: null, release: null, profileId: null });
    await expect(reader(now, "demo-profil", [[none]]).read()).rejects.toThrow("not recorded");
  });

  it.each([
    ["submitted between", [NONE], [held()]],
    ["withdrawn between", [held()], [NONE]],
    ["submitted again between", [held()], [held({ submissionId: "s2" })]],
  ])("throws when the work was %s the two reads", async (_, first, second) => {
    await expect(reader(now, "demo-profil", [first, second]).read()).rejects.toThrow("meanwhile");
  });

  it("throws for the text of a submission that no longer holds, submitted and withdrawn between", async () => {
    await expect(reader(now).read("submitted")).rejects.toThrow("meanwhile");
    expect((await reader(now, "demo-profil", [[held()]]).read("submitted")).faculty).not.toBeNull();
  });

  it.each([
    ["no row", []],
    ["two rows", [held(), held()]],
    ["an unknown outcome", [held({ outcome: "maybe" })]],
    ["no submission", [held({ submissionId: null })]],
    ["an unknown source", [held({ source: "guess" })]],
    ["a release that is not text", [held({ release: 7 })]],
    ["an empty profile", [held({ profileId: "" })]],
  ])("throws for a record with %s", async (_, rows) => {
    await expect(reader(now, "demo-profil", [rows]).read()).rejects.toThrow(
      "work export rules: row",
    );
  });

  it("leaves a missing session to the reader of the text, and hides no other failure", async () => {
    const failing = (code: string) =>
      createWorkExportFormatReader((async () => {
        throw Object.assign(new Error("db"), { code });
      }) as unknown as WithActor);
    const format = await failing("ZD401")("t", "doc-a", null);
    await expect(format("saved")).rejects.toMatchObject({ code: "ZD401" });
    await expect(failing("57P01")("t", "doc-a", null)).rejects.toMatchObject({ code: "57P01" });
  });

  it.each([
    ["free", { outcome: "found", mode: "free", profileId: null }],
    ["unit without a profile", { outcome: "found", mode: "unit", profileId: null }],
    ["not_found", { outcome: "not_found", mode: null, profileId: null }],
    ["a profile without a package", { outcome: "found", mode: "other", profileId: "nema" }],
  ])("is null for %s", async (_, row) => {
    expect((await reader([row]).read()).faculty).toBeNull();
  });

  it.each([
    ["no row", []],
    [
      "two rows",
      [
        { outcome: "not_found", mode: null, profileId: null },
        { outcome: "not_found", mode: null, profileId: null },
      ],
    ],
    ["an unknown outcome", [{ outcome: "maybe", mode: "unit", profileId: null }]],
    ["an unknown mode", [{ outcome: "found", mode: "loud", profileId: null }]],
    ["free with a profile", [{ outcome: "found", mode: "free", profileId: "demo-profil" }]],
    ["other without a profile", [{ outcome: "found", mode: "other", profileId: null }]],
    ["a profile that is not text", [{ outcome: "found", mode: "other", profileId: 7 }]],
    ["not_found with a mode", [{ outcome: "not_found", mode: "unit", profileId: null }]],
  ])("throws for %s", async (_, rows) => {
    await expect(reader(rows).read()).rejects.toThrow(/work export format/);
  });
});

// LEKTA-IZVOZ-STIL (DAN-1678, attack plan Ductus#2090, condition 1 and scenarios 12 to 15).
describe("the citation style of an export", () => {
  const now = [{ outcome: "found", mode: "unit", profileId: "demo-profil" }];
  const styleWith = async (
    followed: Row,
    styles: Record<string, Row[]>,
    text: "saved" | "submitted" = "saved",
  ) => (await reader(now, "demo-profil", [[followed]], styles).read(text)).citationStyle;

  it.each([
    ["the teacher", TEACHER],
    ["the student", STUDENT],
  ])("is the one of the submission the rules come from for %s, a saved text too", async (_, by) => {
    for (const text of ["saved", "submitted"] as const) {
      expect(await styleWith(held(), by, text)).toBe("apa");
      expect(await styleWith(held({ submissionId: "s2" }), by, text)).toBe("ieee");
    }
    expect(await styleWith(NONE, by)).toBe("vancouver");
  });

  it("finds the assignment of a team's document its other member exports", async () => {
    const member = {
      ...STUDENT,
      "evidence.document": [],
      "app.team_document_record": [{ assignmentId: "a1" }],
    };
    expect(await styleWith(held(), member)).toBe("apa");
    const r = reader(now, "demo-profil", [[held()]], member);
    await r.read();
    expect(r.query.mock.calls).toContainEqual([
      expect.stringContaining("app.my_submission_citation_styles("),
      ["a1"],
    ]);
  });

  // FAK-4-SRV: beside the style the files are printed in, the style of the faculty.
  it.each([
    ["the chosen one", "ieee", { id: null, family: "ieee", confirmed: true }],
    ["none of a server newer than this one", "novi", { id: null, family: null, confirmed: false }],
    [
      "none without a choice and a style of the faculty",
      null,
      { id: null, family: null, confirmed: false },
    ],
  ])("names %s as the style of the work, for the submission it follows", async (_, style, work) => {
    const chosen = { "app.work_chosen_citation_style": [{ outcome: "found", style, own: null }] };
    const r = reader(now, "demo-profil", [[held()]], { ...TEACHER, ...chosen });
    expect(await r.read()).toMatchObject({ citationStyle: "apa", workCitationStyle: work });
    expect(r.query.mock.calls.at(-1)?.[1]).toEqual(["doc-a", "s1"]);
  });

  it("makes no file when the chosen style is refused", async () => {
    const refused = {
      "app.work_chosen_citation_style": [{ outcome: "not_found", style: null, own: null }],
    };
    await expect(styleWith(NONE, { ...TEACHER, ...refused })).rejects.toThrow("chosen style");
  });

  it("is FPZG only for a style this server does not know", async () => {
    const newer = { ...TEACHER, "app.work_citation_style": [{ style: "novi-stil" }] };
    expect(await styleWith(NONE, newer)).toBe("fpzg");
  });

  it.each([
    ["a submission without its style", held({ submissionId: "s3" }), TEACHER],
    ["a student's submission without its style", held({ submissionId: "s3" }), STUDENT],
    ["no style of now", NONE, { ...TEACHER, "app.work_citation_style": [{ style: null }] }],
    ["no row of now", NONE, { ...STUDENT, "app.my_citation_style": [] }],
    [
      "a style that is not text",
      held(),
      { ...TEACHER, "app.work_submission_citation_styles": [{ submissionId: "s1", style: 7 }] },
    ],
    [
      "a work of no assignment",
      held(),
      { ...STUDENT, "evidence.document": [], "app.team_document_record": [] },
    ],
  ])("throws for %s, and never prints another one", async (_, followed, styles) => {
    await expect(styleWith(followed, styles)).rejects.toThrow(/style/u);
  });

  it("turns a refusal into a failure, so that a route does not answer 404 for it", async () => {
    let refused = false;
    const withActor = (async (_token: string, run: (tx: { query: unknown }) => unknown) =>
      run({
        query: async (sql: string) => {
          if (sql.includes("app.work_export_rules(")) return { rows: [NONE] };
          if (sql.includes("app.work_export_format(")) return { rows: now };
          refused = true;
          throw Object.assign(new Error("forbidden"), { code: "ZD403" });
        },
      })) as unknown as WithActor;
    const format = await createWorkExportFormatReader(withRefs(withActor))("t", "doc-a", null);
    const error: unknown = await format("saved").catch((thrown: unknown) => thrown);
    expect(refused).toBe(true);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toHaveProperty("code");
  });
});

// LEKTA-INACICA-ISPISA (DAN-1684, attack plan Ductus#2102, tests 3, 7a and 12).
describe("the print version of an export", () => {
  const now = [{ outcome: "found", mode: "unit", profileId: "demo-profil" }];
  const read = (followed: Row, versions?: Row[]) =>
    reader(now, "demo-profil", [[followed]], TEACHER, versions);

  it("is asked for the submission the rules come from, after the text", async () => {
    const r = read(held({ submissionId: "s2" }));
    expect(await r.read()).toMatchObject({ citationStyle: "ieee", printVersion: 1 });
    const asked = r.query.mock.calls.filter(([sql]) => sql.includes("print_version("));
    expect(asked.map(([, values]) => values)).toEqual([["doc-a", "s2"]]);
    expect(r.query.mock.calls.findIndex(([sql]) => sql.includes("print_version("))).toBe(2);
  });

  it.each(KNOWN_PRINT_VERSIONS)("is the one the submission was made under: %s", async (version) => {
    expect((await read(held(), [{ printVersion: version }]).read()).printVersion).toBe(version);
  });

  it("is not asked for a work without a submission, which prints under the one of now", async () => {
    const r = read(NONE, []);
    expect(await r.read()).toMatchObject({
      citationStyle: "vancouver",
      printVersion: RECORDED_PRINT_VERSION,
    });
  });

  it.each([
    ["recorded as no version", [{ printVersion: 0 }]],
    ["this code does not know", [{ printVersion: Math.max(...KNOWN_PRINT_VERSIONS) + 1 }]],
    ["the database does not name", [{ printVersion: null }]],
    ["that is not a number", [{ printVersion: "1" }]],
    ["without a row", []],
  ])("makes no file for a version %s", async (_, versions) => {
    await expect(read(held(), versions).read()).rejects.toThrow("print version");
  });
});
