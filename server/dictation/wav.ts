import {
  DICTATION_MAX_BYTES,
  DICTATION_MIN_BYTES,
  DICTATION_SAMPLE_RATE,
  DICTATION_WAV_HEADER_BYTES,
} from "../contracts/index.ts";

const BYTES_PER_SAMPLE = 2;
const PCM = 1;
const FMT_BYTES = 16;

/**
 * Whether the bytes are exactly the audio of the contract: a RIFF/WAVE file
 * with a 16-byte PCM fmt chunk and one data chunk that fills the file, 16-bit,
 * one channel, 16 kHz, within the length bounds. A file with any other chunk
 * (tags can name a person or a device) or with sizes that do not match its
 * bytes is refused, so the length is a fact and not a claim.
 */
export function isDictationWav(bytes: Uint8Array): boolean {
  if (bytes.byteLength < DICTATION_MIN_BYTES || bytes.byteLength > DICTATION_MAX_BYTES)
    return false;
  const wav = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => wav.toString("latin1", at, at + 4);
  const dataBytes = wav.length - DICTATION_WAV_HEADER_BYTES;
  return (
    tag(0) === "RIFF" &&
    wav.readUInt32LE(4) === wav.length - 8 &&
    tag(8) === "WAVE" &&
    tag(12) === "fmt " &&
    wav.readUInt32LE(16) === FMT_BYTES &&
    wav.readUInt16LE(20) === PCM &&
    wav.readUInt16LE(22) === 1 &&
    wav.readUInt32LE(24) === DICTATION_SAMPLE_RATE &&
    wav.readUInt32LE(28) === DICTATION_SAMPLE_RATE * BYTES_PER_SAMPLE &&
    wav.readUInt16LE(32) === BYTES_PER_SAMPLE &&
    wav.readUInt16LE(34) === BYTES_PER_SAMPLE * 8 &&
    tag(36) === "data" &&
    wav.readUInt32LE(40) === dataBytes &&
    dataBytes % BYTES_PER_SAMPLE === 0
  );
}
