import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  evidenceSchemaForEvents,
  isEvidenceSegment,
  isEvidenceSegmentSchema,
  isEvidenceSegmentV5,
} from "./evidence-segment-v2.ts";
import { verifyLektaEventHashes } from "./evidence-segment-v5.ts";
import { canonicalizeJcs } from "./jcs.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const schema = "ductus-evidence-segment-v5";
const suggestion = {
  suggestionId: "aaaaaaaa-aaaa-4000-8000-000000000001",
  profileId: "ogledni-profil",
  packageVersion: "1.2.0",
  ruleId: "jezik.zarez",
  textSha256: sha("č"),
};
const replace = (text: string) => ({
  stepType: "replace",
  from: 1,
  to: 1,
  slice: { content: [{ type: "text", text }] },
});
type Fields = Record<string, unknown>;
const accepted = { source: "lekta", lektaSuggestion: suggestion };
function segment(...events: Fields[]) {
  return {
    evidenceSchema: schema,
    canonicalization: "RFC8785-JCS",
    hashAlgorithm: "sha256",
    documentId: "rad-v5",
    sessionId: "sesija-v5",
    segmentId: "odsjek-v5",
    sequenceFrom: 1,
    sequenceTo: events.length,
    observedStartedAt: "2026-12-20T10:00:00.000Z",
    observedEndedAt: "2026-12-20T10:00:00.000Z",
    initialDocumentHash: sha("0"),
    finalDocumentHash: sha(String(events.length)),
    predecessorSegmentHash: null,
    captureContext: { editorModel: "prosemirror", transactionFormat: "ductus-edit-steps-v4" },
    evidenceProfileId: "standard-v1",
    events: events.map((event, i) => ({
      sequence: i + 1,
      beforeDocumentHash: sha(String(i)),
      afterDocumentHash: sha(String(i + 1)),
      steps: [replace("č")],
      ...event,
    })),
  };
}
const valid = (overrides: Fields) => isEvidenceSegmentV5(segment({ ...accepted, ...overrides }));

describe("Lekta segment v5 (T1–T4, T10, T13)", () => {
  it("pins the synthetic segment's canonical UTF-8 bytes without enabling ingest or receipts", () => {
    const value = segment(accepted);
    expect(isEvidenceSegmentV5(value)).toBe(true);
    expect(sha(canonicalizeJcs(value))).toBe(
      "bec9c63a05c62139727e45bb7321e3f93816a1eb6d6735f0d59138d2e82a50d5",
    );
    expect(isEvidenceSegment(value)).toBe(false);
    expect(isEvidenceSegmentSchema(schema)).toBe(false);
    expect(
      isEvidenceSegmentV5(
        new Proxy(value, {
          ownKeys() {
            throw new Error();
          },
        }),
      ),
    ).toBe(false);
  });

  it("requires a Lekta event and preserves the bindings of every other source", () => {
    const paste = { source: "paste", pasteExternal: "web" } as const;
    expect(evidenceSchemaForEvents([paste, { source: "lekta" }])).toBe(schema);
    expect(isEvidenceSegmentV5(segment(paste))).toBe(false);
    expect(isEvidenceSegmentV5(segment(paste, accepted))).toBe(true);
    expect(isEvidenceSegmentV5(segment({ source: "import" }, accepted))).toBe(false);
    expect(isEvidenceSegmentV5(segment({ source: "ai-transfer" }, accepted))).toBe(false);
    for (const source of ["applied-suggestion", "own-variant", "editor", "paste"]) {
      expect(isEvidenceSegmentV5(segment(accepted, { ...accepted, source }))).toBe(false);
    }
    expect(isEvidenceSegmentV5(segment({ source: "lekta" }))).toBe(false);
    expect(valid({ suggestionId: suggestion.suggestionId })).toBe(false);
    expect(valid({ pasteExternal: "web" })).toBe(false);
    for (const source of ["applied-suggestion", "own-variant"]) {
      expect(isEvidenceSegmentV5(segment(accepted, { source }))).toBe(false);
    }
    for (const version of [2, 3, 4]) {
      const earlier = (event: Fields) => ({
        ...segment(version === 4 ? paste : { source: "editor" }, event),
        evidenceSchema: "ductus-evidence-segment-v" + version,
      });
      expect(isEvidenceSegment(earlier({ source: "editor" }))).toBe(true);
      for (const event of [accepted, { ...accepted, source: "editor" }, { source: "lekta" }]) {
        expect(isEvidenceSegment(earlier(event))).toBe(false);
      }
    }
  });

  it("keeps batch suggestions in separate events and lets undo remain ordinary", () => {
    const next = (n: number) => ({
      source: "lekta",
      lektaSuggestion: { ...suggestion, suggestionId: suggestion.suggestionId.slice(0, -1) + n },
    });
    expect(isEvidenceSegmentV5(segment(accepted, next(2), next(3)))).toBe(true);
    expect(isEvidenceSegmentV5(segment(accepted, { source: "unattributed" }, next(2)))).toBe(true);
  });

  it("requires exactly the five accepted fields and the format-rules profile shape", () => {
    const check = (fields: Fields) => valid({ lektaSuggestion: { ...suggestion, ...fields } });
    for (const key of Object.keys(suggestion)) {
      const partial: Fields = { ...suggestion };
      delete partial[key];
      expect(valid({ lektaSuggestion: partial })).toBe(false);
      expect(check({ [key]: null })).toBe(false);
    }
    expect(
      check({
        profileId: "a".repeat(120),
        packageVersion: "1.0." + "0".repeat(36),
        ruleId: "a".repeat(128),
      }),
    ).toBe(true);
    for (const fields of [
      { suggestionId: suggestion.suggestionId.toUpperCase() },
      { suggestionId: "00000000-0000-0000-0000-000000000000" },
      { suggestionId: suggestion.suggestionId.replace("4000", "1000") },
      { profileId: "a".repeat(121) },
      { profileId: "a--b" },
      { profileId: "A" },
      { packageVersion: "1.0" },
      { packageVersion: "1.0." + "0".repeat(37) },
      { ruleId: ".r" },
      { ruleId: "a".repeat(129) },
      { ruleId: "č" },
      { textSha256: "A".repeat(64) },
      { textSha256: "a".repeat(63) },
      { text: "č" },
      { verdict: "ok" },
    ])
      expect(check(fields)).toBe(false);
  });

  it("accepts only one inline replacement with at most 2000 UTF-16 units", () => {
    const step = replace("č");
    const deletion = { stepType: "replace", from: 1, to: 2, removedSha256: sha("x") };
    const limit = "🙂".repeat(1000);
    expect(sha("č")).not.toBe(sha("č".normalize("NFD")));
    const marked = (text: string) => ({
      ...step,
      slice: {
        content: [
          { type: "text", text: limit.slice(2) },
          { type: "text", text, marks: [{ type: "bold" }] },
        ],
      },
    });
    expect(valid({ steps: [marked("🙂")] })).toBe(true);
    expect(valid({ steps: [marked("🙂x")] })).toBe(false);
    for (const text of [limit, "č", "č".normalize("NFD"), ""]) {
      expect(
        valid({
          steps: [text ? replace(text) : deletion],
          lektaSuggestion: { ...suggestion, textSha256: sha(text) },
        }),
      ).toBe(true);
    }
    expect(valid({ steps: [{ ...step, ...deletion }], touchedNodeIds: ["a"] })).toBe(true);
    expect(valid({ touchedNodeIds: ["a", "b"] })).toBe(false);
    for (const steps of [
      [replace(limit + "!")],
      [step, step],
      [step, { ...step, from: 2, to: 2 }],
      [{ ...deletion, from: 0 }],
      [{ stepType: "replace", from: 1, to: 3, structure: true }],
      [{ stepType: "addMark", from: 1, to: 2, mark: { type: "bold" } }],
      [{ ...step, slice: { content: [{ type: "inlineFormula", tex: "x" }] } }],
      [
        {
          ...step,
          slice: {
            content: [
              { type: "paragraph", id: null },
              { type: "paragraph", id: null },
            ],
            openStart: 1,
            openEnd: 1,
          },
        },
      ],
    ])
      expect(valid({ steps })).toBe(false);
  });
});

describe("T5: Lekta event text and suggestion hashes", () => {
  // Independent answers from Python hashlib over UTF-8 and sorted compact JSON
  // (ASCII keys and values only in these suggestion objects).
  it.each([
    ["č", "33a45fa2a5242d3ac2511e58db70d6b38b0f3f4d63b5bc88c2f2ee114f3ffbe9"],
    ["c\u030c", "f9dac19e13e68f80bbc561f87d1830af9bc805a0402383fd271acc5607b28984"],
    ["", "fdf8a1ed9a1690505409d6190280335771a4736ecf1e6d91025fcb4067555cb3"],
  ] as const)(
    "checks the exact inserted text %j, including a deletion",
    async (text, suggestionSha256) => {
      const deletion = { stepType: "replace", from: 1, to: 2, removedSha256: sha("x") };
      const steps = [text ? { ...replace(text), ...deletion } : deletion];
      const event = {
        source: "lekta",
        steps,
        lektaSuggestion: { ...suggestion, textSha256: sha(text) },
      };
      expect(await verifyLektaEventHashes(segment({ source: "editor" }, event))).toEqual({
        ok: true,
        links: [{ sequence: 2, suggestionId: suggestion.suggestionId, suggestionSha256 }],
      });
      const wrong = {
        ...event,
        lektaSuggestion: { ...suggestion, textSha256: sha(text === "č" ? "c\u030c" : "č") },
      };
      expect(isEvidenceSegmentV5(segment(wrong))).toBe(true);
      expect(await verifyLektaEventHashes(segment(wrong))).toEqual({
        ok: false,
        reason: "invalid",
      });
    },
  );

  it("joins adjacent text runs across marks without adding separators", async () => {
    const step = {
      ...replace(""),
      slice: {
        content: [
          { type: "text", text: "A" },
          { type: "text", text: "🙂", marks: [{ type: "bold" }] },
        ],
      },
    };
    const event = {
      ...accepted,
      steps: [step],
      lektaSuggestion: { ...suggestion, textSha256: sha("A🙂") },
    };
    expect(await verifyLektaEventHashes(segment(event))).toEqual({
      ok: true,
      links: [
        {
          sequence: 1,
          suggestionId: suggestion.suggestionId,
          suggestionSha256: "ab8d991a11713d9d4373218d2ae13a6ce147f02a363125dc5d868eab40384df7",
        },
      ],
    });
  });

  it("rejects a later mismatch as a whole and checks syntax even for a matching digest", async () => {
    const other = { ...suggestion, suggestionId: "aaaaaaaa-aaaa-4000-8000-000000000002" };
    const batch = segment(accepted, { ...accepted, lektaSuggestion: other });
    const result = verifyLektaEventHashes(batch);
    other.textSha256 = sha("different");
    expect(await result).toMatchObject({ ok: true, links: [{ sequence: 1 }, { sequence: 2 }] });
    expect(await verifyLektaEventHashes(batch)).toEqual({ ok: false, reason: "invalid" });
    for (const text of ["🙂".repeat(1000), "🙂".repeat(1000) + "!"]) {
      const item = {
        ...accepted,
        steps: [replace(text)],
        lektaSuggestion: { ...suggestion, textSha256: sha(text) },
      };
      expect((await verifyLektaEventHashes(segment(item))).ok).toBe(text.length === 2000);
    }
    expect(
      await verifyLektaEventHashes(segment({ ...accepted, suggestionSha256: sha("claimed") })),
    ).toEqual({ ok: false, reason: "invalid" });
  });
});
