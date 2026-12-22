// Dictation into a work on the dev fake server (work.dictation.post;
// DIKTAT-GOVOR-SRV). Nothing listens to the audio: a piece of the right shape
// answers one invented sentence, silence (all samples zero) an empty text. The
// real checks (the right to write asked of the database, the limits, the switch)
// are server/http/dictation and server/dictation.
import type { Handlers } from "./server.ts";
import { readerOf } from "./state.ts";

const HEADER_BYTES = 44;
const SAMPLE_RATE = 16_000;
const SENTENCE = "Ovo je izdiktirana rečenica.";

/** Silence of the given length as the WAV file of the contract. */
export function silentWav(ms: number): Buffer {
  const dataBytes = ms * ((SAMPLE_RATE * 2) / 1000);
  const wav = Buffer.alloc(HEADER_BYTES + dataBytes);
  wav.write("RIFF", 0, "latin1");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8, "latin1");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "latin1");
  wav.writeUInt32LE(dataBytes, 40);
  return wav;
}

export const DICTATION_HANDLERS: Handlers = {
  "work.dictation.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner")
      return { error: "not_found" };
    const audio = Buffer.from(body.audioBase64, "base64");
    const samples = audio.subarray(HEADER_BYTES);
    // The header of a piece of this length, byte for byte.
    const header = silentWav(samples.length / ((SAMPLE_RATE * 2) / 1000)).subarray(0, HEADER_BYTES);
    if (!audio.subarray(0, HEADER_BYTES).equals(header)) return { error: "invalid_input" };
    const silent = samples.every((byte) => byte === 0);
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { text: silent ? "" : SENTENCE },
    };
  },
};
