// IDE-F3-SRV-PREDAJA-BLOK (Daniel 18. 12. 2026): the third major of the
// submission in the dev fake server submits a work outside the word range of
// its assignment and warns in its 200 with the bound and the count, as the
// real server; the second major does not read the range. Invented text only.
import { describe, expect, it } from "vitest";

import { createState, IDS, type State } from "./index.ts";
import { EMPTY_DOCUMENT } from "./state.ts";
import { contractProblems, evidenceSegment, send, signIn } from "./testing.ts";

const EVIDENCE = { "ductus-protocol": "1" };

const documentOf = (words: string) =>
  Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      nodes: [
        {
          id: "00000000-0000-4000-8000-000000000000",
          type: "paragraph",
          children: [{ type: "text", text: words, marks: [] }],
        },
      ],
    }),
    "utf8",
  ).toString("base64");

/**
 * The demo state with one commit of the student's work (so the submission is
 * reached), then the work's text set to `words` and the range to `range`.
 */
async function prepared(words: string, range: { wordMin: number | null; wordMax: number | null }) {
  const state = createState();
  const headers = await signIn(state, "student");
  const committed = await send(state, "/api/v1/evidence/commit", {
    body: {
      documentId: IDS.document,
      clientTransactionId: "izmisljena-transakcija-raspona",
      baseRevision: 0,
      segments: [evidenceSegment(state)],
      document: EMPTY_DOCUMENT,
    },
    headers: { ...headers, ...EVIDENCE },
  });
  if (committed.status !== 200) throw new Error(`commit ${committed.status}`);
  const work = state.works.find((w) => w.documentId === IDS.document);
  const assignment = state.assignments.find((a) => a.id === work?.assignmentId);
  if (work === undefined || assignment === undefined) throw new Error("demo work missing");
  work.document = documentOf(words);
  assignment.content.wordMin = range.wordMin;
  assignment.content.wordMax = range.wordMax;
  return { state, revision: work.revision };
}

async function submit(state: State, path: string, revision: number) {
  const headers = await signIn(state, "student");
  return send(state, path, {
    body: { documentId: IDS.document, revision },
    headers: { ...headers, ...EVIDENCE },
  });
}

describe("dev fake server: word range of the third major (IDE-F3-SRV-PREDAJA-BLOK)", () => {
  it("submits a count below word_min and warns with the bound and the count", async () => {
    const { state, revision } = await prepared("jedan dva", { wordMin: 3, wordMax: 10 });
    const answer = await submit(state, "/api/v1/submission/v3", revision);
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({
      status: "submitted",
      warnings: [{ rule: "word_min", required: 3, actual: 2 }],
    });
    expect(contractProblems("submission.submit-third.post", answer)).toEqual([]);
    expect(state.works.find((w) => w.documentId === IDS.document)?.submittedAt).not.toBeNull();
  });

  it("warns above word_max; the second major does not read the range", async () => {
    const third = await prepared("jedan dva tri", { wordMin: null, wordMax: 2 });
    const answer = await submit(third.state, "/api/v1/submission/v3", third.revision);
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({
      warnings: [{ rule: "word_max", required: 2, actual: 3 }],
    });
    const second = await prepared("jedan dva tri", { wordMin: null, wordMax: 2 });
    const plain = await submit(second.state, "/api/v1/submission/v2", second.revision);
    expect(plain.status).toBe(200);
    expect(plain.json).not.toHaveProperty("warnings");
  });

  it("gives no warning for a count on a bound", async () => {
    const { state, revision } = await prepared("jedan dva tri", { wordMin: 3, wordMax: 3 });
    const answer = await submit(state, "/api/v1/submission/v3", revision);
    expect(answer.status).toBe(200);
    expect(answer.json).not.toHaveProperty("warnings");
  });
});
