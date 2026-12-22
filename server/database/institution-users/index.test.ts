import { expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import {
  createInstitutionUsersReader,
  INSTITUTION_USERS_PAGE_ROWS,
  institutionUserRowOf,
  institutionUsersFoundOf,
  institutionUsersPageOf,
} from "./index.ts";

// ADM-KOR-1-SRV: the reader of the institution's users. The database answer is
// stubbed; who may read, the states and the order are pgTAP 433. Every name is
// invented.
const IVA = "00000000-0000-4000-8000-0000000000a1";
const VESNA = "00000000-0000-4000-8000-0000000000a2";
const INSTITUTION = "00000000-0000-4000-8000-00000000000a";
const QUERY = { page: 1, role: null, state: null } as const;
const dbError = (code: string) => Object.assign(new Error(code), { code });

const raw = (over: Record<string, unknown> = {}) => ({
  total: 2,
  userId: IVA,
  givenName: "Iva",
  familyName: "Admin",
  roles: ["admin"],
  state: "active",
  ...over,
});
const EMPTY = raw({ userId: null, givenName: null, familyName: null, roles: null, state: null });

function readerOf(
  rows: unknown[] | Error,
  viewer: unknown[] = [{ userId: IVA, institutionId: INSTITUTION }],
) {
  const asked = vi.fn();
  const withActor: WithActor = (token, run) => {
    if (rows instanceof Error) return Promise.reject(rows);
    return run({
      query: (text: string, values?: readonly unknown[]) => {
        if (text.includes("app.current_actor()")) return Promise.resolve({ rows: viewer });
        asked(token, values);
        return Promise.resolve({ rows });
      },
    } as ActorTransaction);
  };
  return { reader: createInstitutionUsersReader(withActor), asked };
}

it("passes the page and the filters on and keeps the order of the database", async () => {
  const { reader, asked } = readerOf([
    raw({ userId: VESNA, givenName: null, familyName: null, roles: [], state: "left" }),
    raw(),
  ]);
  const result = await reader.read("token", { page: 3, role: "teacher", state: "left" });
  expect(asked).toHaveBeenCalledWith("token", [3, "teacher", "left"]);
  expect(result).toEqual({
    status: "ok",
    users: [
      { personId: VESNA, name: null, roles: [], state: "left" },
      {
        personId: IVA,
        name: { givenName: "Iva", familyName: "Admin" },
        roles: ["admin"],
        state: "active",
      },
    ],
    total: 2,
    viewer: { userId: IVA, institutionId: INSTITUTION },
  });
});

it("reads the total of a page without people", async () => {
  const { reader } = readerOf([EMPTY]);
  expect(await reader.read("t", QUERY)).toMatchObject({ status: "ok", users: [], total: 2 });
});

it("maps the refusals of the database and any other fault", async () => {
  for (const [error, status] of [
    [dbError("ZD401"), "unauthenticated"],
    [dbError("ZD403"), "forbidden"],
    [dbError("ZD422"), "invalid"],
    [new Error("down"), "unavailable"],
  ] as const) {
    expect(await readerOf(error).reader.read("t", QUERY)).toEqual({ status });
  }
  expect(await readerOf([raw()], []).reader.read("t", QUERY)).toEqual({ status: "unavailable" });
  expect(await readerOf([]).reader.read("t", QUERY)).toEqual({ status: "unavailable" });
});

it("refuses a row it cannot vouch for", () => {
  expect(institutionUserRowOf(raw())).toBeDefined();
  for (const bad of [
    { userId: "x" },
    { familyName: null },
    { givenName: "" },
    { roles: ["owner"] },
    { roles: null },
    { roles: ["teacher", "admin"] },
    { roles: ["admin", "admin"] },
    { state: "closed" },
    { state: "left" },
    { roles: [] },
  ]) {
    expect(institutionUserRowOf(raw(bad)), JSON.stringify(bad)).toBeUndefined();
  }
});

it("refuses a page that contradicts itself, never a shorter one", () => {
  expect(institutionUsersPageOf([])).toBeUndefined();
  expect(institutionUsersPageOf([raw({ total: "2" })])).toBeUndefined();
  expect(institutionUsersPageOf([raw(), raw()])).toBeUndefined();
  expect(institutionUsersPageOf([raw(), raw({ userId: VESNA, total: 3 })])).toBeUndefined();
  expect(institutionUsersPageOf([raw({ total: 0 })])).toBeUndefined();
  const many = (count: number) =>
    Array.from({ length: count }, (_, at) =>
      raw({ total: 500, userId: `00000000-0000-4000-8000-${String(at).padStart(12, "0")}` }),
    );
  expect(institutionUsersPageOf(many(INSTITUTION_USERS_PAGE_ROWS))?.users).toHaveLength(100);
  expect(institutionUsersPageOf(many(INSTITUTION_USERS_PAGE_ROWS + 1))).toBeUndefined();
});

// D1: the search by name. What matches and the two marks are pgTAP 444.
const SEARCH = { name: "iva", role: null, state: null, appointable: false } as const;
const found = (over: Record<string, unknown> = {}) => ({
  userId: IVA,
  givenName: "Iva",
  familyName: "Admin",
  roles: ["admin"],
  state: "active",
  sameName: false,
  sameNameAndRoles: false,
  ...over,
});
const manyFound = (count: number) =>
  Array.from({ length: count }, (_, at) =>
    found({ userId: `00000000-0000-4000-8000-${String(at).padStart(12, "0")}` }),
  );

it("search: passes the name and the filters on and keeps the order of the database", async () => {
  const { reader, asked } = readerOf([
    found({ userId: VESNA, sameName: true, sameNameAndRoles: true }),
    found({ sameName: true }),
  ]);
  const query = { name: "Iva a", role: "admin", state: "active", appointable: true } as const;
  const name = { givenName: "Iva", familyName: "Admin" };
  const person = { name, roles: ["admin"], state: "active", sameName: true };
  expect(await reader.search("token", query)).toEqual({
    status: "ok",
    users: [
      { ...person, personId: VESNA, sameNameAndRoles: true },
      { ...person, personId: IVA, sameNameAndRoles: false },
    ],
    more: false,
    viewer: { userId: IVA, institutionId: INSTITUTION },
  });
  expect(asked).toHaveBeenCalledWith("token", ["Iva a", "admin", "active", true]);
});

it("search: answers nobody, and 100 people with whether there are more", async () => {
  expect(await readerOf([]).reader.search("t", SEARCH)).toMatchObject({ users: [], more: false });
  expect(institutionUsersFoundOf(manyFound(INSTITUTION_USERS_PAGE_ROWS))?.more).toBe(false);
  const over = institutionUsersFoundOf(manyFound(INSTITUTION_USERS_PAGE_ROWS + 1));
  expect(over?.users).toHaveLength(INSTITUTION_USERS_PAGE_ROWS);
  expect(over?.more).toBe(true);
  expect(institutionUsersFoundOf(manyFound(INSTITUTION_USERS_PAGE_ROWS + 2))).toBeUndefined();
});

it("search: refuses rows it cannot vouch for, never a shorter list", async () => {
  for (const bad of [
    { userId: "x" },
    { givenName: null, familyName: null },
    { roles: ["owner"] },
    { state: "left" },
    { sameName: null },
    { sameNameAndRoles: "true", sameName: true },
    { sameNameAndRoles: true },
  ]) {
    const rows = [found({ userId: VESNA }), found(bad)];
    expect(institutionUsersFoundOf(rows), JSON.stringify(bad)).toBeUndefined();
    expect(await readerOf(rows).reader.search("t", SEARCH)).toEqual({ status: "unavailable" });
  }
  expect(institutionUsersFoundOf([found(), found()])).toBeUndefined();
});

it("search: maps the refusals of the database and any other fault", async () => {
  for (const [error, status] of [
    [dbError("ZD401"), "unauthenticated"],
    [dbError("ZD403"), "forbidden"],
    [dbError("ZD422"), "invalid"],
    [new Error("down"), "unavailable"],
  ] as const) {
    expect(await readerOf(error).reader.search("t", SEARCH)).toEqual({ status });
  }
  expect(await readerOf([found()], []).reader.search("t", SEARCH)).toEqual({
    status: "unavailable",
  });
});
