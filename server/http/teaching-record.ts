import type { ServerResponse } from "node:http";

import type { ActorReader, DeviceLabelReader } from "../database/index.ts";
import type {
  ActionRecorder,
  ActionRecordTeachingAction,
  ActionRecordTeachingSubjectKind,
} from "../log/index.ts";

import { withDeviceLabel } from "./device-label.ts";
import { requestIdOf } from "./request-id.ts";

/**
 * KONZ-NASTAVA-SRV: an accepted action of teaching as one row of the action
 * record (public.action_record, KONZ-ZAPIS-SRV), after its answer is sent.
 *
 * The routes of teaching know the session token, not the account: the account
 * is read from app.current_actor() for the same token (the session the action
 * was just accepted for), the role is teacher (every such route is the
 * teacher's of the course, access course_teacher) and the request id is the
 * response's. The subject id is passed as the route has it: an assignment id
 * in lower case, a work id as stored (evidence.document.id is text; a work id
 * that is not a lowercase UUID is refused by the record's check, so it is not
 * recorded). The answer never waits for the record and a failure never
 * reaches the caller: a session closed in between, a failed read or a failed
 * store loses only that row, as for the operator console. Nothing of the
 * action's content (a grade, a date, a text) enters the row.
 */
export type TeachingRecord = (
  token: string,
  response: ServerResponse,
  action: ActionRecordTeachingAction,
  subjectKind: ActionRecordTeachingSubjectKind,
  /** One subject, or the subjects of one bulk action: one row each, the account read once. */
  subjectIds: string | readonly string[],
) => void;

/** Records nothing: where the logs database is not set, and in tests that do not look. */
export const NO_TEACHING_RECORD: TeachingRecord = () => undefined;

/** The record of teaching over the session's actor and the action recorder; none without one. */
export function teachingRecordFor(
  actors: Pick<ActorReader, "currentActor">,
  record: ActionRecorder | undefined,
  /** KONZ-UREDJAJ-TRAJNI-SRV: the label stored on the session; v1 without it. */
  deviceLabels?: DeviceLabelReader,
): TeachingRecord {
  if (record === undefined) return NO_TEACHING_RECORD;
  return (token, response, action, subjectKind, subjectIds) => {
    const subjects = typeof subjectIds === "string" ? [subjectIds] : [...new Set(subjectIds)];
    if (subjects.length === 0) return;
    const requestId = requestIdOf(response);
    // KONZ-UREDJAJ-TRAJNI-SRV: from where, the device, as for the console's actions.
    // The actor's read is part of the held work, so the drain waits for it too.
    withDeviceLabel(
      deviceLabels,
      token,
      (device) =>
        Promise.resolve()
          .then(() => actors.currentActor(token))
          .then(({ userId }) => {
            if (userId === null) return;
            for (const subjectId of subjects) {
              record({
                actorKind: "account",
                actorId: userId.toLowerCase(),
                actorRole: "teacher",
                action,
                subjectKind,
                subjectId,
                requestId,
                deviceLabel: device,
              });
            }
          })
          .catch(() => undefined),
      record,
    );
  };
}
