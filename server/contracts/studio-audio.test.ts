import { expect, it } from "vitest";
import { isClip } from "./studio-audio.ts";

function clip(type: string, value: string) {
  return `data:audio/${type};base64,${btoa(value)}`;
}

it.each([
  ["wav", "RIFF0000WAVE"],
  ["x-wav", "RIFF0000WAVE"],
  ["mp4", "0000ftypisom"],
  ["x-m4a", "0000ftypM4A "],
  ["m4a", "0000ftypM4A "],
  ["ogg", "OggS\x00000"],
  ["webm", "\x1a\x45\xdf\xa3webm"],
  ["mp3", "ID300000"],
  ["mpeg", "\xff\xfb000000"],
  ["flac", "fLaC0000"],
  ["aac", "ADIF0000"],
  ["aac", "\xff\xf1000000"],
])("accepts a matching %s container and refuses a different one", (type, bytes) => {
  expect(isClip(clip(type, bytes))).toBe(true);
  expect(isClip(clip(type, "plain text"))).toBe(false);
});

it("limits the decoded size and rejects unsupported, incomplete and noncanonical data", () => {
  const max = "RIFF0000WAVE".padEnd(310000, "0");
  expect(isClip(clip("wav", max))).toBe(true);
  expect(isClip(clip("wav", max + "0"))).toBe(false);
  expect(isClip(clip("webm", "\x1a\x45\xdf\xa3".padEnd(256, "0") + "webm"))).toBe(false);
  expect(isClip(clip("unknown", "RIFF0000WAVE"))).toBe(false);
  expect(isClip(clip("mpeg", "ID3"))).toBe(false);
  const clipPadded = clip("mpeg", "ID30000000");
  expect(isClip(clipPadded)).toBe(true);
  expect(isClip(clipPadded.slice(0, -1))).toBe(false);
  expect(isClip(clipPadded.slice(0, -3) + "B==")).toBe(false);
});
