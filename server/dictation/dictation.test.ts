import { expect, it, vi } from "vitest";

import {
  DICTATION_AT_ONCE,
  DICTATION_MAX_BYTES,
  DICTATION_MAX_MS,
  DICTATION_MAX_TEXT,
  DICTATION_MIN_BYTES,
  DICTATION_MIN_MS,
  DICTATION_PER_MINUTE,
} from "../contracts/index.ts";
import {
  createDictationLimits,
  createSpeechRecognizer,
  DICTATION_BUSY_RETRY_SECONDS,
  DICTATION_RUNNING_MAX,
  dictationOrigin,
  dictationProblems,
  isDictationWav,
  isInternalOrigin,
} from "./index.ts";
import { wavOf } from "../../test-support/speech-wav/index.ts";

const ORIGIN = "http://127.0.0.1:8090";
const WAV = Uint8Array.from(wavOf(500));
const LIVE = new AbortController().signal;

function answering(answer: () => Response | Promise<Response>) {
  const fetcher = vi.fn<typeof fetch>(async () => answer());
  return { fetcher, recognizer: createSpeechRecognizer(ORIGIN, fetcher) };
}

it("is off unless the switch is 1, and then only with a process of our own network", () => {
  const on = (origin?: string) => ({
    DUCTURA_DICTATION_ENABLED: "1",
    ...(origin === undefined ? {} : { DUCTURA_DICTATION_ORIGIN: origin }),
  });
  for (const off of [{}, { DUCTURA_DICTATION_ENABLED: "" }, { DUCTURA_DICTATION_ENABLED: "0" }]) {
    expect(dictationProblems(off)).toEqual([]);
    expect(dictationOrigin({ ...off, DUCTURA_DICTATION_ORIGIN: ORIGIN })).toBeNull();
  }
  expect(dictationProblems(on(ORIGIN))).toEqual([]);
  expect(dictationOrigin(on(ORIGIN))).toBe(ORIGIN);
  expect(dictationProblems({ DUCTURA_DICTATION_ENABLED: "true" })).toHaveLength(1);
  expect(dictationProblems(on())).toHaveLength(1);
  const [problem] = dictationProblems(on("https://speech.example.invalid"));
  expect(problem).toContain("DUCTURA_DICTATION_ORIGIN");
  expect(problem).not.toContain("example");
  expect(dictationOrigin(on("https://speech.example.invalid"))).toBeNull();
});

it.each([
  "http://127.0.0.1:8090",
  "http://localhost:8090",
  "http://10.1.2.3:8080",
  "http://172.31.0.4:8090",
  "http://192.168.1.2",
  "http://[::1]:8090",
  "http://[fd12:3456::1]:8090",
  "http://whisper:8090",
])("takes %s as our own network", (origin) => {
  expect(isInternalOrigin(origin)).toBe(true);
});

it.each([
  ["a public name", "http://speech.example.invalid"],
  ["a public name that starts like a private address", "http://10.0.0.1.example.invalid"],
  ["a public address", "http://8.8.8.8:8090"],
  ["an address outside 172.16/12", "http://172.32.0.1:8090"],
  ["a public address written as a number", "http://134744072:8090"],
  ["a public address written in hexadecimal", "http://0x08080808:8090"],
  ["the metadata address of a cloud", "http://169.254.169.254"],
  ["a public IPv6 address", "http://[2001:4860:4860::8888]:8090"],
  ["a mapped public address", "http://[::ffff:8.8.8.8]:8090"],
  ["https", "https://127.0.0.1:8090"],
  ["a path", "http://127.0.0.1:8090/inference"],
  ["credentials", "http://whisper@speech.example.invalid"],
  ["nothing", ""],
])("refuses %s", (_name, origin) => {
  expect(isInternalOrigin(origin)).toBe(false);
});

it("takes exactly the audio of the contract, at both bounds", () => {
  expect(wavOf(DICTATION_MIN_MS)).toHaveLength(DICTATION_MIN_BYTES);
  expect(wavOf(DICTATION_MAX_MS)).toHaveLength(DICTATION_MAX_BYTES);
  for (const ms of [DICTATION_MIN_MS, 500, DICTATION_MAX_MS])
    expect(isDictationWav(wavOf(ms))).toBe(true);
  expect(isDictationWav(wavOf(DICTATION_MIN_MS - 1))).toBe(false);
  expect(isDictationWav(wavOf(DICTATION_MAX_MS + 1))).toBe(false);
  // A view into a larger buffer is read from its own start.
  const shifted = Buffer.concat([Buffer.alloc(7, 1), wavOf(500)]);
  expect(isDictationWav(new Uint8Array(shifted.buffer, shifted.byteOffset + 7, WAV.length))).toBe(
    true,
  );
});

it.each<[string, (wav: Buffer) => void]>([
  ["another container", (wav) => wav.write("OggS", 0, "latin1")],
  ["a file length that is not its own", (wav) => wav.writeUInt32LE(wav.length, 4)],
  ["another form", (wav) => wav.write("AVI ", 8, "latin1")],
  ["a compressed format", (wav) => wav.writeUInt16LE(85, 20)],
  ["two channels", (wav) => wav.writeUInt16LE(2, 22)],
  ["another sample rate, which would hide the length", (wav) => wav.writeUInt32LE(8000, 24)],
  ["another byte rate", (wav) => wav.writeUInt32LE(16_000, 28)],
  ["another block size", (wav) => wav.writeUInt16LE(4, 32)],
  ["8-bit samples", (wav) => wav.writeUInt16LE(8, 34)],
  ["a chunk of tags in place of the data", (wav) => wav.write("LIST", 36, "latin1")],
  ["a data length that is not its own", (wav) => wav.writeUInt32LE(100, 40)],
])("refuses audio with %s", (_name, change) => {
  const wav = wavOf(500);
  change(wav);
  expect(isDictationWav(wav)).toBe(false);
});

it("refuses half a sample", () => {
  const wav = Buffer.concat([wavOf(500), Buffer.alloc(1)]);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - 44, 40);
  expect(isDictationWav(wav)).toBe(false);
});

it("sends the audio as one form to the process and reads the text as one line", async () => {
  const { fetcher, recognizer } = answering(() =>
    Response.json({ text: " Prvi redak\n drugi\u0000 redak\uD800 c\u030C.\n" }),
  );
  expect(await recognizer.recognize(WAV, LIVE)).toEqual({
    status: "ok",
    text: "Prvi redak drugi redak \u010D.",
  });
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe(`${ORIGIN}/inference`);
  expect(init).toMatchObject({ method: "POST", redirect: "error" });
  // Read back by the platform's own form parser.
  const form = await new Response(init!.body, { headers: init!.headers! }).formData();
  expect(form.get("language")).toBe("hr");
  expect(form.get("translate")).toBe("false");
  expect(form.get("response_format")).toBe("json");
  const file = form.get("file") as File;
  expect(file.type).toBe("audio/wav");
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(WAV);
});

it("answers an empty text when nothing was heard", async () => {
  for (const text of ["", " \n", " [BLANK_AUDIO]\n"]) {
    const { recognizer } = answering(() => Response.json({ text }));
    expect(await recognizer.recognize(WAV, LIVE)).toEqual({ status: "ok", text: "" });
  }
});

it.each<[string, () => Response | Promise<Response>]>([
  ["does not run", () => Promise.reject(new TypeError("fetch failed"))],
  ["answers an error", () => Response.json({ text: "tekst" }, { status: 500 })],
  ["answers no JSON", () => new Response("izmisljeni tekst")],
  ["answers no text", () => Response.json({ error: "no" })],
  ["answers a text that is no string", () => Response.json({ text: ["a"] })],
  ["answers null", () => Response.json(null)],
  ["answers broken UTF-8", () => new Response(Buffer.from('{"text":"\xff"}', "latin1"))],
  [
    "answers more text than the contract allows",
    () => Response.json({ text: "a".repeat(DICTATION_MAX_TEXT + 1) }),
  ],
  ["answers without end", () => new Response(Buffer.alloc(64 * 1024 + 1, 32))],
])("is unavailable when the process %s", async (_name, answer) => {
  const { recognizer } = answering(answer);
  expect(await recognizer.recognize(WAV, LIVE)).toEqual({ status: "unavailable" });
});

it("stops at the deadline and when the caller is gone", async () => {
  const hanging: typeof fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(new Error("aborted")));
    });
  expect(await createSpeechRecognizer(ORIGIN, hanging, 5).recognize(WAV, LIVE)).toEqual({
    status: "unavailable",
  });
  const caller = new AbortController();
  const heard = createSpeechRecognizer(ORIGIN, hanging).recognize(WAV, caller.signal);
  caller.abort();
  expect(await heard).toEqual({ status: "unavailable" });
});

it("limits the pieces of one person in a minute, apart from every other person", () => {
  let at = 0;
  const limits = createDictationLimits(() => at);
  const send = (person: string) => {
    const place = limits.enter(person);
    if (place.ok) place.leave();
    return place;
  };
  for (let n = 0; n < DICTATION_PER_MINUTE; n += 1) expect(send("a").ok).toBe(true);
  at = 15_500;
  expect(send("a")).toEqual({ ok: false, retryAfter: 45 });
  expect(send("b").ok).toBe(true);
  at = 60_000;
  expect(send("a").ok).toBe(true);
});

it("limits the pieces of one person at the same time and gives a place back once", () => {
  let at = 0;
  const limits = createDictationLimits(() => at);
  const places = Array.from({ length: DICTATION_AT_ONCE }, () => limits.enter("a"));
  expect(places.every((place) => place.ok)).toBe(true);
  const full = { ok: false, retryAfter: DICTATION_BUSY_RETRY_SECONDS };
  expect(limits.enter("a")).toEqual(full);
  // A new minute does not forget what still runs.
  at = 120_000;
  expect(limits.enter("a")).toEqual(full);
  const [first] = places;
  if (first?.ok) {
    first.leave();
    first.leave();
  }
  expect(limits.enter("a").ok).toBe(true);
  expect(limits.enter("a")).toEqual(full);
});

it("limits what the process recognises at the same time, of all people", () => {
  const limits = createDictationLimits();
  const running = Array.from({ length: DICTATION_RUNNING_MAX }, () => limits.start());
  expect(running.every((finish) => finish !== null)).toBe(true);
  expect(limits.start()).toBeNull();
  running[0]!();
  running[0]!();
  expect(limits.start()).not.toBeNull();
  expect(limits.start()).toBeNull();
});
