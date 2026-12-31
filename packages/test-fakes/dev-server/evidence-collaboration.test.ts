import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  verifySignedEvidenceReceiptV2,
  type EvidenceDomainKey,
  type SignedEvidenceReceiptV2,
} from "../../../server/domain/index.ts";
import { createState, EMPTY_DOCUMENT, IDS, type State } from "./index.ts";
import { contractProblems, evidenceSegment, send, signIn } from "./testing.ts";

const EVIDENCE = { "ductus-protocol": "1" };

async function commit(
  state: State,
  headers: Record<string, string>,
  txid: string,
  baseRevision: number,
  segment = evidenceSegment(state),
) {
  return send(state, "/api/v1/evidence/commit", {
    body: {
      documentId: IDS.document,
      clientTransactionId: txid,
      baseRevision,
      segments: [segment],
      document: EMPTY_DOCUMENT,
    },
    headers: { ...EVIDENCE, ...headers },
  });
}

describe("dev fake server: evidence receipts", () => {
  it("accepts a signed receipt under the published key and rejects a wrong signature", async () => {
    const state = createState();
    const headers = await signIn(state, "student");
    const opened = await send(state, "/api/v1/evidence/open", {
      body: { assignmentId: IDS.assignment },
      headers: { ...headers, ...EVIDENCE },
    });
    expect(contractProblems("evidence.open.post", opened)).toEqual([]);
    const {
      documentId,
      receiptKeys: [key],
    } = opened.json as { documentId: string; receiptKeys: EvidenceDomainKey[] };
    if (key === undefined) throw new Error("missing receipt key");
    const segment = evidenceSegment(state, 2);
    const committed = await commit(state, headers, "izmisljena-1", 0, segment);
    expect(contractProblems("evidence.commit.post", committed)).toEqual([]);
    const { signedReceipt } = (
      committed.json as { receipt: { signedReceipt: SignedEvidenceReceiptV2 } }
    ).receipt;
    const bytes = Buffer.from(segment, "base64");
    expect(signedReceipt.payload).toMatchObject({
      principalId: IDS.student,
      segmentHash: createHash("sha256").update(bytes).digest("hex"),
      sequenceFrom: 1,
      sequenceTo: 2,
      eventCount: 2,
      payloadBytes: bytes.length,
    });
    const expected = {
      documentId,
      evidenceDomainId: key.evidenceDomainId,
      clientTransactionId: "izmisljena-1",
      revision: 1,
    };
    await expect(verifySignedEvidenceReceiptV2(signedReceipt, expected, [key])).resolves.toEqual({
      ok: true,
      payload: signedReceipt.payload,
    });
    const { signature } = signedReceipt;
    const { privateKey } = generateKeyPairSync("ed25519");
    const substitute = sign(null, Buffer.from("pogrešan potpis"), privateKey);
    const changed = {
      ...signedReceipt,
      signature: { ...signature, signatureBase64Url: substitute.toString("base64url") },
    };
    await expect(verifySignedEvidenceReceiptV2(changed, expected, [key])).resolves.toEqual({
      ok: false,
      reason: "signature_invalid",
    });
    expect(createState().receiptSigner.key.keyBase64Url).not.toBe(key.keyBase64Url);

    const submitted = await send(state, "/api/v1/submission", {
      body: { documentId: IDS.document, revision: 1 },
      headers: { ...headers, ...EVIDENCE },
    });
    expect(contractProblems("submission.submit.post", submitted)).toEqual([]);
    expect(submitted.json).toMatchObject({
      receipt: {
        signature: { keyId: "lazni-kljuc-nepotpisano", signatureBase64Url: "A".repeat(86) },
      },
    });
  });

  it("returns the same receipt on retry and completes protocol 2 after a pending response", async () => {
    const state = createState();
    const headers = await signIn(state, "student");
    const segment = evidenceSegment(state, 2);
    const first = await commit(state, headers, "izmisljena-1", 0, segment);
    const duplicate = await commit(state, headers, "izmisljena-1", 0, segment);
    expect(duplicate.json).toMatchObject({ status: "duplicate", duplicate: true, revision: 1 });
    expect(duplicate.json).toEqual({
      ...(first.json as object),
      status: "duplicate",
      duplicate: true,
    });
    expect((await commit(state, headers, "izmisljena-1", 0)).json).toMatchObject({
      status: "txid_reused",
    });
    const stale = await commit(state, headers, "izmisljena-2", 0);
    expect(contractProblems("evidence.commit.post", stale, "stale_base")).toEqual([]);
    expect(stale.json).toMatchObject({ status: "stale_base", currentRevision: 1 });
    const v2 = { ...headers, "ductus-protocol": "2" };
    const next = evidenceSegment(state);
    const pending = await commit(state, v2, "izmisljena-3", 1, next);
    expect(contractProblems("evidence.commit.post", pending)).toEqual([]);
    expect(pending.status).toBe(202);
    const signed = await commit(state, v2, "izmisljena-3", 1, next);
    expect(signed.status).toBe(200);
    expect(contractProblems("evidence.commit.post", signed)).toEqual([]);
    expect(signed.json).toMatchObject({
      status: "duplicate",
      duplicate: true,
      revision: 2,
      receipt: { status: "signed", signedReceipt: { payload: { sequenceFrom: 3, sequenceTo: 3 } } },
    });
    expect((await commit(state, headers, "izmisljena-1", 0, segment)).json).toEqual(duplicate.json);
  });

  it.each(["invalid JSON", "invalid segment shape", "noncanonical bytes"])(
    "refuses %s without advancing the work",
    async (kind) => {
      const state = createState();
      const headers = await signIn(state, "student");
      const canonical = Buffer.from(evidenceSegment(state), "base64").toString("utf8");
      const input =
        kind === "invalid JSON" ? "{" : kind === "invalid segment shape" ? "{}" : ` ${canonical}`;
      const refused = await commit(
        state,
        headers,
        "izmisljena-1",
        0,
        Buffer.from(input).toString("base64"),
      );
      expect(refused.status).toBe(422);
      expect(contractProblems("evidence.commit.post", refused, "invalid")).toEqual([]);
      expect(state.works[0]?.revision).toBe(0);
    },
  );

  it("refuses another student's work and a stale submission", async () => {
    const state = createState();
    const other = await commit(state, await signIn(state, "student-2"), "izmisljena-1", 0);
    expect(other.json).toMatchObject({ status: "not_found" });
    const headers = await signIn(state, "student");
    await commit(state, headers, "izmisljena-1", 0);
    const stale = await send(state, "/api/v1/submission", {
      body: { documentId: IDS.document, revision: 0 },
      headers,
    });
    expect(contractProblems("submission.submit.post", stale, "stale_revision")).toEqual([]);
    expect(stale.json).toMatchObject({ currentRevision: 1 });
  });
});

describe("dev fake server: live view and collaboration", () => {
  it("publishes the live state with a token, answers 304 to its ETag and logs a teacher's read", async () => {
    const state = createState();
    const url = `/api/v1/live/${IDS.document}`;
    const student = await signIn(state, "student");
    const body = { nodes: [], schemaVersion: 1 };
    const first = await send(state, url, {
      method: "PUT",
      body,
      headers: { ...student, "if-none-match": "*" },
    });
    const token = (first.json as { token: string }).token;
    const again = await send(state, url, {
      method: "PUT",
      body,
      headers: { ...student, "if-none-match": "*" },
    });
    expect(contractProblems("live.document.put", again)).toEqual([]);
    expect(again.json).toEqual({ outcome: "conflict", token });
    const none = await send(state, url, { method: "PUT", body, headers: student });
    expect(none.status).toBe(428);
    const teacher = await signIn(state, "nastavnik");
    const read = await send(state, url, { headers: teacher });
    const etag = String(read.headers.etag);
    const unchanged = await send(state, url, { headers: { ...teacher, "if-none-match": etag } });
    expect(unchanged.status).toBe(304);
    // Two reads in one five-minute window are one row of the access log.
    expect(state.accessLog.filter((e) => e.surface === "live_view")).toHaveLength(1);
  });

  it("reserves typed comments for the teacher and lists the kind for the owner", async () => {
    const state = createState();
    state.works.find((w) => w.documentId === IDS.document)!.revision = 2;
    const teacher = await signIn(state, "nastavnik");
    const student = await signIn(state, "student");
    const body = {
      anchor: null,
      body: "Provjeri navod.",
      documentId: IDS.document,
      revision: 1,
      kind: "must",
    };
    const create = "/api/v1/comments/create";
    expect((await send(state, create, { body, headers: student })).status).toBe(403);
    expect((await send(state, create, { body, headers: teacher })).status).toBe(200);
    const list = await send(state, "/api/v1/comments/list", {
      body: { documentId: IDS.document },
      headers: student,
    });
    expect(list.json).toMatchObject({ comments: [{ kind: "must", mandatory: true, revision: 1 }] });
  });

  it("keeps comment threads and hides a deleted comment's text", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const anchor = {
      nodeId: "0a000000-0000-4000-8000-000000000001",
      quote: "Poglavlje",
      prefix: "",
      suffix: "",
      startHint: 0,
      endHint: 9,
    };
    // INT-15-SRV: a teacher's thread names a revision that exists (here 1 to 2).
    state.works.find((w) => w.documentId === IDS.document)!.revision = 2;
    // A revision that is no whole number is refused too (wint15, SIROCE-SRV).
    for (const revision of [undefined, 0, 3, 1.5]) {
      const refused = await send(state, "/api/v1/comments/create", {
        body: { anchor, body: "Komentar.", documentId: IDS.document, revision },
        headers: teacher,
      });
      expect([revision, refused.status]).toEqual([revision, 422]);
    }
    const created = await send(state, "/api/v1/comments/create", {
      body: { anchor, body: "Komentar.", documentId: IDS.document, revision: 1 },
      headers: teacher,
    });
    expect(created.status).toBe(200);
    const threadId = (created.json as { id: string }).id;
    const student = await signIn(state, "student");
    const reply = await send(state, "/api/v1/comments/reply", {
      body: { body: "Odgovor.", threadId },
      headers: student,
    });
    const replyId = (reply.json as { id: string }).id;
    await send(state, "/api/v1/comments/delete", {
      body: { commentId: replyId },
      headers: student,
    });
    const list = await send(state, "/api/v1/comments/list", {
      body: { documentId: IDS.document },
      headers: teacher,
    });
    expect(contractProblems("collaboration.comments.post", list)).toEqual([]);
    expect(list.json).toMatchObject({
      comments: [
        { authorRole: "teacher", isOwn: true, state: "answered", revision: 1 },
        { authorRole: "student", body: null, position: 1, revision: 1 },
      ],
    });
    // The owning student may open a thread without a revision.
    const own = await send(state, "/api/v1/comments/create", {
      body: { anchor: null, body: "Pitanje.", documentId: IDS.document },
      headers: student,
    });
    expect(own.status).toBe(200);
    const stranger = await send(state, "/api/v1/comments/list", {
      body: { documentId: IDS.document },
      headers: await signIn(state, "student-2"),
    });
    expect(stranger.status).toBe(403);
  });

  // ED-D-PRIJEDLOG-SRV: a teacher's thread with a suggestion for its quote.
  it("writes a thread and its suggestion together and lists the decision", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const student = await signIn(state, "student");
    const nodeId = "0a000000-0000-4000-8000-000000000001";
    const anchor = {
      nodeId,
      quote: "Poglavlje",
      prefix: "",
      suffix: "",
      startHint: 0,
      endHint: 9,
    };
    const work = state.works.find((w) => w.documentId === IDS.document)!;
    work.revision = 1;
    work.live = {
      json: JSON.stringify({
        nodes: [
          {
            children: [{ marks: [], text: "Poglavlje.", type: "text" }],
            id: nodeId,
            type: "paragraph",
          },
        ],
        schemaVersion: 1,
      }),
      token: "00000000-0000-4000-8000-0000000000aa",
    };
    const create = (headers: typeof teacher, suggestion: string) =>
      send(state, "/api/v1/comments/create", {
        body: {
          anchor,
          body: "Komentar.",
          documentId: IDS.document,
          revision: 1,
          suggestion,
        },
        headers,
      });
    expect((await create(student, "Druga")).status).toBe(403);
    expect((await create(teacher, "Poglavlje")).status).toBe(422);
    // As the server: a line break, a control and a bidi character are 422 too.
    for (const text of ["Dru\nga", "Dru\u0007ga", "Dru\u202ega"]) {
      expect((await create(teacher, text)).status).toBe(422);
    }
    expect([state.comments.length, state.suggestions.length]).toEqual([0, 0]);
    expect((await create(teacher, "Druga")).status).toBe(200);
    const listed = async () => {
      const list = await send(state, "/api/v1/comments/list", {
        body: { documentId: IDS.document },
        headers: teacher,
      });
      expect(contractProblems("collaboration.comments.post", list)).toEqual([]);
      return (list.json as { comments: { suggestion: unknown }[] }).comments[0]!.suggestion;
    };
    const suggestionId = state.suggestions[0]!.suggestionId;
    expect(await listed()).toEqual({ suggestionId, text: "Druga", state: "pending" });
    const reject = (reason: string) =>
      send(state, "/api/v1/suggestions/reject", {
        body: { suggestionId, reason },
        headers: student,
      });
    for (const reason of ["   ", "Dva\nretka", "e\u0301"]) {
      expect((await reject(reason)).status).toBe(422);
    }
    expect(await listed()).toEqual({ suggestionId, text: "Druga", state: "pending" });
    const reason = "Izraz je naziv iz izvora.";
    expect((await reject(reason)).status).toBe(204);
    // E27: the teacher and the student read the same reason.
    for (const headers of [teacher, student]) {
      const read = (path: string) =>
        send(state, path, { body: { documentId: IDS.document }, headers });
      const plain = await read("/api/v1/suggestions/list");
      expect(contractProblems("collaboration.suggestions-list.post", plain)).toEqual([]);
      expect(JSON.stringify(plain.json)).not.toContain("rejectReason");
      const list = await read("/api/v1/suggestions/list-with-reasons");
      expect(contractProblems("collaboration.suggestions-list-reasons.post", list)).toEqual([]);
      expect(list.json).toMatchObject({
        suggestions: [{ suggestionId, state: "rejected", rejectReason: reason }],
      });
    }
    expect(await listed()).toEqual({ suggestionId, text: "Druga", state: "rejected" });
    work.submittedAt = "2026-11-26T10:00:00.000Z";
    expect((await create(teacher, "Treća")).status).toBe(409);
    expect(state.comments).toHaveLength(1);
  });

  it("moves a revision request through its states and answers a stale sequence with 409 conflict", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const student = await signIn(state, "student");
    const anchor = {
      nodeId: "0a000000-0000-4000-8000-000000000001",
      quote: "Poglavlje",
      prefix: "",
      suffix: "",
      startHint: 0,
      endHint: 9,
    };
    const created = await send(state, "/api/v1/revision-requests/create", {
      body: {
        anchor,
        documentId: IDS.document,
        instruction: "Uputa.",
        requestedRevision: 0,
      },
      headers: teacher,
    });
    expect(created.status).toBe(200);
    const requestId = (created.json as { request_id: string }).request_id;
    const respond = {
      expectedSeq: 1,
      explanation: "Primjer.",
      kind: "done",
      requestId,
      responseRevision: 0,
    };
    expect(
      (await send(state, "/api/v1/revision-requests/respond", { body: respond, headers: student }))
        .json,
    ).toMatchObject({
      outcome: "applied",
      state: "responded",
    });
    const stale = await send(state, "/api/v1/revision-requests/withdraw", {
      body: { expectedSeq: 1, requestId },
      headers: teacher,
    });
    expect(contractProblems("collaboration.revision-requests.post", stale)).toEqual([]);
    expect(stale.status).toBe(409);
    const notAllowed = await send(state, "/api/v1/revision-requests/respond", {
      body: { ...respond, expectedSeq: 2 },
      headers: student,
    });
    expect(notAllowed.json).toMatchObject({ error: "not_allowed" });
    const list = await send(state, "/api/v1/revision-requests/list", {
      body: { documentId: IDS.document },
      headers: student,
    });
    expect(contractProblems("collaboration.revision-requests.post", list)).toEqual([]);
  });

  it("keeps the optional due minute of a revision request and refuses a bad one", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const anchor = {
      nodeId: "0a000000-0000-4000-8000-000000000001",
      quote: "Poglavlje",
      prefix: "",
      suffix: "",
      startHint: 0,
      endHint: 9,
    };
    const create = (extra: Record<string, unknown>) =>
      send(state, "/api/v1/revision-requests/create", {
        body: {
          anchor,
          documentId: IDS.document,
          instruction: "Uputa.",
          requestedRevision: 0,
          ...extra,
        },
        headers: teacher,
      });
    const listRows = async () => {
      const list = await send(state, "/api/v1/revision-requests/list", {
        body: { documentId: IDS.document },
        headers: teacher,
      });
      expect(contractProblems("collaboration.revision-requests.post", list)).toEqual([]);
      return (list.json as { requests: { request_id: string; due_at: unknown }[] }).requests;
    };
    const due = "2099-01-15T22:00:00.000Z";
    const withDue = await create({ dueAt: due });
    expect(withDue.status).toBe(200);
    expect(contractProblems("collaboration.revision-requests.post", withDue)).toEqual([]);
    expect(withDue.json).toMatchObject({ due_at: due });
    const without = await create({});
    expect(without.json).toMatchObject({ due_at: null });
    const rows = await listRows();
    const dueOf = (r: typeof withDue) =>
      rows.find((row) => row.request_id === (r.json as { request_id: string }).request_id)?.due_at;
    expect(dueOf(withDue)).toBe(due);
    expect(dueOf(without)).toBeNull();

    for (const bad of [
      "2000-01-15T22:00:00.000Z",
      "2099-01-15T22:00:30.000Z",
      "2099-02-31T22:00:00.000Z",
      "nije-vrijeme",
    ])
      expect((await create({ dueAt: bad })).json).toMatchObject({ error: "invalid_input" });

    const requestId = (withDue.json as { request_id: string }).request_id;
    const onReopen = await send(state, "/api/v1/revision-requests/reopen", {
      body: { dueAt: due, expectedSeq: 1, requestId },
      headers: teacher,
    });
    expect(onReopen.json).toMatchObject({ error: "invalid_input" });
    const withdrawn = await send(state, "/api/v1/revision-requests/withdraw", {
      body: { expectedSeq: 1, requestId },
      headers: teacher,
    });
    expect(withdrawn.json).toMatchObject({ outcome: "applied", state: "withdrawn" });
    expect((await listRows()).find((row) => row.request_id === requestId)?.due_at).toBe(due);
  });

  it("sends a revision round only for an open request, never twice, and only as the owner", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const student = await signIn(state, "student");
    const sendRound = (headers: Record<string, string>, message: string | null = null) =>
      send(state, "/api/v1/revision-send", {
        body: { documentId: IDS.document, message },
        headers,
      });
    expect((await sendRound(student)).json).toMatchObject({ error: "not_allowed" });
    const created = await send(state, "/api/v1/revision-requests/create", {
      body: {
        anchor: {
          nodeId: "0a000000-0000-4000-8000-000000000001",
          quote: "Poglavlje",
          prefix: "",
          suffix: "",
          startHint: 0,
          endHint: 9,
        },
        documentId: IDS.document,
        instruction: "Uputa.",
        requestedRevision: 0,
      },
      headers: teacher,
    });
    expect(created.status).toBe(200);
    expect((await sendRound(teacher)).json).toMatchObject({ error: "forbidden" });
    const first = await sendRound(student, "Poruka.");
    expect(contractProblems("collaboration.revision-send.post", first)).toEqual([]);
    expect(first.json).toEqual({ round: 1 });
    expect((await sendRound(student)).json).toMatchObject({ error: "not_allowed" });
    const missing = await send(state, "/api/v1/revision-send", {
      body: { documentId: "izmisljeni-nepostojeci-rad", message: null },
      headers: student,
    });
    expect(missing.json).toMatchObject({ error: "not_found" });
    expect(state.revisionSends.map((s) => [s.round, s.message])).toEqual([[1, "Poruka."]]);
  });
});

describe("dev fake server: review findings on #366", () => {
  it("pages the replay at 256 segments", async () => {
    const state = createState();
    const work = state.works[0];
    if (work === undefined) throw new Error("no work");
    work.segments = Array.from({ length: 300 }, (_, i) => `{"izmisljeni":${i}}`);
    const headers = { ...(await signIn(state, "student")), ...EVIDENCE };
    const first = await send(state, "/api/v1/evidence/replay", {
      body: { documentId: IDS.document, from: 0 },
      headers,
    });
    expect(contractProblems("evidence.replay.post", first)).toEqual([]);
    expect(first.json).toMatchObject({ next: 256, segmentCount: 300 });
    expect((first.json as { segments: unknown[] }).segments).toHaveLength(256);
  });

  it("REPRO-SESIJE-SRV: names the writing sessions on the first page only", async () => {
    const state = createState();
    const headers = await signIn(state, "student");
    expect((await commit(state, headers, "izmisljena-1", 0)).status).toBe(200);
    const first = await send(state, "/api/v1/evidence/replay", {
      body: { documentId: IDS.document, from: 0 },
      headers: { ...headers, ...EVIDENCE },
    });
    expect(contractProblems("evidence.replay.post", first)).toEqual([]);
    const sessions = (first.json as { sessions: { startedAt: string }[] }).sessions;
    expect(sessions).toMatchObject([{ number: 1, firstIndex: 0, lastIndex: 0 }]);
    expect(sessions[0]?.startedAt).toMatch(/:00\.000Z$/);
  });

  it("serves the submitted revision in the live view, even without a live snapshot", async () => {
    const state = createState();
    const headers = await signIn(state, "student");
    await commit(state, headers, "izmisljena-1", 0);
    await send(state, "/api/v1/submission", {
      body: { documentId: IDS.document, revision: 1 },
      headers: { ...headers, ...EVIDENCE },
    });
    const live = await send(state, `/api/v1/live/${IDS.document}`, {
      headers: await signIn(state, "nastavnik"),
    });
    expect(live.status).toBe(200);
    expect(live.headers["ductus-live-state"]).toBe("submitted");
    expect(live.json).toEqual(JSON.parse(Buffer.from(EMPTY_DOCUMENT, "base64").toString("utf8")));
  });

  it("writes receipt instants with six fraction digits after a version with an offset", async () => {
    const state = createState();
    const assignment = state.assignments[0];
    if (assignment === undefined) throw new Error("no assignment");
    assignment.content.dueAt = "2027-01-31T23:59:00+01:00";
    const headers = await signIn(state, "student");
    await commit(state, headers, "izmisljena-1", 0);
    const submitted = await send(state, "/api/v1/submission", {
      body: { documentId: IDS.document, revision: 1 },
      headers: { ...headers, ...EVIDENCE },
    });
    expect(contractProblems("submission.submit.post", submitted)).toEqual([]);
    expect(submitted.json).toMatchObject({
      receipt: { payload: { dueAt: "2027-01-31T22:59:00.000000Z" } },
    });
  });

  it("refuses a body of another action with 422 and changes nothing", async () => {
    const state = createState();
    const teacher = await signIn(state, "nastavnik");
    const comment = await send(state, "/api/v1/comments/create", {
      body: { documentId: IDS.document },
      headers: teacher,
    });
    expect([comment.status, comment.json]).toMatchObject([422, { error: "invalid_input" }]);
    const request = await send(state, "/api/v1/revision-requests/create", {
      body: { documentId: IDS.document },
      headers: teacher,
    });
    expect(request.status).toBe(422);
    expect(state.comments).toHaveLength(0);
    expect(state.revisionRequests).toHaveLength(0);
  });
});
