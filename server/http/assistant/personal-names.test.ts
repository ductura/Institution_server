// The names masked before the provider (AI-PSEUDONIMIZACIJA-SRV), over fakes of
// the account and notice readers. All names are invented.
import { describe, expect, it } from "vitest";

import {
  STUDENT_NOTICE_DATABASE_ERROR,
  STUDENT_NOTICE_NOT_FOUND,
  STUDENT_NOTICE_UNAUTHENTICATED,
} from "../../database/index.ts";

import {
  personalNamesOver,
  workNamesOver,
  type AccountNameReader,
  type MentorNameReader,
  type WorkStudentNameReader,
} from "./personal-names.ts";

const TOKEN = "izmisljeni-token";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";

const me =
  (displayName: string | null): AccountNameReader =>
  async () => ({ ok: true, value: { displayName } });
const mentor = (mentorName: string | null): MentorNameReader => ({
  read: async () => ({ ok: true, value: { mentorName } }),
});
const refused = (error: unknown): MentorNameReader => ({
  read: async () => ({ ok: false, error }),
});

describe("personalNamesOver", () => {
  it("the caller's name and every mentor of the assignment, without titles", async () => {
    const read = personalNamesOver(
      me("Ana Testić"),
      mentor("prof. dr. sc. Ivo Zamišljeni, Marta Izmišljena"),
    );
    expect(await read(TOKEN, ASSIGNMENT)).toEqual({
      status: "ok",
      names: ["Ana Testić", "Ivo Zamišljeni", "Marta Izmišljena"],
    });
  });

  it("without an assignment only the caller's name, and the notice is not read", async () => {
    let reads = 0;
    const read = personalNamesOver(me("Ivo Zamišljeni"), {
      read: async () => {
        reads += 1;
        return { ok: true, value: { mentorName: "Marta Izmišljena" } };
      },
    });
    expect(await read(TOKEN, null)).toEqual({ status: "ok", names: ["Ivo Zamišljeni"] });
    expect(reads).toBe(0);
  });

  it("no recorded names is an empty list, and an unknown assignment adds no mentor", async () => {
    expect(await personalNamesOver(me(null), mentor(null))(TOKEN, ASSIGNMENT)).toEqual({
      status: "ok",
      names: [],
    });
    expect(
      await personalNamesOver(me("Ana Testić"), refused(STUDENT_NOTICE_NOT_FOUND))(
        TOKEN,
        ASSIGNMENT,
      ),
    ).toEqual({ status: "ok", names: ["Ana Testić"] });
  });

  it("a refused session is unauthenticated; a failing read is unavailable", async () => {
    const noSession: AccountNameReader = async () => ({ ok: false });
    expect(await personalNamesOver(noSession, mentor(null))(TOKEN, ASSIGNMENT)).toEqual({
      status: "unauthenticated",
    });
    expect(
      await personalNamesOver(me("Ana Testić"), refused(STUDENT_NOTICE_UNAUTHENTICATED))(
        TOKEN,
        ASSIGNMENT,
      ),
    ).toEqual({ status: "unauthenticated" });
    expect(
      await personalNamesOver(me("Ana Testić"), refused(STUDENT_NOTICE_DATABASE_ERROR))(
        TOKEN,
        ASSIGNMENT,
      ),
    ).toEqual({ status: "unavailable" });
    const throwing: AccountNameReader = async () => {
      throw new Error("izmišljena greška baze");
    };
    expect(await personalNamesOver(throwing, mentor(null))(TOKEN, ASSIGNMENT)).toEqual({
      status: "unavailable",
    });
  });
});

const DOCUMENT = "izmisljeni-rad-0001";
const author = (studentName: string | null): WorkStudentNameReader => ({
  get: async (_token, documentId) =>
    documentId === DOCUMENT ? { status: "ok", work: { studentName } } : { status: "not_found" },
});

describe("workNamesOver", () => {
  it("the caller's name and the student who wrote the work", async () => {
    expect(
      await workNamesOver(me("Ivo Zamišljeni"), author("Lucija Primjerović"))(TOKEN, DOCUMENT),
    ).toEqual({ status: "ok", names: ["Ivo Zamišljeni", "Lucija Primjerović"] });
    expect(await workNamesOver(me(null), author(null))(TOKEN, DOCUMENT)).toEqual({
      status: "ok",
      names: [],
    });
  });

  it("a work it may not read sends nothing; a refused session is unauthenticated", async () => {
    expect(
      await workNamesOver(me("Ivo Zamišljeni"), author("Lucija Primjerović"))(
        TOKEN,
        "izmisljeni-tudi-rad",
      ),
    ).toEqual({ status: "unavailable" });
    const refusedWork = (status: "unauthenticated" | "unavailable"): WorkStudentNameReader => ({
      get: async () => ({ status }),
    });
    expect(
      await workNamesOver(me("Ivo Zamišljeni"), refusedWork("unauthenticated"))(TOKEN, DOCUMENT),
    ).toEqual({ status: "unauthenticated" });
    expect(
      await workNamesOver(me("Ivo Zamišljeni"), refusedWork("unavailable"))(TOKEN, DOCUMENT),
    ).toEqual({ status: "unavailable" });
    expect(
      await workNamesOver(async () => ({ ok: false }), author("Lucija Primjerović"))(
        TOKEN,
        DOCUMENT,
      ),
    ).toEqual({ status: "unauthenticated" });
    const throwing: WorkStudentNameReader = {
      get: async () => {
        throw new Error("izmišljena greška baze");
      },
    };
    expect(await workNamesOver(me("Ivo Zamišljeni"), throwing)(TOKEN, DOCUMENT)).toEqual({
      status: "unavailable",
    });
  });
});
