import { describe, expect, it } from "vitest";

import { createState, IDS, type State } from "./index.ts";
import { send, signIn } from "./testing.ts";

// work.comments.publish-selected.post on the fake answers as the real route: the list must be
// exactly the teacher's drafts, each once. Invented texts only.
const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };

async function draft(state: State, headers: Record<string, string>): Promise<string> {
  const answer = await send(state, `/api/v1/works/${IDS.document}/comment-drafts`, {
    headers: { ...headers, ...ORIGIN },
    body: {
      text: "Napomena o izvoru.",
      anchor: {
        nodeId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c02",
        quote: "odlomak",
        prefix: "",
        suffix: "",
        startHint: 0,
        endHint: 18,
      },
    },
  });
  expect(answer.status).toBe(201);
  const { threadId } = answer.json as { threadId: string };
  // The client learns the comment id of a draft from the list it shows, as the teacher sees it.
  const listed = await send(state, `/api/v1/works/${IDS.document}/comment-drafts`, { headers });
  const drafts = (listed.json as { drafts: { threadId: string; commentId: string }[] }).drafts;
  return drafts.find((d) => d.threadId === threadId)!.commentId;
}

const publish = (state: State, headers: Record<string, string>, draftIds: string[]) =>
  send(state, `/api/v1/works/${IDS.document}/comments/publish-selected`, {
    headers: { ...headers, ...ORIGIN },
    body: { draftIds },
  });

describe("dev fake server: publishing the drafts the teacher saw", () => {
  it("refuses a repeated id even when it names the only draft, then publishes the exact list", async () => {
    const state = createState();
    const headers = await signIn(state, "nastavnik");
    const id = await draft(state, headers);
    const repeated = await publish(state, headers, [id, id]);
    expect(repeated.status).toBe(409);
    const exact = await publish(state, headers, [id]);
    expect([exact.status, exact.json]).toEqual([200, { published: 1 }]);
  });

  it("refuses a list that misses a draft written meanwhile", async () => {
    const state = createState();
    const headers = await signIn(state, "nastavnik");
    const seen = await draft(state, headers);
    await draft(state, headers);
    expect((await publish(state, headers, [seen])).status).toBe(409);
  });
});

describe("dev fake server: marking the revision the teacher saw", () => {
  const JSON_TYPE = { "content-type": "application/json" };

  async function teacherAtRevision(revision: number, name: "nastavnik" | "student" = "nastavnik") {
    const state = createState();
    const headers = await signIn(state, "nastavnik");
    const caller = name === "nastavnik" ? headers : await signIn(state, name);
    state.works.find((w) => w.documentId === IDS.document)!.revision = revision;
    const post = async (path: string, sent: { raw?: string }, type: Record<string, string>) => {
      const answer = await send(state, `/api/v1/works/${IDS.document}${path}`, {
        method: "POST",
        ...sent,
        headers: { ...caller, ...ORIGIN, ...type },
      });
      return [answer.status, answer.json] as const;
    };
    const review = () => post("/review", {}, {});
    const reviewSeen = (raw: string, type: Record<string, string> = JSON_TYPE) =>
      post("/review/v2", { raw }, type);
    const marked = async () => {
      const path = `/api/v1/works/${IDS.document}/changes-since-review`;
      const answer = await send(state, path, { headers });
      expect(answer.status).toBe(200);
      return (answer.json as { reviewedRevision: number | null }).reviewedRevision;
    };
    return { review, reviewSeen, marked };
  }

  it("marks the current revision on the route without a body", async () => {
    const { review, reviewSeen, marked } = await teacherAtRevision(3);
    expect((await reviewSeen('{"reviewedRevision":1}'))[0]).toBe(200);
    expect((await review())[0]).toBe(200);
    expect(await marked()).toBe(3);
  });

  it("marks the seen revision and never moves the mark back", async () => {
    const { reviewSeen, marked } = await teacherAtRevision(3);
    const [status, standing] = await reviewSeen('{"reviewedRevision":2}');
    expect([status, standing]).toEqual([200, expect.objectContaining({ reviewedRevision: 2 })]);
    // An older seen revision answers the mark that stands, its instant included.
    expect(await reviewSeen('{"reviewedRevision":1}')).toEqual([200, standing]);
    expect(await marked()).toBe(2);
    expect((await reviewSeen('{"reviewedRevision":3}'))[0]).toBe(200);
    expect(await marked()).toBe(3);
  });

  it("refuses what the real route refuses and marks nothing", async () => {
    const { reviewSeen, marked } = await teacherAtRevision(3);
    for (const [raw, status] of [
      ['{"reviewedRevision":4}', 409],
      ["{}", 422],
      ['{"reviewedRevision":0}', 422],
      ['{"reviewedRevision":1.5}', 422],
      ['{"reviewedRevision":"2"}', 422],
      ['{"reviewedRevision":null}', 422],
      ['{"reviewedRevision":2,"other":1}', 422],
      ["[]", 422],
      ["{", 400],
    ] as const) {
      expect((await reviewSeen(raw))[0], raw).toBe(status);
    }
    expect((await reviewSeen('{"reviewedRevision":2}', { "content-type": "text/plain" }))[0]).toBe(
      415,
    );
    expect(await marked()).toBeNull();
    expect((await (await teacherAtRevision(0)).reviewSeen('{"reviewedRevision":1}'))[0]).toBe(409);
  });

  it("answers 404 to the student of the work and marks nothing", async () => {
    const { reviewSeen, marked } = await teacherAtRevision(3, "student");
    expect((await reviewSeen('{"reviewedRevision":2}'))[0]).toBe(404);
    expect(await marked()).toBeNull();
  });
});
