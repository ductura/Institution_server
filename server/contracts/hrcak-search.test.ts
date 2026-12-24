// HR-1 (D-340, attack plan Ductus#2085): the contract of
// sources.hrcak-search.post. The numbers are the items of the attack plan.
import { readFileSync } from "node:fs";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { CONTRACT_ONLY, ROUTES } from "./index.ts";
import { hrcakSearchPost } from "./routes/index.ts";

type Result = { recordUrl: string; source: Record<string, unknown> } & Record<string, unknown>;
type Answer = { results: Result[]; refreshedOn: string };

const { vectors } = JSON.parse(
  readFileSync(new URL("./vectors/sources.hrcak-search.post.json", import.meta.url), "utf8"),
) as { vectors: { name: string; response: { body: unknown } }[] };
const found = vectors.find((v) => v.name === "found")!.response.body as Answer;
const answer: TSchema = hrcakSearchPost.responses[0]!.body;
const request: TSchema = hrcakSearchPost.request.body;

/** The found answer with its first result changed. */
const withResult = (change: Record<string, unknown>) => ({
  ...found,
  results: [{ ...found.results[0]!, ...change }],
});

describe("sources.hrcak-search.post", () => {
  it("has a contract and no handler while the search waits for the DPIA (3.1)", () => {
    expect(ROUTES).toContain(hrcakSearchPost);
    expect(CONTRACT_ONLY).toContain("sources.hrcak-search.post");
  });

  it("takes the text only in the body, never in the address (7.5)", () => {
    expect(hrcakSearchPost.method).toBe("POST");
    expect(hrcakSearchPost.path).toBe("/api/v1/sources/hrcak/search");
    expect(Object.keys(hrcakSearchPost.request).sort()).toEqual([
      "body",
      "contentType",
      "maxBodyBytes",
    ]);
  });

  it("takes a text of 3 to 300 characters and nothing else (8.1)", () => {
    for (const query of ["abc", "a".repeat(300), "100 % _ '; -- \" & | !"])
      expect(Value.Check(request, { query }), query).toBe(true);
    for (const body of [{ query: "ab" }, { query: "a".repeat(301) }, {}, { query: 1 }])
      expect(Value.Check(request, body)).toBe(false);
    expect(Value.Check(request, { query: "abc", studentId: "x" })).toBe(false);
  });

  it("links only to a record on Hrcak (5.3)", () => {
    expect(Value.Check(answer, found)).toBe(true);
    for (const recordUrl of [
      "http://hrcak.srce.hr/900001",
      "https://hrcak.srce.hr/",
      "https://hrcak.srce.hr/0",
      "https://hrcak.srce.hr/file/900001",
      "https://hrcak.srce.hr/pretraga",
      "https://hrcak.srce.hr/900001?x=1",
      "https://hrcak.srce.hr/900001\n",
      "https://hrcak.srce.hr.example.invalid/900001",
      "https://hrcakxsrce.hr/900001",
      "https://hrcak.srce.hr@example.invalid/900001",
      "javascript:alert(1)//https://hrcak.srce.hr/900001",
    ])
      expect(Value.Check(answer, withResult({ recordUrl })), recordUrl).toBe(false);
    const unlinked = { source: found.results[0]!.source };
    expect(Value.Check(answer, { ...found, results: [unlinked] })).toBe(false);
  });

  it("leaves out what a record does not have and refuses an impossible year (5.5)", () => {
    const bare = { type: "article", title: "Naslov", authors: [] };
    expect(Value.Check(answer, withResult({ source: bare }))).toBe(true);
    expect(Value.Check(answer, withResult({ source: { ...bare, year: 20266 } }))).toBe(false);
    expect(Value.Check(answer, withResult({ source: { ...bare, year: null } }))).toBe(false);
  });

  it("bounds the title and the authors (5.7)", () => {
    const source = found.results[0]!.source;
    const authors = Array.from({ length: 51 }, () => ({ name: "Ana Primjer" }));
    expect(Value.Check(answer, withResult({ source: { ...source, authors } }))).toBe(false);
    const title = "a".repeat(1001);
    expect(Value.Check(answer, withResult({ source: { ...source, title } }))).toBe(false);
  });

  it("names the language of a title only by its code (5.6)", () => {
    expect(Value.Check(answer, withResult({ titleLanguage: "eng" }))).toBe(true);
    for (const titleLanguage of ["", "HR", "hrvatski", 'hr"'])
      expect(Value.Check(answer, withResult({ titleLanguage }))).toBe(false);
  });

  it("has no field for an abstract, keywords, a licence, a file, the text or a student (5.8, 7.9)", () => {
    for (const key of ["abstract", "keywords", "license", "fileUrl", "studentId", "score"]) {
      expect(Value.Check(answer, withResult({ [key]: "x" })), key).toBe(false);
      const source = { ...found.results[0]!.source, [key]: "x" };
      expect(Value.Check(answer, withResult({ source })), key).toBe(false);
    }
    for (const key of ["query", "institutionId", "total"])
      expect(Value.Check(answer, { ...found, [key]: "x" }), key).toBe(false);
  });

  it("gives at most ten results and always the day of the last refresh (6.8, 8.5)", () => {
    const results = (count: number) => Array.from({ length: count }, () => found.results[0]!);
    expect(Value.Check(answer, { ...found, results: results(10) })).toBe(true);
    expect(Value.Check(answer, { ...found, results: results(11) })).toBe(false);
    expect(Value.Check(answer, { results: [] })).toBe(false);
    for (const refreshedOn of ["2026-13-01", "2026-12-32", "2026-12-23T00:00:00.000Z", null])
      expect(Value.Check(answer, { ...found, refreshedOn })).toBe(false);
  });

  it("refuses another origin, no session, no right and a search that is off (3.4, 7.1, 7.2, 7.7)", () => {
    const errors = hrcakSearchPost.errors.map(({ status, code }) => `${status} ${code}`);
    expect(errors).toEqual(
      expect.arrayContaining([
        "401 unauthorized",
        "403 forbidden",
        "403 origin_missing",
        "403 origin_mismatch",
        "403 cross_site",
        "422 invalid_input",
        "503 unavailable",
      ]),
    );
  });
});
