// The HTTP edge of dictation (DIKTAT-GOVOR-SRV): who may, the switch, the bounds,
// the limits and what never leaves the request. The database is a stub that
// answers the commit context; the real right to write is dictation.pg.integration.test.ts.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { wavOf } from "../../../test-support/speech-wav/index.ts";
import {
  DICTATION_AT_ONCE,
  DICTATION_MAX_MS,
  DICTATION_PER_MINUTE,
} from "../../contracts/index.ts";
import type { ActorReader, CommitContextReader } from "../../database/index.ts";
import { createSpeechRecognizer, type Recognition } from "../../dictation/index.ts";
import {
  createDatabases,
  createDictationRouteFor,
  createLayers,
  type Route,
  type Running,
  startServer,
} from "../index.ts";

import { createDictationRoute, type DictationDeps } from "./index.ts";
import { createDictationLimits } from "./limits.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const OTHER_TOKEN = "B".repeat(43);
const TEXT = "Izgovoreni izmisljeni tekst.";
const AUDIO = wavOf(500).toString("base64");
const BODY = JSON.stringify({ audioBase64: AUDIO });
const PATH = "/api/v1/works/izmisljeni-rad/dictation";

const currentActor = vi.fn<ActorReader["currentActor"]>();
const readContext = vi.fn<CommitContextReader["readContext"]>();
const recognize = vi.fn<(wav: Uint8Array, signal: AbortSignal) => Promise<Recognition>>();
const touch = vi.fn<(token: string) => void>();
const running: { close: () => Promise<unknown> }[] = [];

async function listen(route: Route): Promise<string> {
  const server: Running = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [route],
  });
  running.push(server);
  return `http://127.0.0.1:${server.port}`;
}
const start = (deps: Partial<DictationDeps> = {}) =>
  listen(
    createDictationRoute({
      actors: { currentActor } as unknown as ActorReader,
      works: { readContext },
      recognizer: { recognize },
      limits: createDictationLimits(),
      touch,
      ...deps,
    }),
  );
const post = (
  base: string,
  body: string = BODY,
  headers: Record<string, string> = {},
  path = PATH,
) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      cookie: `__Host-ductus_session=${TOKEN}`,
      ...headers,
    },
    body,
  });
const codeOf = async (response: Response) => ((await response.json()) as { code: string }).code;

beforeEach(() => {
  vi.resetAllMocks();
  currentActor.mockImplementation(async (token) => ({
    userId: `osoba-${token[0]!}`,
    institutionId: "ustanova",
  }));
  readContext.mockResolvedValue({ status: "ok", context: {} as never });
  recognize.mockResolvedValue({ status: "ok", text: TEXT });
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.close()));
});

it("answers the text of the piece, uncached, for the work the database was asked about", async () => {
  const response = await post(await start());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ text: TEXT });
  expect(Buffer.from(recognize.mock.calls[0]![0]).toString("base64")).toBe(AUDIO);
  expect(readContext.mock.calls[0]!.slice(0, 2)).toEqual([TOKEN, "izmisljeni-rad"]);
  expect(touch).toHaveBeenCalledWith(TOKEN);
});

it("takes the longest piece and answers an empty text when nothing was heard", async () => {
  recognize.mockResolvedValue({ status: "ok", text: "" });
  const longest = JSON.stringify({ audioBase64: wavOf(DICTATION_MAX_MS).toString("base64") });
  const response = await post(await start(), longest);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ text: "" });
});

it("asks for a session before anything else, also while turned off", async () => {
  for (const base of [await start(), await start({ recognizer: null })]) {
    expect((await post(base, BODY, { cookie: "" })).status).toBe(401);
    currentActor.mockResolvedValueOnce({ userId: null, institutionId: null });
    expect((await post(base)).status).toBe(401);
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    currentActor.mockRejectedValueOnce(new Error("no database"));
    expect((await post(base)).status).toBe(503);
  }
  expect(readContext).not.toHaveBeenCalled();
  expect(recognize).not.toHaveBeenCalled();
});

it("is unavailable while turned off, which it is without the environment", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const main = { withActor: vi.fn(), actorReader: { currentActor } as unknown as ActorReader };
  for (const env of [{}, { DUCTURA_DICTATION_ORIGIN: "http://127.0.0.1:9" }]) {
    const response = await post(await listen(createDictationRouteFor(main, env, fetcher)));
    expect(response.status).toBe(503);
    expect(await codeOf(response)).toBe("unavailable");
  }
  expect(fetcher).not.toHaveBeenCalled();
  expect(main.withActor).not.toHaveBeenCalled();
});

it.each([
  ["not_found", 404, "not_found"],
  ["invalid", 404, "not_found"],
  ["not_accepting", 409, "not_accepting"],
  ["unauthenticated", 401, "unauthorized"],
] as const)("answers a work that is %s with %i and hears nothing", async (status, code, word) => {
  readContext.mockResolvedValue({ status });
  const response = await post(await start());
  expect(response.status).toBe(code);
  expect(await codeOf(response)).toBe(word);
  expect(recognize).not.toHaveBeenCalled();
});

it("is unavailable when the database cannot say who may write", async () => {
  readContext.mockResolvedValue({
    status: "unavailable",
    stage: "context",
    code: "context_failed",
  });
  expect((await post(await start())).status).toBe(503);
  expect(recognize).not.toHaveBeenCalled();
});

it("refuses a malformed work id, another origin, media type and broken JSON", async () => {
  const base = await start();
  expect((await post(base, BODY, {}, "/api/v1/works/%00/dictation")).status).toBe(404);
  expect((await post(base, BODY, { origin: "https://drugo.example.invalid" })).status).toBe(403);
  expect((await post(base, BODY, { "content-type": "audio/wav" })).status).toBe(415);
  expect((await post(base, "{")).status).toBe(400);
  expect(recognize).not.toHaveBeenCalled();
});

it.each([
  ["a key too many", { audioBase64: AUDIO, language: "en" }],
  ["no audio", {}],
  ["Base64 that is not canonical", { audioBase64: `${AUDIO.slice(0, -1)}` }],
  ["bytes that are no WAV", { audioBase64: Buffer.alloc(16_044, 7).toString("base64") }],
  ["a piece that is too short", { audioBase64: wavOf(99).toString("base64") }],
  ["a piece that is too long", { audioBase64: wavOf(DICTATION_MAX_MS + 1).toString("base64") }],
])("refuses %s with 422", async (_name, body) => {
  const response = await post(await start(), JSON.stringify(body));
  expect(response.status).toBe(422);
  expect(recognize).not.toHaveBeenCalled();
});

it("refuses a body over the limit with 413", async () => {
  const body = JSON.stringify({ audioBase64: wavOf(DICTATION_MAX_MS + 100).toString("base64") });
  expect((await post(await start(), body)).status).toBe(413);
});

it("limits the pieces of one person in a minute, bad ones too, and not of another", async () => {
  const base = await start();
  for (let n = 0; n < DICTATION_PER_MINUTE; n += 1) {
    expect((await post(base, n % 2 === 0 ? BODY : "{}")).status).toBe(n % 2 === 0 ? 200 : 422);
  }
  const refused = await post(base);
  expect(refused.status).toBe(429);
  expect(await codeOf(refused)).toBe("too_many_attempts");
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  const other = { cookie: `__Host-ductus_session=${OTHER_TOKEN}` };
  expect((await post(base, BODY, other)).status).toBe(200);
});

it("limits the pieces of one person at the same time and frees the place after", async () => {
  const base = await start();
  const waiting: ((heard: Recognition) => void)[] = [];
  recognize.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
  const first = Array.from({ length: DICTATION_AT_ONCE }, () => post(base));
  await vi.waitFor(() => expect(waiting).toHaveLength(DICTATION_AT_ONCE));
  expect((await post(base)).status).toBe(429);
  for (const answer of waiting) answer({ status: "ok", text: TEXT });
  for (const response of await Promise.all(first)) expect(response.status).toBe(200);
  recognize.mockResolvedValue({ status: "ok", text: TEXT });
  expect((await post(base)).status).toBe(200);
});

it("is unavailable with Retry-After when every place at the recognition is taken", async () => {
  const limits = { ...createDictationLimits(), start: () => null };
  const response = await post(await start({ limits }));
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("2");
  expect(recognize).not.toHaveBeenCalled();
});

it("stops the recognition when the caller leaves and gives the place back", async () => {
  const leave = vi.fn();
  const limits = {
    ...createDictationLimits(),
    enter: () => ({ ok: true, leave }) as const,
  };
  const base = await start({ limits });
  let stopped = false;
  recognize.mockImplementation(
    (_wav, signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          stopped = true;
          resolve({ status: "unavailable" });
        });
      }),
  );
  const caller = new AbortController();
  const answer = fetch(`${base}${PATH}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      cookie: `__Host-ductus_session=${TOKEN}`,
    },
    body: BODY,
    signal: caller.signal,
  }).catch(() => "gone");
  await vi.waitFor(() => expect(recognize).toHaveBeenCalled());
  caller.abort();
  expect(await answer).toBe("gone");
  await vi.waitFor(() => expect(leave).toHaveBeenCalled());
  expect(stopped).toBe(true);
  expect(touch).not.toHaveBeenCalled();
});

it("puts neither the audio nor the text in a log or an answer, also when recognition fails", async () => {
  const lines: unknown[] = [];
  const keep = (...parts: unknown[]) => void lines.push(...parts);
  const spies = [
    ...(["log", "info", "warn", "error", "debug"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(keep),
    ),
    ...[process.stdout, process.stderr].map((stream) =>
      vi.spyOn(stream, "write").mockImplementation((line) => {
        keep(line);
        return true;
      }),
    ),
  ];
  try {
    const base = await start();
    expect((await post(base)).status).toBe(200);
    recognize.mockResolvedValueOnce({ status: "unavailable" });
    const down = await post(base);
    expect(down.status).toBe(503);
    expect(await down.text()).not.toContain(TEXT);
    // An error a recogniser should never throw still says nothing.
    recognize.mockRejectedValueOnce(new Error(`${TEXT} ${AUDIO}`));
    const broken = await post(base);
    expect(broken.status).toBe(503);
    expect(await broken.text()).not.toContain(TEXT);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  // The failure is reported, by its class only.
  const logged = lines.map(String).join("\n");
  expect(logged).toContain("work.dictation.post");
  expect(logged).not.toContain(TEXT);
  expect(logged).not.toContain(AUDIO.slice(0, 64));
});

it("goes over HTTP to the recognition process, and is unavailable once it is down", async () => {
  const received: Buffer[] = [];
  const speech: Server = createServer((request, response) => {
    request.on("data", (chunk: Buffer) => received.push(chunk));
    request.on("end", () => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ text: ` ${TEXT}\n` }));
    });
  });
  await new Promise<void>((resolve) => speech.listen(0, "127.0.0.1", resolve));
  const stop = () =>
    new Promise<void>((resolve) => {
      speech.close(() => resolve());
      speech.closeAllConnections();
    });
  const origin = `http://127.0.0.1:${(speech.address() as AddressInfo).port}`;
  try {
    const recognizer = createSpeechRecognizer(origin, fetch);
    const base = await start({ recognizer });
    const response = await post(base);
    expect(await response.json()).toEqual({ text: TEXT });
    expect(Buffer.concat(received).includes(Buffer.from(AUDIO, "base64"))).toBe(true);
    await stop();
    expect((await post(base)).status).toBe(503);
  } finally {
    await stop();
  }
});
