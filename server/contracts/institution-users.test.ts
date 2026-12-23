// ADM-KOR-1-SRV: the contract of institution.users.get, the list of the users of the institution.
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { ROUTES } from "./index.ts";
import {
  INSTITUTION_USER_ROLES,
  INSTITUTION_USER_STATES,
  INSTITUTION_USERS_PAGE,
  INSTITUTION_USERS_SEARCH_NAME_MAX,
  InstitutionUser,
  InstitutionUserFound,
  institutionUsersGet,
  institutionUsersSearchGet,
} from "./routes/index.ts";

const user = {
  personId: "5b1c2d3e-4f50-4a61-8b72-c3d4e5f60721",
  name: { givenName: "Ana", familyName: "Horvat" },
  roles: ["admin", "teacher"],
  state: "active",
  lastSignInAt: null,
};

describe("institution.users.get", () => {
  it("is in ROUTES, for an institution administrator, on GET /api/v1/institution/users", () => {
    expect(ROUTES.map((route) => route.id)).toContain("institution.users.get");
    expect(institutionUsersGet.access).toBe("institution_admin");
    expect(institutionUsersGet.method).toBe("GET");
    expect(institutionUsersGet.path).toBe("/api/v1/institution/users");
  });

  it("lists the roles and states the contract names, and never the application administrator", () => {
    expect(INSTITUTION_USER_ROLES).toEqual(["admin", "network_engineer", "teacher", "student"]);
    expect(INSTITUTION_USER_STATES).toEqual(["active", "pending", "left"]);
    expect(Value.Check(InstitutionUser, { ...user, roles: ["app_admin"] })).toBe(false);
  });

  it("accepts a user, with or without a name, and a login time or none", () => {
    expect(Value.Check(InstitutionUser, user)).toBe(true);
    expect(Value.Check(InstitutionUser, { ...user, name: null, roles: [] })).toBe(true);
    expect(
      Value.Check(InstitutionUser, { ...user, lastSignInAt: "2026-12-01T08:00:00.000Z" }),
    ).toBe(true);
  });

  it("refuses a field that would identify a person outside the system, or a missing one", () => {
    for (const extra of ["email", "oib", "identifier"])
      expect(Value.Check(InstitutionUser, { ...user, [extra]: "x" })).toBe(false);
    const without = Object.fromEntries(
      Object.entries(user).filter(([key]) => key !== "lastSignInAt"),
    );
    expect(Value.Check(InstitutionUser, without)).toBe(false);
    expect(Value.Check(InstitutionUser, { ...user, roles: ["teacher", "teacher"] })).toBe(false);
    expect(Value.Check(InstitutionUser, { ...user, state: "deleted" })).toBe(false);
  });

  it("pages by 100 and no page number but 1 to 99999 is a query", () => {
    expect(INSTITUTION_USERS_PAGE).toBe(100);
    const query = institutionUsersGet.request.query!;
    for (const ok of [{}, { page: "1" }, { page: "99999" }, { role: "student", state: "left" }])
      expect(Value.Check(query, ok)).toBe(true);
    for (const bad of [{ page: "0" }, { page: "100000" }, { role: "app_admin" }, { x: "1" }])
      expect(Value.Check(query, bad)).toBe(false);
  });
});

describe("institution.users-search.get", () => {
  const found = {
    personId: user.personId,
    name: user.name,
    roles: user.roles,
    state: user.state,
    sameName: true,
    sameNameAndRoles: false,
  };

  it("is in ROUTES, for an institution administrator, on GET /api/v1/institution/users/search", () => {
    expect(ROUTES.map((route) => route.id)).toContain("institution.users-search.get");
    expect(institutionUsersSearchGet.access).toBe("institution_admin");
    expect(institutionUsersSearchGet.method).toBe("GET");
    expect(institutionUsersSearchGet.path).toBe("/api/v1/institution/users/search");
  });

  it("needs a name, and takes a role, a state and appointable=true, but no page", () => {
    const query = institutionUsersSearchGet.request.query!;
    const longest = "a".repeat(INSTITUTION_USERS_SEARCH_NAME_MAX);
    for (const ok of [
      { name: "ana" },
      { name: longest },
      { name: "ana", role: "teacher", state: "active", appointable: "true" },
    ])
      expect(Value.Check(query, ok), JSON.stringify(ok)).toBe(true);
    for (const bad of [
      {},
      { name: "" },
      { name: `${longest}a` },
      { name: "ana", role: "app_admin" },
      { name: "ana", state: "deleted" },
      { name: "ana", appointable: "false" },
      { name: "ana", page: "1" },
    ])
      expect(Value.Check(query, bad), JSON.stringify(bad)).toBe(false);
  });

  it("answers a person with a name and both marks, and nothing that identifies outside", () => {
    expect(Value.Check(InstitutionUserFound, found)).toBe(true);
    expect(Value.Check(InstitutionUserFound, { ...found, name: null })).toBe(false);
    for (const extra of ["email", "oib", "identifier", "lastSignInAt"])
      expect(Value.Check(InstitutionUserFound, { ...found, [extra]: "x" }), extra).toBe(false);
    for (const field of Object.keys(found)) {
      const without = Object.fromEntries(Object.entries(found).filter(([key]) => key !== field));
      expect(Value.Check(InstitutionUserFound, without), field).toBe(false);
    }
  });
});
