import { describe, expect, it } from "vitest";

import { isTimeStampReply, MAX_CONTENT_TYPE_LENGTH } from "./index.ts";

// The content type of a TSA reply is chosen by the TSA or by anyone on an
// http:// path. It must be read in linear time: a backtracking parser blocked
// the event loop for seconds on about 80 bytes (security review of #1155).
const REPLY = "application/timestamp-reply";
/** A guard against a hang, not a benchmark: the linear reader takes microseconds. */
const LIMIT_MS = 50;

function timed(contentType: string): { result: boolean; ms: number } {
  const started = performance.now();
  const result = isTimeStampReply(contentType);
  return { result, ms: performance.now() - started };
}

describe("isTimeStampReply against a hostile header", () => {
  it.each([
    ["spaces", `${REPLY};${" ;".repeat(40)}@`],
    ["tabs", `${REPLY};${"\t;".repeat(40)}@`],
    ["two spaces", `${REPLY};${"  ;".repeat(40)}@`],
    ["mixed OWS", `${REPLY};${" \t ;".repeat(30)}@`],
    ["unterminated quote after empty parameters", `${REPLY};${" ;".repeat(40)} a="x`],
  ])("refuses %s before the length limit in linear time", (_, contentType) => {
    expect(contentType.length).toBeLessThanOrEqual(MAX_CONTENT_TYPE_LENGTH);
    const { result, ms } = timed(contentType);
    expect(result).toBe(false);
    expect(ms).toBeLessThan(LIMIT_MS);
  });

  it.each([
    ["spaces", `${REPLY};${" ;".repeat(5000)}@`],
    ["tabs", `${REPLY};${"\t;".repeat(5000)}@`],
    ["two spaces", `${REPLY};${"  ;".repeat(5000)}@`],
  ])("refuses a header over the limit (%s) without parsing it", (_, contentType) => {
    const { result, ms } = timed(contentType);
    expect(result).toBe(false);
    expect(ms).toBeLessThan(LIMIT_MS);
  });

  it("accepts many empty parameters while they are well formed", () => {
    expect(isTimeStampReply(`${REPLY};${" ;".repeat(40)}`)).toBe(true);
    expect(isTimeStampReply(`${REPLY};${" ;".repeat(40)} a=b`)).toBe(true);
  });

  it("applies the limit to the whole header, not to the media type alone", () => {
    const padding = " ".repeat(MAX_CONTENT_TYPE_LENGTH - REPLY.length);
    expect(isTimeStampReply(`${REPLY}${padding}`)).toBe(true);
    expect(isTimeStampReply(`${REPLY}${padding} `)).toBe(false);
  });

  it("does not let a semicolon inside a quoted string end the parameter", () => {
    expect(isTimeStampReply(`${REPLY}; a="b;c"`)).toBe(true);
    expect(isTimeStampReply(`${REPLY}; a="b;c`)).toBe(false);
    expect(isTimeStampReply(`${REPLY}; a="b\\"; c"`)).toBe(true);
  });
});
