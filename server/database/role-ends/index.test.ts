// NAS-ROK-1-SRV: a page of the lists is read whole or not at all.
import { describe, expect, it } from "vitest";

import { endingRoleOf, roleEndsPageOf, workHolderOf } from "./index.ts";

const person = {
  total: 1,
  userId: "00000000-0000-4000-8000-0000000000a1",
  givenName: "Iva",
  familyName: "Testić",
};
const ending = { ...person, role: "teacher", expiresAt: new Date("2027-01-08T10:00:00.000Z") };
const work = { ...person, mentorships: 2, committees: 0, courses: 1 };

describe("the rows of the lists", () => {
  it("reads a role that ends and a person who holds work", () => {
    const { userId: personId } = person;
    const name = { givenName: "Iva", familyName: "Testić" };
    expect(endingRoleOf(ending)).toEqual({
      personId,
      name,
      role: "teacher",
      expiresAt: "2027-01-08T10:00:00.000Z",
    });
    expect(workHolderOf(work)).toEqual({
      personId,
      name,
      mentorships: 2,
      committees: 0,
      courses: 1,
    });
    expect(workHolderOf({ ...work, givenName: null, familyName: null }).name).toBeNull();
  });

  it("refuses a row it cannot vouch for", () => {
    for (const row of [
      { ...ending, role: "student" },
      { ...ending, expiresAt: null },
      { ...ending, givenName: null },
      { ...ending, userId: null },
    ]) {
      expect(() => endingRoleOf(row)).toThrow();
    }
    for (const row of [
      { ...work, courses: -1 },
      { ...work, mentorships: null },
      { ...work, mentorships: 0, courses: 0 },
    ]) {
      expect(() => workHolderOf(row)).toThrow();
    }
  });
});

describe("a page", () => {
  it("keeps the total of a page without rows", () => {
    expect(roleEndsPageOf([{ total: 7, userId: null }], workHolderOf)).toEqual({
      items: [],
      total: 7,
    });
    expect(roleEndsPageOf([work], workHolderOf).items).toHaveLength(1);
  });

  it("refuses a page without a total, or with more rows than the total or the page", () => {
    expect(() => roleEndsPageOf([], workHolderOf)).toThrow();
    expect(() => roleEndsPageOf([work, work], workHolderOf)).toThrow();
    const long = Array.from({ length: 101 }, () => ({ ...work, total: 200 }));
    expect(() => roleEndsPageOf(long, workHolderOf)).toThrow();
  });
});
