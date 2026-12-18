import { expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { accessListRowOf, compareAccessListRows, createAccessListReader } from "./index.ts";

// PRISTUP-POPIS-SRV: the reader of the access list. The database answer is
// stubbed; who may read is pgTAP 391. Every name is invented.
const IVA = "00000000-0000-4000-8000-0000000000a1";
const INSTITUTION = "00000000-0000-4000-8000-00000000000a";
const dbError = (code: string) => Object.assign(new Error(code), { code });

const raw = (over: Record<string, unknown> = {}) => ({
  personId: IVA,
  givenName: "Iva",
  familyName: "Admin",
  role: "admin",
  grantedAt: new Date("2026-09-01T08:00:00.000Z"),
  grantedBy: null,
  grantedByGivenName: null,
  grantedByFamilyName: null,
  ...over,
});

function readerOf(rows: unknown[] | Error) {
  const withActor: WithActor = (_token, run) => {
    if (rows instanceof Error) return Promise.reject(rows);
    return run({
      query: (text: string) =>
        Promise.resolve({
          rows: text.includes("app.current_actor()")
            ? [{ userId: IVA, institutionId: INSTITUTION }]
            : rows,
        }),
    } as ActorTransaction);
  };
  return createAccessListReader(withActor);
}

it("sorts by role, then family and given name in Croatian order, nameless last, then id", async () => {
  const at = (id: string, role: string, given: string | null, family: string | null) =>
    raw({ personId: id, role, givenName: given, familyName: family });
  const a = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
  const result = await readerOf([
    at(a(1), "teacher", null, null),
    at(a(2), "teacher", "Ana", "Šimić"),
    at(a(3), "teacher", "Ana", "Sabo"),
    at(a(4), "teacher", "Ana", "Čar"),
    at(a(5), "teacher", "Zora", "Čar"),
    at(a(6), "network_engineer", "Marko", "Mrežić"),
    at(a(7), "admin", "Iva", "Admin"),
    at(a(0), "teacher", null, null),
  ]).read("token");
  expect(result.status).toBe("ok");
  if (result.status !== "ok") return;
  expect(result.entries.map((entry) => entry.personId)).toEqual([
    a(7),
    a(6),
    // č sorts after c and before d, š after s, in the Croatian collation.
    a(4),
    a(5),
    a(3),
    a(2),
    a(0),
    a(1),
  ]);
  expect(result.viewer).toEqual({ userId: IVA, institutionId: INSTITUTION });
});

it("maps the refusals of the database and any other fault", async () => {
  expect(await readerOf(dbError("ZD401")).read("t")).toEqual({ status: "unauthenticated" });
  expect(await readerOf(dbError("ZD403")).read("t")).toEqual({ status: "forbidden" });
  expect(await readerOf(new Error("down")).read("t")).toEqual({ status: "unavailable" });
});

it("refuses a row it cannot vouch for", () => {
  expect(accessListRowOf(raw())).toMatchObject({ role: "admin", grantedBy: null });
  expect(accessListRowOf(raw({ role: "student" }))).toBeUndefined();
  expect(accessListRowOf(raw({ personId: "x" }))).toBeUndefined();
  expect(accessListRowOf(raw({ familyName: null }))).toBeUndefined();
  expect(accessListRowOf(raw({ grantedAt: null }))).toBeUndefined();
  expect(accessListRowOf(raw({ grantedByGivenName: "Iva", grantedByFamilyName: "Admin" }))).toBe(
    undefined,
  );
  expect(accessListRowOf(raw({ grantedBy: "x" }))).toBeUndefined();
  const named = accessListRowOf(
    raw({ grantedBy: IVA, grantedByGivenName: "Iva", grantedByFamilyName: "Admin" }),
  );
  expect(named?.grantedBy).toEqual({
    personId: IVA,
    name: { givenName: "Iva", familyName: "Admin" },
  });
  expect(compareAccessListRows(named!, named!)).toBe(0);
});
