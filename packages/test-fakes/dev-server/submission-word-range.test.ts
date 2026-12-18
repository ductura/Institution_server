// IDE-F3-SRV-PREDAJA-BLOK: the third major of the submission in the dev fake
// server refuses a work outside the word range of its assignment with 409
// requirements_unmet, as the real server; the second major does not check it.
// Invented text only.
import { describe, expect, it } from "vitest";

import { createState, IDS, type State } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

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

function prepared(words: string, range: { wordMin: number | null; wordMax: number | null }) {
  const state = createState();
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
  it("refuses a count below word_min with the bound and the count", async () => {
    const { state, revision } = prepared("jedan dva", { wordMin: 3, wordMax: 10 });
    const answer = await submit(state, "/api/v1/submission/v3", revision);
    expect(answer.status).toBe(409);
    expect(answer.json).toEqual({
      status: "requirements_unmet",
      unmet: [{ rule: "word_min", required: 3, actual: 2 }],
    });
    expect(contractProblems("submission.submit-third.post", answer, "requirements_unmet")).toEqual(
      [],
    );
    expect(state.works.find((w) => w.documentId === IDS.document)?.submittedAt).toBeNull();
  });

  it("refuses a count above word_max; the second major does not check the range", async () => {
    const { state, revision } = prepared("jedan dva tri", { wordMin: null, wordMax: 2 });
    const third = await submit(state, "/api/v1/submission/v3", revision);
    expect(third.json).toEqual({
      status: "requirements_unmet",
      unmet: [{ rule: "word_max", required: 2, actual: 3 }],
    });
    const second = await submit(state, "/api/v1/submission/v2", revision);
    expect((second.json as { status?: unknown }).status).not.toBe("requirements_unmet");
  });

  it("leaves a count on a bound to the submission", async () => {
    const { state, revision } = prepared("jedan dva tri", { wordMin: 3, wordMax: 3 });
    const answer = await submit(state, "/api/v1/submission/v3", revision);
    expect((answer.json as { status?: unknown }).status).not.toBe("requirements_unmet");
  });
});
