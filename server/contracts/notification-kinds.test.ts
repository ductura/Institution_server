// SRV-OBAV-ARHIVA-MENTOR: parity of the kinds that may be archived, snoozed and restored with the
// lists that give the state. institution.own_notification_for_update (the newest migration that
// defines it) names the allowed kinds; each of them must be given by one of the five lists, and
// each of those lists must carry archivedAt and snoozedUntil. A kind added later fails here until
// its list gives the state and the allowed list names it.
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { NOTIFICATION_KINDS, ROUTES } from "./index.ts";

type Schema = {
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  const?: unknown;
};

const MIGRATIONS = new URL("../../db/main/migrations/", import.meta.url);

/** The kinds named by the newest body of own_notification_for_update, in its order. */
function allowedKinds(): string[] {
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of files.reverse()) {
    const up = readFileSync(new URL(name, MIGRATIONS), "utf8").split("-- migrate:down")[0]!;
    const at = up.indexOf("FUNCTION institution.own_notification_for_update(");
    if (at < 0) continue;
    const list = /n\.kind IN \(([^)]*)\)/.exec(up.slice(at));
    if (list === null) throw new Error(`${name}: no allowed list in own_notification_for_update`);
    return [...list[1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
  }
  throw new Error("no migration defines own_notification_for_update");
}

/** The notification schema of a list route's 200 answer. */
function itemOf(id: string): Schema {
  const route = ROUTES.find((r) => r.id === id);
  const body = route?.responses.find((r) => r.status === 200)?.body as Schema | undefined;
  const item = body?.properties?.notifications?.items;
  if (item === undefined) throw new Error(`${id}: no notifications list`);
  return item;
}

const kindsIn = (schema: Schema | undefined): string[] =>
  schema === undefined
    ? []
    : schema.anyOf !== undefined
      ? schema.anyOf.flatMap(kindsIn)
      : typeof schema.const === "string"
        ? [schema.const]
        : [];

// The five lists that read the state with withStates, and the kinds each gives; a list without a
// kind field gives exactly one kind.
const LISTS: readonly (readonly [string, string | null])[] = [
  ["notifications.list.get", null],
  ["notifications.returned-for-revision.list.get", "returned_for_revision"],
  ["notifications.messages-and-slots.list.get", null],
  ["notifications.questionnaires.list.get", null],
  ["notifications.mentorship-opened.list.get", "mentorship_opened"],
];

describe("the kinds that keep an archive and a snooze", () => {
  it("are the kinds of the store, mentorship_opened included, in the fixed order", () => {
    expect(allowedKinds()).toEqual([...NOTIFICATION_KINDS]);
    expect(allowedKinds()).toContain("mentorship_opened");
  });

  it("are exactly the kinds the five lists give, each list with archivedAt and snoozedUntil", () => {
    const given = LISTS.flatMap(([id, only]) => {
      const item = itemOf(id);
      expect(Object.keys(item.properties ?? {}), id).toEqual(
        expect.arrayContaining(["archivedAt", "snoozedUntil"]),
      );
      return only === null ? kindsIn(item.properties?.kind) : [only];
    });
    expect([...given].sort()).toEqual([...allowedKinds()].sort());
    expect(new Set(given).size).toBe(given.length);
  });
});
