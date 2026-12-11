import type { ServerResponse } from "node:http";

import { describe, expect, it, vi } from "vitest";

import { checkActionRecord, type ActionRecorder } from "../log/index.ts";
import { deviceLabel } from "../session/index.ts";

import { REQUEST_ID_HEADER } from "./request-id.ts";
import { NO_TEACHING_RECORD, teachingRecordFor } from "./teaching-record.ts";

// KONZ-NASTAVA-SRV. Invented ids only.
const TEACHER = "00000000-0000-4000-8000-00000000a0a1";
const ASSIGNMENT = "00000000-0000-4000-8000-00000000b0b1";
const TOKEN = "T".repeat(43);

function fakeResponse(headersSent = true): ServerResponse {
  const headers = new Map<string, unknown>();
  return {
    headersSent,
    setHeader: (name: string, value: unknown) => headers.set(name, value),
    getHeader: (name: string) => headers.get(name),
  } as unknown as ServerResponse;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("teachingRecordFor", () => {
  it("records the teacher of the session, the action, its subject and the request id", async () => {
    const record = vi.fn<ActionRecorder>((input) => checkActionRecord(input));
    const currentActor = vi.fn(async () => ({ userId: TEACHER, institutionId: null }));
    const recordTeaching = teachingRecordFor({ currentActor }, record);
    recordTeaching(TOKEN, fakeResponse(), "assignment_changed", "assignment", ASSIGNMENT);
    expect(record).not.toHaveBeenCalled();
    await settle();
    expect(currentActor).toHaveBeenCalledWith(TOKEN);
    expect(record).toHaveBeenCalledTimes(1);
    const input = record.mock.calls[0]![0] as Record<string, unknown>;
    expect(input).toEqual({
      actorKind: "account",
      actorId: TEACHER,
      actorRole: "teacher",
      action: "assignment_changed",
      subjectKind: "assignment",
      subjectId: ASSIGNMENT,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      // KONZ-UREDJAJ-SRV: the device of the session, derived from the token, never the token.
      deviceLabel: deviceLabel(TOKEN),
    });
    expect(record.mock.results[0]?.value).toMatchObject({ ok: true });
    // Nothing of the session reaches the row: no token, no cookie.
    expect(JSON.stringify(input)).not.toContain(TOKEN);
  });

  it("records nothing for a session closed in between and never throws", async () => {
    const record = vi.fn<ActionRecorder>();
    const closed = teachingRecordFor(
      { currentActor: async () => ({ userId: null, institutionId: null }) },
      record,
    );
    const failing = teachingRecordFor(
      {
        currentActor: () => Promise.reject(new Error("database down")),
      },
      record,
    );
    const throwing = teachingRecordFor(
      {
        currentActor: () => {
          throw new Error("database down");
        },
      },
      record,
    );
    for (const recordTeaching of [closed, failing, throwing]) {
      expect(() =>
        recordTeaching(TOKEN, fakeResponse(), "grade_given", "work", ASSIGNMENT),
      ).not.toThrow();
    }
    await settle();
    expect(record).not.toHaveBeenCalled();
  });

  it("is the empty record without a recorder (no logs database)", () => {
    const currentActor = vi.fn();
    expect(teachingRecordFor({ currentActor }, undefined)).toBe(NO_TEACHING_RECORD);
    NO_TEACHING_RECORD(TOKEN, fakeResponse(), "grade_given", "work", ASSIGNMENT);
    expect(currentActor).not.toHaveBeenCalled();
  });

  it("uses the request id of the response, the one its log lines carry", async () => {
    const record = vi.fn<ActionRecorder>();
    const response = fakeResponse(false);
    const recordTeaching = teachingRecordFor(
      { currentActor: async () => ({ userId: TEACHER, institutionId: null }) },
      record,
    );
    recordTeaching(TOKEN, response, "deadline_changed", "assignment", ASSIGNMENT);
    await settle();
    const header = response.getHeader(REQUEST_ID_HEADER);
    expect(header).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/u));
    expect((record.mock.calls[0]![0] as { requestId: string }).requestId).toBe(header);
  });

  it("records each subject of a bulk action once, reading the account once", async () => {
    const record = vi.fn<ActionRecorder>((input) => checkActionRecord(input));
    const currentActor = vi.fn(async () => ({ userId: TEACHER, institutionId: null }));
    const recordTeaching = teachingRecordFor({ currentActor }, record);
    const OTHER = "00000000-0000-4000-8000-00000000b0b2";
    recordTeaching(TOKEN, fakeResponse(), "assignment_created", "assignment", [
      ASSIGNMENT,
      OTHER,
      ASSIGNMENT,
    ]);
    recordTeaching(TOKEN, fakeResponse(), "submission_returned", "work", []);
    await settle();
    expect(currentActor).toHaveBeenCalledTimes(1);
    const rows = record.mock.calls.map(([input]) => input as Record<string, unknown>);
    expect(rows.map((row) => row.subjectId)).toEqual([ASSIGNMENT, OTHER]);
    expect(new Set(rows.map((row) => row.requestId)).size).toBe(1);
  });
});
