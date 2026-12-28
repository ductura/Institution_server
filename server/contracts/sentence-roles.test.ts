// RAZ-4-ULOGE-UGOVOR-SRV: the contract of work.sentence-roles.get, the role of
// each sentence of a submitted work. The answer names a sentence only by its
// place and one role of a closed list; it has no field for text, a number of
// any kind about the work, authorship or a grade (PRODUCT §5).
import { readFileSync } from "node:fs";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { CONTRACT_ONLY, ROUTES } from "./index.ts";
import { SENTENCE_ROLES, sentenceRolesGet } from "./routes/index.ts";

type Sentence = { block: number; start: number; end: number; role: string };
type Answer = { revision: number; modelVersion: string; sentences: Sentence[] };

const { vectors } = JSON.parse(
  readFileSync(new URL("./vectors/work.sentence-roles.get.json", import.meta.url), "utf8"),
) as { vectors: { name: string; kind: string; response: { body: Answer } }[] };
const BODY = sentenceRolesGet.responses[0]!.body as TSchema;
const sentence: Sentence = { block: 0, start: 0, end: 12, role: "thesis" };
const answer: Answer = { revision: 0, modelVersion: "raz-uloge-v1", sentences: [sentence] };
const without = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const accepts = (value: unknown) => Value.Check(BODY, value);

describe("work.sentence-roles.get", () => {
  it("is a read for the teacher of the work, without a handler yet", () => {
    expect(ROUTES).toContain(sentenceRolesGet);
    expect(sentenceRolesGet.method).toBe("GET");
    expect(sentenceRolesGet.path).toBe("/api/v1/works/{documentId}/sentence-roles");
    expect(sentenceRolesGet.access).toBe("course_teacher");
    expect(Object.keys(sentenceRolesGet.request)).toEqual(["params"]);
    expect(CONTRACT_ONLY).toContain("work.sentence-roles.get");
  });

  it("refuses with the five errors of the contract and the second factor every teacher route has", () => {
    expect(sentenceRolesGet.errors.map((e) => `${e.status} ${e.code} ${e.key}`)).toEqual([
      "401 unauthorized errors.unauthorized",
      "404 not_found errors.notFound",
      "409 work_not_submitted errors.workNotSubmitted",
      "409 model_not_released errors.modelNotReleased",
      "503 unavailable errors.unavailable",
      "403 forbidden errors.forbidden",
    ]);
  });

  it("takes each of the nine roles and no other word", () => {
    expect(SENTENCE_ROLES).toHaveLength(9);
    for (const role of SENTENCE_ROLES)
      expect(accepts({ ...answer, sentences: [{ ...sentence, role }] }), role).toBe(true);
    for (const role of ["teza", "Thesis", "", null, "claim"])
      expect(accepts({ ...answer, sentences: [{ ...sentence, role }] }), String(role)).toBe(false);
  });

  it("takes the first revision, an empty list and no missing field", () => {
    expect(accepts(answer)).toBe(true);
    expect(accepts({ ...answer, sentences: [] })).toBe(true);
    for (const key of Object.keys(answer)) {
      expect(accepts(without(answer, key)), key).toBe(false);
    }
    for (const key of Object.keys(sentence)) {
      expect(accepts({ ...answer, sentences: [without(sentence, key)] }), key).toBe(false);
    }
  });

  it("refuses an offset or a revision that is negative, no integer or an empty range from 0", () => {
    for (const bad of [{ block: -1 }, { start: -1 }, { start: 0.5 }, { end: 0 }, { end: "12" }])
      expect(accepts({ ...answer, sentences: [{ ...sentence, ...bad }] })).toBe(false);
    for (const revision of [-1, 1.5, null]) expect(accepts({ ...answer, revision })).toBe(false);
    for (const modelVersion of ["", "raz uloge", "raz-uloge-v1\n", "a".repeat(65)])
      expect(accepts({ ...answer, modelVersion })).toBe(false);
  });

  it("has no place for text, a probability, a share, a count or a grade", () => {
    for (const extra of [
      "text",
      "probability",
      "confidence",
      "share",
      "count",
      "grade",
      "author",
    ]) {
      expect(accepts({ ...answer, [extra]: 1 }), extra).toBe(false);
      expect(accepts({ ...answer, sentences: [{ ...sentence, [extra]: 1 }] }), extra).toBe(false);
    }
  });

  // What the schema cannot say: the order of the sentences and end after start.
  it("its success vectors are in document order, without overlap, and use every role", () => {
    const answers = vectors.filter((v) => v.kind === "success").map((v) => v.response.body);
    expect(answers.map((body) => body.sentences.length)).toEqual([9, 0]);
    for (const { sentences } of answers)
      sentences.forEach((s, i) => {
        expect(s.end).toBeGreaterThan(s.start);
        const before = sentences[i - 1];
        if (before === undefined) return;
        expect(s.block).toBeGreaterThanOrEqual(before.block);
        if (s.block === before.block) expect(s.start).toBeGreaterThanOrEqual(before.end);
      });
    expect(new Set(answers[0]!.sentences.map((s) => s.role))).toEqual(new Set(SENTENCE_ROLES));
  });
});
