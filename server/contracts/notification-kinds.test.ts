// NF-N-OBAV-SRV: the three kinds of notifications.work-events.list.get are compared with
// NOTIFICATION_KINDS_ALL (NOTIFICATION_KINDS stays as published for notifications.muted-kinds.*).
// SRV-OBAV-ARHIVA-MENTOR: parity of the kinds that may be archived, snoozed and restored with the
// lists that give the state. institution.own_notification_for_update (the newest migration that
// defines it) names the allowed kinds; each of them must be given by one of the six lists, and
// each of those lists must carry archivedAt and snoozedUntil. A kind added later fails here until
// its list gives the state and the allowed list names it.
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { NOTIFICATION_KINDS_ALL, ROUTES } from "./index.ts";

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

// The six lists that read the state with withStates, and the kinds each gives; a list without a
// kind field gives exactly one kind.
const LISTS: readonly (readonly [string, string | null])[] = [
  ["notifications.list.get", null],
  ["notifications.returned-for-revision.list.get", "returned_for_revision"],
  ["notifications.messages-and-slots.list.get", null],
  ["notifications.questionnaires.list.get", null],
  ["notifications.mentorship-opened.list.get", "mentorship_opened"],
  ["notifications.work-events.list.get", null],
  ["notifications.course-announcements.list.get", null],
  // NF-A-MENTOR-PRIJENOS-SRV: the student's notice that the mentor changed.
  ["mentorship.mentor-changes.list.get", null],
  ["notifications.assessment-objections.list.get", null],
  ["notifications.conversation-messages.list.get", null],
  // NF-S-ROK-BRISANJA-SRV: the student's notice that an own work will be deleted.
  ["notifications.retention-warnings.list.get", null],
  // NF-A-MENTOR-ZAMJENA-SRV: the student's notice that a substitute was confirmed.
  ["mentorship.substitute-notices.list.get", null],
  // NF-S-PRODULJ-OBAV: a request for a longer deadline (to the teachers) and its decision (to the student).
  ["notifications.deadline-requests.list.get", null],
  // NF-A-OBAVIJEST-SRV: an administrator's announcement to the institution.
  ["notifications.institution-announcements.list.get", null],
  // POST-SRV-SAZETAK: the digest of the caller's notifications.
  ["notifications.digest.list.get", null],
  // RUBRIKA-STATISTIKA-SRV: the student's notice that a rubric was changed after grading.
  ["notifications.rubric-changes.list.get", null],
  // ED-PREDANO-STUDENT-OSVRT-SRV: the closing review of an own work was published or withdrawn.
  ["notifications.work-conclusions.list.get", null],
];
// NF-N-OBJAVA-SRV: the kind of notifications.course-announcements.list.get is in neither
// NOTIFICATION_KINDS nor NOTIFICATION_KINDS_ALL (a wider enum in notifications.muted-kinds-*
// would break clients); the store keeps its archive and snooze all the same.
// NF-A-MENTOR-PRIJENOS-SRV: mentor_changed likewise. NF-N-PRIGOVOR-SRV: the kind of
// notifications.assessment-objections.list.get likewise. PORUKE-SRV: conversation_message likewise
// (notifications.conversation-messages.list.get). NF-S-ROK-BRISANJA-SRV: retention_warning likewise.
// NF-A-MENTOR-ZAMJENA-SRV: mentor_substitute likewise (mentorship.substitute-notices.list.get).
// NF-S-PRODULJ-OBAV: deadline_request_new and deadline_request_decided likewise
// (notifications.deadline-requests.list.get).
// NF-A-OBAVIJEST-SRV: institution_announcement likewise (notifications.institution-announcements.list.get).
// POST-SRV-SAZETAK: notification_digest likewise (notifications.digest.list.get).
// RUBRIKA-STATISTIKA-SRV: rubric_changed likewise (notifications.rubric-changes.list.get).
// ED-PREDANO-STUDENT-OSVRT-SRV: work_conclusion_published and work_conclusion_withdrawn likewise
// (notifications.work-conclusions.list.get).
const UNMUTABLE_KINDS = [
  "course_announcement",
  "mentor_changed",
  "assessment_objection",
  "conversation_message",
  "retention_warning",
  "mentor_substitute",
  "deadline_request_new",
  "deadline_request_decided",
  "institution_announcement",
  "notification_digest",
  "rubric_changed",
  "work_conclusion_published",
  "work_conclusion_withdrawn",
] as const;

describe("the kinds that keep an archive and a snooze", () => {
  it("are the kinds of the store, mentorship_opened included, in the fixed order", () => {
    expect(allowedKinds()).toEqual([...NOTIFICATION_KINDS_ALL, ...UNMUTABLE_KINDS]);
    expect(allowedKinds()).toContain("mentorship_opened");
  });

  it("are exactly the kinds the seventeen lists give, each list with archivedAt and snoozedUntil", () => {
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
