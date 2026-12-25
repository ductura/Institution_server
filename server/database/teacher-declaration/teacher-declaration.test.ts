import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";
import { createTeacherDeclarationReader } from "./index.ts";

const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const STUDENT = "00000000-0000-4000-8000-0000000000b1";
const PAYLOAD = '{"declarationSchema":"ductura-declaration-v1","revision":3}';
const HASH = "c".repeat(64);

const NO_QUESTION = [{ question: null, answer: null }];

function setup(
  answer: object[] | Error,
  question: object[] = NO_QUESTION,
  unbound?: object[],
  reflection: object[] = [{ reflection: null }],
  refs: { labels: Record<string, string>; withheld: boolean } = { labels: {}, withheld: false },
) {
  const calls: (readonly unknown[] | undefined)[] = [];
  const unboundCalls: (readonly unknown[] | undefined)[] = [];
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(sql: string, params?: readonly unknown[]) {
        if (answer instanceof Error) throw answer;
        // SRV-IZJAVA-PITANJE: the second read of the same transaction.
        if (sql.includes("teacher_declaration_answer")) {
          return { rows: question as Row[], rowCount: question.length };
        }
        // AI-IZJAVA-UVIJEK-SRV: the reflection, read after the answer.
        if (sql.includes("teacher_declaration_reflection")) {
          return { rows: reflection as Row[], rowCount: reflection.length };
        }
        // SRV-IZJAVA-AI-UNBOUND: the third read, asked only by the v3 reader.
        if (sql.includes("teacher_declaration_unbound")) {
          unboundCalls.push(params);
          return { rows: (unbound ?? []) as Row[], rowCount: unbound?.length ?? 0 };
        }
        calls.push(params);
        return { rows: answer as Row[], rowCount: answer.length };
      },
    });
  const options = unbound === undefined ? {} : { unbound: true };
  const read = createTeacherDeclarationReader(
    withRefs(withActor, refs.labels, refs.withheld),
    options,
  );
  return { read, calls, unboundCalls };
}

/** A database row, with the column names the RPC returns. */
const row = (state: string, payload: string | null, hash: string | null) =>
  Object.fromEntries([
    ["state", state],
    ["payload_jcs", payload],
    ["declaration_sha256", hash],
  ]);

const coded = (code: string) => Object.assign(new Error("refused"), { code });

it("returns the bound payload parsed from its canonical text", async () => {
  const { read, calls } = setup([row("bound", PAYLOAD, HASH)]);
  expect(await read("session", ASSIGNMENT.toUpperCase(), STUDENT)).toEqual({
    status: "ok",
    withheld: false,
    body: {
      state: "bound",
      payload: JSON.parse(PAYLOAD),
      declarationSha256: HASH,
      question: null,
      questionAnswer: null,
      reflection: null,
    },
  });
  expect(calls).toEqual([[ASSIGNMENT, STUDENT]]);
});

it("AI-IZJAVA-UVIJEK-SRV: adds the bound reflection", async () => {
  const { read } = setup([row("bound", PAYLOAD, HASH)], NO_QUESTION, undefined, [
    { reflection: "Izmišljena refleksija." },
  ]);
  expect(await read("session", ASSIGNMENT, STUDENT)).toMatchObject({
    body: { reflection: "Izmišljena refleksija." },
  });
});

it("AI-IZJAVA-UVIJEK-SRV: shows no reflection without a bound declaration", async () => {
  const { read } = setup([row("none", null, null)], NO_QUESTION, undefined, [
    { reflection: "Izmišljena refleksija." },
  ]);
  expect(await read("session", ASSIGNMENT, STUDENT)).toMatchObject({
    body: { state: "none", reflection: null },
  });
});

it("AI-IZJAVA-UVIJEK-SRV: a reflection of another type is unavailable", async () => {
  const { read } = setup([row("bound", PAYLOAD, HASH)], NO_QUESTION, undefined, [
    { reflection: 7 },
  ]);
  expect(await read("session", ASSIGNMENT, STUDENT)).toEqual({ status: "unavailable" });
});

const QUESTION = {
  questionId: "00000000-0000-4000-8000-0000000000e1",
  text: "Izmišljeno pitanje?",
};
const ANSWER = { ...QUESTION, questionText: QUESTION.text, text: "Izmišljeni odgovor." };

it("SRV-IZJAVA-PITANJE: adds the question and the bound answer", async () => {
  const { read } = setup([row("bound", PAYLOAD, HASH)], [{ question: QUESTION, answer: ANSWER }]);
  const result = await read("session", ASSIGNMENT, STUDENT);
  expect(result).toMatchObject({ body: { question: QUESTION, questionAnswer: ANSWER } });
});

it("SRV-IZJAVA-PITANJE: shows no answer without a bound declaration", async () => {
  const { read } = setup([row("none", null, null)], [{ question: QUESTION, answer: ANSWER }]);
  expect(await read("session", ASSIGNMENT, STUDENT)).toMatchObject({
    body: { state: "none", question: QUESTION, questionAnswer: null },
  });
});

it("SRV-IZJAVA-PITANJE: is unavailable without the answer row", async () => {
  const { read } = setup([row("bound", PAYLOAD, HASH)], []);
  expect(await read("session", ASSIGNMENT, STUDENT)).toEqual({ status: "unavailable" });
});

const UNBOUND = [
  { aiTransferId: "00000000-0000-4000-8000-0000000000f1", aiTransferSha256: "1".repeat(64) },
];

it("SRV-IZJAVA-AI-UNBOUND: the v3 reader adds ai.unbound beside the bound payload", async () => {
  const { read, unboundCalls } = setup([row("bound", PAYLOAD, HASH)], NO_QUESTION, [
    { unbound: UNBOUND },
  ]);
  expect(await read("session", ASSIGNMENT, STUDENT)).toEqual({
    status: "ok",
    withheld: false,
    body: {
      state: "bound",
      payload: JSON.parse(PAYLOAD),
      declarationSha256: HASH,
      ai: { unbound: UNBOUND },
      question: null,
      questionAnswer: null,
      reflection: null,
    },
  });
  expect(unboundCalls).toEqual([[ASSIGNMENT, STUDENT]]);
});

it("SRV-IZJAVA-AI-UNBOUND: the default reader does not ask for the list", async () => {
  const { read, unboundCalls } = setup([row("bound", PAYLOAD, HASH)]);
  const result = await read("session", ASSIGNMENT, STUDENT);
  expect(result.status === "ok" && "ai" in result.body).toBe(false);
  expect(unboundCalls).toEqual([]);
});

it("SRV-IZJAVA-AI-UNBOUND: none carries no list", async () => {
  const { read } = setup([row("none", null, null)], NO_QUESTION, [{ unbound: null }]);
  const result = await read("session", ASSIGNMENT, STUDENT);
  expect(result).toMatchObject({ status: "ok", body: { state: "none" } });
  expect(result.status === "ok" && "ai" in result.body).toBe(false);
});

it.each([
  ["no row", []],
  ["a null list", [{ unbound: null }]],
  ["an object", [{ unbound: {} }]],
])("SRV-IZJAVA-AI-UNBOUND: a bound read is unavailable for %s", async (_name, rows) => {
  const { read } = setup([row("bound", PAYLOAD, HASH)], NO_QUESTION, rows);
  expect(await read("session", ASSIGNMENT, STUDENT)).toEqual({ status: "unavailable" });
});

it("answers none without a live submission", async () => {
  const { read } = setup([row("none", null, null)]);
  expect(await read("session", ASSIGNMENT, STUDENT)).toEqual({
    status: "ok",
    withheld: false,
    body: {
      state: "none",
      payload: null,
      declarationSha256: null,
      question: null,
      questionAnswer: null,
      reflection: null,
    },
  });
});

it("does not ask the database for an id that is not a uuid", async () => {
  const { read, calls } = setup([]);
  expect(await read("session", "nije-uuid", STUDENT)).toEqual({ status: "not_found" });
  expect(calls).toEqual([]);
});

it.each([
  ["ZD401", "unauthenticated"],
  ["ZD403", "not_found"],
  ["57014", "unavailable"],
])("maps %s to %s", async (code, status) => {
  const { read } = setup(coded(code));
  expect(await read("session", ASSIGNMENT, STUDENT)).toEqual({ status });
});

it.each([
  ["no row", []],
  ["an unknown state", [row("draft", PAYLOAD, HASH)]],
  ["a short hash", [row("bound", PAYLOAD, "c")]],
  ["text that is not JSON", [row("bound", "{", HASH)]],
])("is unavailable for %s", async (_name, rows) => {
  const { read } = setup(rows);
  expect(await read("session", ASSIGNMENT, STUDENT)).toEqual({ status: "unavailable" });
});

describe("a declaration of an assignment that withholds the names", () => {
  const LABEL = "00000000-0000-4000-8000-0000000000c1";
  const HIDDEN = { labels: { [LABEL]: STUDENT }, withheld: true };
  const FULL = {
    declarationSchema: "ductura-declaration-v1",
    assignmentId: ASSIGNMENT,
    assignmentVersion: 2,
    principalId: STUDENT,
    revision: 3,
    form: { formId: "obrazac", formVersion: 1, formSha256: HASH, extra: STUDENT },
    ownWork: { confirmed: true, confirmedAt: "2026-12-20T21:40:00.654Z" },
    humanHelp: { received: true, entries: [{ kind: "other", text: "Pomoć.", entryId: STUDENT }] },
    ai: {
      use: "used",
      recorded: [{ operationId: STUDENT }],
      declaredTools: [
        { toolId: STUDENT, toolLabel: "Alat", purposeText: "Ideje", phaseText: "Nacrt" },
      ],
      attachments: [
        { reason: "conversation", conversationId: STUDENT },
        { reason: "external", format: "pdf", sha256: HASH, sizeBytes: 7 },
      ],
    },
  };
  const bound = (payload: unknown, unbound: object[] = [{ unbound: [] }]) =>
    setup([row("bound", JSON.stringify(payload), HASH)], NO_QUESTION, unbound, undefined, HIDDEN);

  it("reads the student the label names and shows only the listed fields", async () => {
    const { read, calls } = bound(FULL, [{ unbound: [{ operationId: STUDENT }] }]);
    const result = await read("session", ASSIGNMENT, LABEL);
    expect(calls).toEqual([[ASSIGNMENT, STUDENT]]);
    expect(result).toEqual({
      status: "ok",
      withheld: true,
      body: {
        state: "withheld",
        payload: {
          declarationSchema: "ductura-declaration-v1",
          assignmentId: ASSIGNMENT,
          assignmentVersion: 2,
          revision: 3,
          form: { formId: "obrazac", formVersion: 1, formSha256: HASH },
          ownWork: { confirmed: true },
          humanHelp: { received: true, entries: [{ kind: "other", text: "Pomoć." }] },
          ai: {
            use: "used",
            declaredTools: [{ toolLabel: "Alat", purposeText: "Ideje", phaseText: "Nacrt" }],
            hasRecorded: true,
            attachments: [{ reason: "conversation" }, { reason: "external", format: "pdf" }],
          },
        },
        declarationSha256: null,
        ai: { hasUnbound: true },
        question: null,
        questionAnswer: null,
      },
    });
    expect(JSON.stringify(result)).not.toContain(STUDENT);
  });

  it("says that the names are withheld also when there is no declaration", async () => {
    const { read } = setup([row("none", null, null)], NO_QUESTION, undefined, undefined, HIDDEN);
    expect(await read("session", ASSIGNMENT, LABEL)).toMatchObject({
      status: "ok",
      withheld: true,
      body: { state: "none" },
    });
  });

  it.each([
    ["no form", { ...FULL, form: undefined }],
    ["entries that are no list", { ...FULL, humanHelp: { received: true, entries: {} } }],
    ["a tool that is no object", { ...FULL, ai: { ...FULL.ai, declaredTools: ["Alat"] } }],
    ["no recorded list", { ...FULL, ai: { ...FULL.ai, recorded: undefined } }],
  ])("is unavailable for a payload with %s", async (_name, payload) => {
    const { read } = bound(payload);
    expect(await read("session", ASSIGNMENT, LABEL)).toEqual({ status: "unavailable" });
  });
});
