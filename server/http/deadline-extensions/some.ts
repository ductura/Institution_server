// NF-N-SKUPNO-SRV (Ductus#2064): POST /api/v1/teacher/assignments/{assignmentId}/deadline-extensions/some
// (teacher.deadline-extension-some.post): the teacher of the assignment extends its deadline for
// the students it names (scope some), each with a record of scope one. The edge is the one of the
// teacher's actions on several students or works (server/http/return-for-revision/bulk.ts); the rules are
// the port's (server/database/deadline-extensions/some.ts). A refusal of the port is 404 for the
// whole request and nothing is written; its invalid_input is 422.
import type { DeadlineExtensionsSome } from "../../database/index.ts";
import { NO_TEACHING_RECORD, type Route, type TeachingRecord } from "../index.ts";
import { bulkRoute, type AccountOf } from "../return-for-revision/index.ts";

type SomeSent = {
  requestKey: string;
  scope: "some";
  studentIds: string[];
  dueAt: string;
  reasonId: string;
};

/** Whether an answer of the route extended the deadline of at least one student. */
export function anyExtended(body: unknown): boolean {
  const items = (body as { items?: unknown } | null)?.items;
  return (
    Array.isArray(items) &&
    items.some((item: unknown) => (item as { outcome?: unknown } | null)?.outcome === "extended")
  );
}

const lower = (ids: readonly string[]) => ids.map((id) => id.toLowerCase());

export function createDeadlineExtensionSomeRoute(
  port: DeadlineExtensionsSome,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
  accountOf?: AccountOf,
): Route {
  return bulkRoute<SomeSent>({
    accountOf,
    contractId: "teacher.deadline-extension-some.post",
    idsOf: (sent) => lower(sent.studentIds),
    canonical: (sent) => [lower(sent.studentIds), sent.dueAt, sent.reasonId],
    async run(token, assignmentId, sent) {
      const result = await port.addForSome(token, {
        assignmentId,
        studentIds: lower(sent.studentIds),
        dueAt: sent.dueAt,
        reasonId: sent.reasonId,
      });
      switch (result.status) {
        case "added":
          return { status: 200, body: { items: result.items } };
        case "invalid_input":
          return { status: 422, code: "invalid_input" };
        case "unauthorized":
          return { status: 401, code: "unauthorized" };
        case "not_found":
          return { status: 404, code: "not_found" };
      }
    },
    // KONZ-NASTAVA-SRV: the due date of the assignment moved for at least one named student;
    // an answer where every student was skipped (not_later) moved nothing and records nothing.
    after(token, response, assignmentId, body) {
      if (anyExtended(body)) {
        recordTeaching(token, response, "deadline_changed", "assignment", assignmentId);
      }
    },
  });
}
