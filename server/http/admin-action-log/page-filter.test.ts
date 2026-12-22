import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  ADMIN_ACTION_KINDS,
  ADMIN_ACTION_KINDS_SECOND,
  ADMIN_ACTOR_ROLES,
  AdminActionEntry,
  AdminActionPageEntry,
  adminActionsPageGet,
  adminActionsSecondPageGet,
} from "../../contracts/index.ts";

import { pageFilterOf, secondPageFilterOf } from "./index.ts";

// NF-A-DNEVNIK-IMENA-SRV: the query of institution.admin-actions.page.get and
// the shape of an entry with who acted. Every name is invented.
describe("pageFilterOf", () => {
  it("reads no query as the first page of everything", () => {
    expect(pageFilterOf("")).toEqual({ action: null, from: null, to: null, offset: 0, limit: 50 });
  });

  it("reads every parameter", () => {
    expect(
      pageFilterOf(
        "action=hold_placed&since=2026-11-01T00:00:00.000Z&until=2026-11-02T00:00:00.000Z&page=3",
      ),
    ).toEqual({
      action: "hold_placed",
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-11-02T00:00:00.000Z",
      offset: 100,
      limit: 50,
    });
  });

  it("takes every published kind and only those", () => {
    for (const kind of ADMIN_ACTION_KINDS)
      expect(pageFilterOf(`action=${kind}`)?.action).toBe(kind);
    expect(pageFilterOf("action=roster_import_confirmed")).toBeUndefined();
    expect(pageFilterOf("action=")).toBeUndefined();
  });

  it("the second version takes every kind of the log, the first refuses the new ones", () => {
    for (const kind of ADMIN_ACTION_KINDS_SECOND) {
      expect(secondPageFilterOf(`action=${kind}`)?.action).toBe(kind);
      const published = (ADMIN_ACTION_KINDS as readonly string[]).includes(kind);
      expect(pageFilterOf(`action=${kind}`)?.action).toBe(published ? kind : undefined);
    }
    expect(secondPageFilterOf("action=student_named")).toBeUndefined();
  });

  it("takes since or until alone", () => {
    expect(pageFilterOf("since=2026-11-01T00:00:00.000Z")?.to).toBeNull();
    expect(pageFilterOf("until=2026-11-01T00:00:00.000Z")?.from).toBeNull();
  });

  it.each([
    "page=0",
    "page=01",
    "page=100000",
    "page=1.5",
    "page=",
    "page=1&page=1",
    "since=2026-11-01T00:00:00Z",
    "since=2026-13-01T00:00:00.000Z",
    "until=2026-02-29T00:00:00.000Z",
    "since=0000-01-01T00:00:00.000Z",
    "since=2026-11-02T00:00:00.000Z&until=2026-11-01T00:00:00.000Z",
    "since=2026-11-01T00:00:00.000Z&until=2026-11-01T00:00:00.000Z",
    "before=2026-11-01T00:00:00.000Z",
    "from=2026-11-01T00:00:00.000Z",
    "to=2026-11-01T00:00:00.000Z",
    "toString=1",
    "__proto__=1",
  ])("refuses %s", (search) => {
    expect(pageFilterOf(search)).toBeUndefined();
  });

  it("accepts the highest page and agrees with the contract's own pattern", () => {
    expect(pageFilterOf("page=99999")?.offset).toBe(99_998 * 50);
    const query = adminActionsPageGet.request.query!;
    for (const page of ["1", "99999", "0", "100000", "01"]) {
      expect(Value.Check(query, { page }), page).toBe(pageFilterOf(`page=${page}`) !== undefined);
    }
  });
});

describe("secondPageFilterOf: who acted", () => {
  const byName = (actorName: string) =>
    secondPageFilterOf(new URLSearchParams({ actorName }).toString());

  it("filters by nobody without a query", () => {
    expect(secondPageFilterOf("")).toEqual({
      action: null,
      from: null,
      to: null,
      offset: 0,
      limit: 50,
      actorRole: null,
      actorName: null,
    });
  });

  it("takes every role of the answer and only those", () => {
    for (const role of ADMIN_ACTOR_ROLES)
      expect(secondPageFilterOf(`actorRole=${role}`)?.actorRole).toBe(role);
    for (const role of ["teacher", "OPERATOR", ""])
      expect(secondPageFilterOf(`actorRole=${role}`), role).toBeUndefined();
  });

  it.each(["iv", "Iva Izmišljena", "%_", "\\\\", "a%", "x".repeat(100), " iv "])(
    "hands the part of a name %j on as it is",
    (part) => {
      expect(byName(part)?.actorName).toBe(part);
      expect(Value.Check(adminActionsSecondPageGet.request.query!, { actorName: part })).toBe(true);
    },
  );

  it.each(["", "i", "  ", "i ", "\u0301\u0301", "i\u0301", "iv\n", "iv\u0000", "x".repeat(101)])(
    "refuses the part of a name %j",
    (part) => {
      expect(byName(part)).toBeUndefined();
    },
  );

  it("refuses a repeated name, and the first version knows neither", () => {
    expect(secondPageFilterOf("actorName=iva&actorName=iva")).toBeUndefined();
    expect(secondPageFilterOf("actorRole=operator&actorRole=operator")).toBeUndefined();
    expect(pageFilterOf("actorName=iva")).toBeUndefined();
    expect(pageFilterOf("actorRole=operator")).toBeUndefined();
  });
});

describe("the entry with who acted", () => {
  const base = {
    at: "2026-11-22T10:30:00.000Z",
    actorRole: "institution_admin",
    action: "export_approved",
    subjectRole: null,
    outcome: "completed",
  };

  it("is optional in the first route, so its old answers still pass", () => {
    expect(Value.Check(AdminActionEntry, base)).toBe(true);
    expect(Value.Check(AdminActionEntry, { ...base, actorName: "Iva Izmišljena" })).toBe(true);
    expect(Value.Check(AdminActionEntry, { ...base, actorName: null })).toBe(true);
  });

  it("is always there on a page, a name or null, never empty", () => {
    expect(Value.Check(AdminActionPageEntry, base)).toBe(false);
    expect(Value.Check(AdminActionPageEntry, { ...base, actorName: null })).toBe(true);
    expect(Value.Check(AdminActionPageEntry, { ...base, actorName: "Iva Izmišljena" })).toBe(true);
    expect(Value.Check(AdminActionPageEntry, { ...base, actorName: "" })).toBe(false);
    expect(Value.Check(AdminActionPageEntry, { ...base, actorName: "x".repeat(512) })).toBe(false);
  });

  it("names nothing else: no subject, student, work or case field", () => {
    expect(
      Value.Check(AdminActionPageEntry, { ...base, actorName: null, subjectName: "Ana" }),
    ).toBe(false);
  });
});
