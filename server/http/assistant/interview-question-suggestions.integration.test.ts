// PROC-RAZGOVOR-SRV (Ductus#2064): work.interview-question-suggestions.post on
// a real server, over a fake of the database port and the real synthetic
// adapter, never a real provider. Every id, token and text is invented.
import { createHash } from "node:crypto";

import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import type {
  InterviewQuestionSuggestions,
  InterviewSubmittedText,
  InterviewSuggestionBegin,
} from "../../database/index.ts";
import {
  createSyntheticAssistant,
  type AssistantPort,
  type SyntheticBranch,
} from "../../external/assistant/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import {
  createInterviewQuestionSuggestionRoutes,
  createInterviewQuestionSuggestionRoutesFor,
  parseAssistantProviderConfig,
  type WorkNamesReader,
} from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TEACHER = "izmisljeni-token-nastavnika-000000000000001";
const DOCUMENT = "izmisljeni-rad-razgovor-0001";
const PATH = `/api/v1/works/${DOCUMENT}/interview/question-suggestions`;
const REQUEST_ID = "00000000-0000-4000-8000-0000000004a1";
const SCHEMA = ROUTES.find((r) => r.id === "work.interview-question-suggestions.post")!
  .responses[0]!.body!;

const WORDS = "Rad tvrdi da izmišljeni mlinovi na rijeci Lipi mijenjaju ritam sela.";
const bodyOf = (text: string) =>
  JSON.stringify({
    nodes: [
      {
        children: [{ marks: [], text, type: "text" }],
        id: "a0000000-0000-4000-8000-000000000001",
        type: "paragraph",
      },
    ],
    schemaVersion: 1,
  });
const BODY = bodyOf(WORDS);
const hashOf = (body: string) => createHash("sha256").update(body).digest("hex");
const HASH = hashOf(BODY);
const QUESTIONS = [
  "Koji je glavni argument rada i kako ga potkrepljujete?",
  "Zašto ste odabrali baš te izvore o mlinovima?",
  "Kako ste prikupili podatke o ritmu sela?",
  "Koja su ograničenja vaše metode?",
  "Koji bi protuargument najviše oslabio zaključak?",
];
const ANSWER = JSON.stringify({ questions: QUESTIONS });

const CONFIG = (() => {
  const parsed = parseAssistantProviderConfig({
    configVersion: "test-config-1",
    provider: {
      providerId: "provider-test-a",
      modelId: "model-test-1",
      headquarters: "HR",
      modelDeveloperHeadquarters: "HR",
      processingCountries: ["HR"],
    },
  });
  if (!parsed.ok) throw new Error("test configuration not loaded");
  return parsed.config;
})();

type Setup = {
  begin?: InterviewSuggestionBegin | "throw";
  text?: InterviewSubmittedText;
  port?: AssistantPort | null;
  branch?: SyntheticBranch;
  names?: WorkNamesReader;
};

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function start(setup: Setup = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  // The provider each reservation names (NF-O-POTROSNJA-SRV).
  const providers: (string | null)[] = [];
  const suggestions: InterviewQuestionSuggestions = {
    async begin(token, documentId, providerId) {
      calls.push({ name: "begin", args: [token, documentId] });
      providers.push(providerId);
      if (setup.begin === "throw") throw new Error("izmišljena greška baze");
      return setup.begin ?? { status: "ok", requestId: REQUEST_ID };
    },
    async submittedText(token, documentId) {
      calls.push({ name: "submittedText", args: [token, documentId] });
      return setup.text ?? { status: "ok", revision: 4, body: BODY, hash: HASH };
    },
    async finish(token, requestId, sent, actualMicro) {
      calls.push({ name: "finish", args: [token, requestId, sent, actualMicro] });
      return { status: "ok" };
    },
  };
  const port =
    setup.port === undefined
      ? createSyntheticAssistant(
          setup.branch ?? { branch: "success", actualMicro: 9n, text: ANSWER },
        )
      : setup.port;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createInterviewQuestionSuggestionRoutes({
      suggestions,
      provider: port === null ? null : { config: CONFIG, port },
      ...(setup.names === undefined ? {} : { names: setup.names }),
      portTimeoutMs: 200,
    }),
  });
  return { calls, providers, port, base: `http://127.0.0.1:${running.port}` };
}

function post(
  base: string,
  options: { token?: string | null; origin?: string | null; path?: string } = {},
) {
  const headers: Record<string, string> = { "sec-fetch-site": "same-origin" };
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) headers["origin"] = origin;
  const token = options.token === undefined ? TEACHER : options.token;
  if (token !== null) headers["cookie"] = `__Host-ductus_session=${token}`;
  return fetch(`${base}${options.path ?? PATH}`, { method: "POST", headers });
}

async function problem(got: Response) {
  return { status: got.status, code: ((await got.json()) as { code: string }).code };
}

const portCalls = (port: AssistantPort | null) =>
  (port as ReturnType<typeof createSyntheticAssistant>).calls;

describe("work.interview-question-suggestions.post", () => {
  it("suggests questions from the submitted text only and settles the cost", async () => {
    const run = await start();
    const got = await post(run.base);
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    const body = await got.json();
    expect(Value.Check(SCHEMA, body)).toBe(true);
    expect(body).toEqual({ revision: 4, truncated: false, questions: QUESTIONS });
    expect(run.calls.map((c) => c.name)).toEqual(["begin", "submittedText", "finish"]);
    expect(run.calls[0]!.args).toEqual([TEACHER, DOCUMENT]);
    // The reservation names the provider, so the usage puts its cost under it.
    expect(run.providers).toEqual([CONFIG.provider.providerId]);
    expect(run.calls[2]!.args).toEqual([TEACHER, REQUEST_ID, true, 9n]);
    const calls = portCalls(run.port);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.purposeKey).toBe("interview_questions");
    expect(calls[0]!.tools).toEqual([]);
    expect(calls[0]!.modelId).toBe("model-test-1");
    // The text of the work is the only data part.
    expect(calls[0]!.data).toEqual([{ kind: "paragraph", text: WORDS, truncated: false }]);
  });

  // The parser counts characters, so 2000 emoji are a question it keeps.
  it("counts the characters of a question, not its UTF-16 units", async () => {
    const longest = "\u{1F600}".repeat(1999) + "?";
    const questions = [longest, QUESTIONS[0]!];
    const run = await start({
      branch: { branch: "success", actualMicro: 9n, text: JSON.stringify({ questions }) },
    });
    const got = await post(run.base);
    expect(got.status).toBe(200);
    const expected = { revision: 4, truncated: false, questions };
    expect(await got.json()).toEqual(expected);
    expect(Value.Check(SCHEMA, expected)).toBe(true);
    expect(Value.Check(SCHEMA, { ...expected, questions: [`${longest}a`] })).toBe(false);
  });

  it("sends the provider no identity and nothing of the writing process", async () => {
    const run = await start();
    expect((await post(run.base)).status).toBe(200);
    const sent = JSON.stringify(portCalls(run.port));
    for (const secret of [
      TEACHER,
      DOCUMENT,
      REQUEST_ID,
      HASH,
      "a0000000-0000-4000-8000-000000000001",
      '"revision"',
      "schemaVersion",
      "marks",
    ]) {
      expect(sent).not.toContain(secret);
    }
  });

  it("masks the title page and the caller's name, and restores them in the questions (AI-PSEUDONIMIZACIJA-SRV)", async () => {
    const text = "Studentica: Petra Primjerić JMBAG 0000000002. Mentor: Ivo Zamišljeni. " + WORDS;
    const body = bodyOf(text);
    const run = await start({
      text: { status: "ok", revision: 4, body, hash: hashOf(body) },
      names: async (token, documentId) =>
        token === TEACHER && documentId === DOCUMENT
          ? { status: "ok", names: ["Ivo Zamišljeni"] }
          : { status: "unavailable" },
      branch: {
        branch: "success",
        actualMicro: 9n,
        text: JSON.stringify({ questions: ["Kako je [OSOBA_1] odabrala izvore uz [OSOBA_2]?"] }),
      },
    });
    const got = await post(run.base);
    expect(got.status).toBe(200);
    const answer = (await got.json()) as { questions: string[] };
    expect(Value.Check(SCHEMA, answer)).toBe(true);
    expect(answer.questions).toEqual([
      "Kako je Petra Primjerić odabrala izvore uz Ivo Zamišljeni?",
    ]);
    const sent = JSON.stringify(portCalls(run.port));
    for (const secret of ["Petra", "Primjerić", "0000000002", "Ivo", "Zamišljeni"]) {
      expect(sent, secret).not.toContain(secret);
    }
  });

  it("masks the author of the work on a title page without labels (AI-PSEUDONIMIZACIJA-SRV)", async () => {
    const text = "Sveučilište u Zagrebu\nLucija Primjerović\nIZMIŠLJENI NASLOV RADA\n" + WORDS;
    const body = bodyOf(text);
    const run = await start({
      text: { status: "ok", revision: 4, body, hash: hashOf(body) },
      names: async (token, documentId) =>
        token === TEACHER && documentId === DOCUMENT
          ? { status: "ok", names: ["Ivo Zamišljeni", "Lucija Primjerović"] }
          : { status: "unavailable" },
      branch: {
        branch: "success",
        actualMicro: 9n,
        text: JSON.stringify({ questions: ["Zašto je [OSOBA_1] odabrala ovu temu?"] }),
      },
    });
    const got = await post(run.base);
    expect(got.status).toBe(200);
    const answer = (await got.json()) as { questions: string[] };
    expect(answer.questions).toEqual(["Zašto je Lucija Primjerović odabrala ovu temu?"]);
    const sent = JSON.stringify(portCalls(run.port));
    for (const secret of ["Lucija", "Primjerović"]) expect(sent, secret).not.toContain(secret);
  });

  it("names that cannot be read release the reservation and send nothing", async () => {
    const run = await start({ names: async () => ({ status: "unavailable" }) });
    expect(await problem(await post(run.base))).toEqual({ status: 503, code: "unavailable" });
    expect(run.calls.at(-1)).toEqual({ name: "finish", args: [TEACHER, REQUEST_ID, false, null] });
    expect(portCalls(run.port)).toHaveLength(0);
  });

  it("is 401 without a session and touches nothing", async () => {
    const run = await start();
    expect(await problem(await post(run.base, { token: null }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
    expect(run.calls).toEqual([]);
    expect(portCalls(run.port)).toHaveLength(0);
  });

  it("is 403 without an origin and touches nothing", async () => {
    const run = await start();
    expect((await post(run.base, { origin: null })).status).toBe(403);
    expect(run.calls).toEqual([]);
  });

  it("answers an ended session 401 and another's work, the student's and an unknown one 404", async () => {
    for (const [begin, status, code] of [
      [{ status: "unauthenticated" }, 401, "unauthorized"],
      [{ status: "not_found" }, 404, "not_found"],
    ] as const) {
      const run = await start({ begin });
      expect(await problem(await post(run.base))).toEqual({ status, code });
      expect(run.calls.map((c) => c.name)).toEqual(["begin"]);
      expect(portCalls(run.port)).toHaveLength(0);
      await running?.close();
      running = undefined;
    }
  });

  it("refuses without a configuration or over the limits before any text is read", async () => {
    for (const [begin, status, code] of [
      [{ status: "ai_disabled" }, 503, "ai_disabled"],
      [{ status: "budget_exceeded" }, 409, "ai_budget_exceeded"],
      [{ status: "unavailable" }, 503, "unavailable"],
      ["throw", 503, "unavailable"],
    ] as const) {
      const run = await start({ begin });
      expect(await problem(await post(run.base))).toEqual({ status, code });
      expect(run.calls.map((c) => c.name)).toEqual(["begin"]);
      expect(portCalls(run.port)).toHaveLength(0);
      await running?.close();
      running = undefined;
    }
  });

  it("without a provider releases the reservation and answers 503 ai_disabled", async () => {
    const run = await start({ port: null });
    expect(await problem(await post(run.base))).toEqual({ status: 503, code: "ai_disabled" });
    expect(run.calls.map((c) => [c.name, ...c.args.slice(2)])).toEqual([
      ["begin"],
      ["finish", false, null],
    ]);
    expect(run.providers).toEqual([null]);
  });

  it("releases the reservation for a work without a live submission (409)", async () => {
    const run = await start({ text: { status: "not_submitted" } });
    expect(await problem(await post(run.base))).toEqual({
      status: 409,
      code: "work_not_submitted",
    });
    expect(run.calls.map((c) => [c.name, ...c.args.slice(2)])).toEqual([
      ["begin"],
      ["submittedText"],
      ["finish", false, null],
    ]);
    expect(portCalls(run.port)).toHaveLength(0);
  });

  it("never sends a text that does not match its hash", async () => {
    const run = await start({
      text: { status: "ok", revision: 4, body: BODY, hash: "0".repeat(64) },
    });
    expect(await problem(await post(run.base))).toEqual({ status: 503, code: "unavailable" });
    expect(run.calls.at(-1)!.args.slice(2)).toEqual([false, null]);
    expect(portCalls(run.port)).toHaveLength(0);
  });

  it.each([501, 1000])("suggests questions for a text with %i marks", async (count) => {
    const body = bodyOf(`q${"\u0344".repeat(count)}`);
    const run = await start({ text: { status: "ok", revision: 4, body, hash: hashOf(body) } });
    expect((await post(run.base)).status).toBe(200);
    expect(run.calls[2]!.args).toEqual([TEACHER, REQUEST_ID, true, 9n]);
    expect(portCalls(run.port)[0]!.data).toEqual([
      { kind: "paragraph", text: `q${"\u0308\u0301".repeat(count)}`, truncated: false },
    ]);
  });

  it.each(["\u0301", "\u0344"])(
    "releases the reservation for a text out of bounds",
    async (mark) => {
      const body = bodyOf(`x${mark.repeat(1001)}`);
      const run = await start({ text: { status: "ok", revision: 4, body, hash: hashOf(body) } });
      expect(await problem(await post(run.base))).toEqual({ status: 503, code: "unavailable" });
      expect(run.calls.map((c) => c.name)).toEqual(["begin", "submittedText", "finish"]);
      expect(run.calls[2]!.args).toEqual([TEACHER, REQUEST_ID, false, null]);
      expect(portCalls(run.port)).toHaveLength(0);
    },
  );

  it("settles at the reported amount, or the whole reservation, when the provider fails", async () => {
    for (const [branch, spent] of [
      [{ branch: "provider_error", actualMicro: 3n }, 3n],
      [{ branch: "provider_error" }, null],
      [{ branch: "timeout" }, null],
    ] as const) {
      const run = await start({ branch });
      expect(await problem(await post(run.base))).toEqual({ status: 503, code: "unavailable" });
      expect(run.calls.at(-1)!.args.slice(2)).toEqual([true, spent]);
      await running?.close();
      running = undefined;
    }
  });

  it("drops off-limits questions and answers 503 when none is left, still settling", async () => {
    const offLimits = JSON.stringify({
      questions: ["Jeste li sami napisali ovaj rad?", "Koju biste ocjenu dali radu?"],
    });
    const run = await start({ branch: { branch: "success", actualMicro: 5n, text: offLimits } });
    expect(await problem(await post(run.base))).toEqual({ status: 503, code: "unavailable" });
    expect(run.calls.at(-1)!.args.slice(2)).toEqual([true, 5n]);

    await running?.close();
    running = undefined;
    const mixed = JSON.stringify({
      questions: ["Jeste li koristili ChatGPT?", QUESTIONS[0], "Postoji li sumnja na plagijat?"],
    });
    const again = await start({ branch: { branch: "success", actualMicro: 5n, text: mixed } });
    const got = await post(again.base);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { questions: string[] }).questions).toEqual([QUESTIONS[0]]);
  });

  it("is mounted in production without a provider: ai_disabled after the relation", () => {
    const routes = createInterviewQuestionSuggestionRoutesFor({
      withActor: async () => {
        throw new Error("not used");
      },
    });
    expect(routes.map((r) => r.contract.id)).toEqual(["work.interview-question-suggestions.post"]);
  });
});
