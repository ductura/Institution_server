// SRV-V19-RECENZIJA-RUTE (Ductus#2055; val 19): the adapter of the peer review.
// Every call is one withActor transaction with the app.* RPCs of peer review
// and its optional moderation. The client never writes a table. Who may do what
// is decided by the RPCs from the relation (student enrolled, teacher of the
// course), never from a role alone; another's, an unknown and a malformed
// assignment, task or review all come back as ZD404. The allocation is the
// database's alone (seeded by the round id); nothing here allocates. A ZD409
// keeps its message (already_allocated, too_few_submissions, closed,
// already_reviewed, conflict): the route turns it into the reason it names.
import {
  anonymousBlocks,
  anonymousReview,
  anonymousRubrics,
  calibrationCompared,
  calibrationLevels,
  compareByName,
  type PeerReviewBlockRow,
  type PeerReviewReceivedRow,
} from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

type RoundRow = {
  moderated: boolean;
  roundId: string | null;
  opensAt: Date | null;
  dueAt: Date | null;
  reviewsPerStudent: number | null;
  rubrics: unknown;
  allocatedAt: Date | null;
};
type RoundStateRow = RoundRow & { state: string; submittedWorks: number; minSubmissions: number };
type Moderation = "awaiting" | "returned" | "approved";
type TaskRow = {
  roundState: string;
  taskId: string | null;
  taskState: string | null;
  dueAt: Date | null;
  moderated: boolean;
  moderation: Moderation | null;
  reason: string | null;
  response: string | null;
  reviewId: string | null;
  byRubric: { key: string; label: string; text: string }[] | null;
  general: string | null;
};
type WorkRow = PeerReviewBlockRow & { rubrics: unknown };
type ReceivedRow = PeerReviewReceivedRow & { moderated: boolean; response: string | null };
type DetailRow = PeerReviewReceivedRow & {
  moderation: Moderation;
  reason: string | null;
  response: string | null;
};
type OverviewRow = {
  moderated: boolean;
  moderation: Moderation | null;
  reviewId: string | null;
  reviewerId: string;
  reviewerGivenName: string | null;
  reviewerFamilyName: string | null;
  authorId: string;
  authorGivenName: string | null;
  authorFamilyName: string | null;
  state: string;
};

const ROUND_COLUMNS = `round_id AS "roundId", opens_at AS "opensAt", due_at AS "dueAt",
  reviews_per_student AS "reviewsPerStudent", rubrics, moderated`;
const SET_ROUND = `SELECT ${ROUND_COLUMNS}, NULL::timestamptz AS "allocatedAt"
  FROM app.set_peer_review_round_v2($1::uuid, $2::timestamptz, $3::timestamptz, $4::integer, $5::jsonb, $6::boolean)`;
const GET_ROUND = `SELECT ${ROUND_COLUMNS}, allocated_at AS "allocatedAt", state,
  submitted_works AS "submittedWorks", min_submissions AS "minSubmissions"
  FROM app.peer_review_round_v2($1::uuid)`;
const ALLOCATE = `SELECT app.allocate_peer_review($1::uuid) AS allocated`;
const OVERVIEW = `SELECT review_id AS "reviewId", reviewer_id AS "reviewerId",
  reviewer_given_name AS "reviewerGivenName", reviewer_family_name AS "reviewerFamilyName",
  author_id AS "authorId", author_given_name AS "authorGivenName",
  author_family_name AS "authorFamilyName", state, moderated, moderation
  FROM app.peer_review_overview_v2($1::uuid)`;
const REVIEW_COLUMNS = `review_id AS "reviewId", by_rubric AS "byRubric", general,
  submitted_at AS "submittedAt"`;
const DETAIL = `SELECT ${REVIEW_COLUMNS}, moderation, reason, response
  FROM app.peer_review_detail($1::uuid, $2::uuid)`;
const MODERATE = `SELECT app.moderate_peer_review($1::uuid, $2::uuid, $3::text, $4::text) AS "reviewId"`;
const RESPOND = `SELECT app.respond_peer_review($1::uuid, $2::uuid, $3::text) AS "reviewId"`;
const WITHDRAW = `SELECT app.withdraw_peer_review($1::uuid, $2::uuid, $3::text) AS "reviewId"`;
const TASK_COLUMNS = `round_state AS "roundState", task_id AS "taskId", task_state AS "taskState",
  due_at AS "dueAt", moderated, moderation, reason, response,
  review_id AS "reviewId", by_rubric AS "byRubric", general`;
const TASKS = `SELECT ${TASK_COLUMNS} FROM app.peer_review_tasks_v2($1::uuid)`;
const TASK_INFO = `SELECT ${TASK_COLUMNS} FROM app.peer_review_task_info($1::uuid)`;
const WORK = `SELECT rubrics, ord, kind, body FROM app.peer_review_work($1::uuid)`;
const ADD_REVIEW = `SELECT app.add_peer_review_v2($1::uuid, $2::jsonb, $3::text, $4::uuid) AS "reviewId"`;
const RECEIVED = `SELECT ${REVIEW_COLUMNS}, moderated, response FROM app.peer_reviews_received_v2($1::uuid)`;

const ADD_SAMPLE = `SELECT app.add_peer_review_calibration_sample($1::uuid, $2::text, $3::text, $4::jsonb) AS "sampleId"`;
const ADD_SAMPLE_WITH_KEY = `SELECT app.add_peer_review_calibration_sample_with_key(
  $1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb) AS "sampleId"`;
const SAMPLES = `SELECT sample_id AS "sampleId", ord, title, body, rubrics, own_levels AS "ownLevels",
  teacher_levels AS "teacherLevels", deviation FROM app.peer_review_calibration_samples($1::uuid)`;
const RATE_SAMPLE = `SELECT sample_id AS "sampleId", own_levels AS "ownLevels",
  teacher_levels AS "teacherLevels", deviation FROM app.rate_peer_review_calibration($1::uuid, $2::uuid, $3::jsonb)`;
const USEFULNESS_RECEIVED = `SELECT task_id AS "taskId", level FROM app.peer_review_usefulness_received($1::uuid)`;
const RATE_USEFULNESS = `SELECT app.rate_peer_review_usefulness($1::uuid, $2::uuid, $3::integer) AS "reviewId"`;
const CALIBRATION_OVERVIEW = `SELECT part, sample_id AS "sampleId", ord, title, body,
  teacher_levels AS "teacherLevels", reviewer_id AS "reviewerId", reviewer_given_name AS "reviewerGivenName",
  reviewer_family_name AS "reviewerFamilyName", own_levels AS "ownLevels", deviation,
  review_id AS "reviewId", level FROM app.peer_review_calibration_overview($1::uuid)`;

type SampleRow = {
  sampleId: string;
  ord: number;
  title: string;
  body: string;
  rubrics: unknown;
  ownLevels: unknown;
  teacherLevels: unknown;
  deviation: unknown;
};
type CalibrationRow = {
  part: "sample" | "calibration" | "usefulness";
  sampleId: string | null;
  title: string | null;
  body: string | null;
  teacherLevels: unknown;
  reviewerId: string | null;
  reviewerGivenName: string | null;
  reviewerFamilyName: string | null;
  ownLevels: unknown;
  deviation: unknown;
  reviewId: string | null;
  level: number | null;
};

function text(value: string | null, what: string): string {
  if (value === null) throw new Error(`peer review calibration without ${what}`);
  return value;
}

const instant = (value: Date | null, what: string): string => {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new Error(`peer review ${what} without a time`);
  }
  return value.toISOString();
};

function roundOf(row: RoundRow) {
  if (row.roundId === null) return null;
  return {
    ...(row.moderated ? { moderated: true } : {}),
    roundId: row.roundId,
    opensAt: instant(row.opensAt, "round"),
    dueAt: instant(row.dueAt, "round"),
    reviewsPerStudent: row.reviewsPerStudent,
    rubrics: anonymousRubrics(row.rubrics),
    allocatedAt: row.allocatedAt === null ? null : instant(row.allocatedAt, "allocation"),
  };
}

// Only the assigned reviewer sees a returned attempt and its private reason.
// Project every field, including nested rubric items, to keep both students anonymous.
function taskDetails(row: TaskRow) {
  if (!row.moderated) return {};
  return {
    moderated: true,
    moderation: row.moderation,
    reason: row.reason,
    response: row.response,
    reviewId: row.reviewId,
    byRubric: row.byRubric?.map(({ key, label, text }) => ({ key, label, text })) ?? null,
    general: row.general,
  };
}

function personOf(id: string, givenName: string | null, familyName: string | null) {
  // A person without a name is a broken record, not an anonymous one: 503.
  if (givenName === null || familyName === null)
    throw new Error("peer review person without a name");
  return { id, givenName, familyName };
}

function one<T>(rows: readonly T[], what: string): T {
  if (rows.length !== 1 || rows[0] === undefined) throw new Error(`missing peer review ${what}`);
  return rows[0];
}

export function createPeerReviewStore(withActor: WithActor) {
  return {
    setRound: (
      token: string,
      assignmentId: string,
      input: {
        opensAt: string;
        dueAt: string;
        reviewsPerStudent: number;
        moderated?: boolean;
        rubrics: readonly { key: string; label: string }[];
      },
    ) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<RoundRow>(SET_ROUND, [
          assignmentId,
          input.opensAt,
          input.dueAt,
          input.reviewsPerStudent,
          JSON.stringify(input.rubrics.map(({ key, label }) => ({ key, label }))),
          // NULL keeps an existing mode on edits from older clients.
          input.moderated ?? null,
        ]);
        return { round: roundOf(one(rows, "round")) };
      }),
    round: (token: string, assignmentId: string) =>
      withActor(token, async (tx) => {
        const row = one((await tx.query<RoundStateRow>(GET_ROUND, [assignmentId])).rows, "round");
        return {
          round: roundOf(row),
          state: row.state,
          submittedWorks: row.submittedWorks,
          minSubmissions: row.minSubmissions,
        };
      }),
    allocate: (token: string, assignmentId: string) =>
      withActor(token, async (tx) => {
        const row = one(
          (await tx.query<{ allocated: number }>(ALLOCATE, [assignmentId])).rows,
          "allocation",
        );
        return { allocated: row.allocated };
      }),
    overview: (token: string, assignmentId: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<OverviewRow>(OVERVIEW, [assignmentId]);
        const allocations = rows.map((row) => ({
          ...(row.moderated ? { moderated: true, moderation: row.moderation } : {}),
          reviewId: row.reviewId,
          reviewer: personOf(row.reviewerId, row.reviewerGivenName, row.reviewerFamilyName),
          author: personOf(row.authorId, row.authorGivenName, row.authorFamilyName),
          state: row.state,
        }));
        // The order of the names (reviewer, then author), never of an amount or a quality.
        allocations.sort(
          (a, b) => compareByName(a.reviewer, b.reviewer) || compareByName(a.author, b.author),
        );
        return { allocations };
      }),
    detail: (token: string, assignmentId: string, reviewId: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<DetailRow>(DETAIL, [assignmentId, reviewId]);
        const row = one(rows, "attempt");
        return {
          ...anonymousReview(row),
          moderation: row.moderation,
          reason: row.reason,
          response: row.response,
        };
      }),
    moderate: (
      token: string,
      assignmentId: string,
      reviewId: string,
      input: { action: "approve" } | { action: "return"; reason: string },
    ) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<{ reviewId: string }>(MODERATE, [
          assignmentId,
          reviewId,
          input.action,
          input.action === "return" ? input.reason : null,
        ]);
        return { reviewId: one(rows, "moderation").reviewId };
      }),
    respond: (token: string, assignmentId: string, reviewId: string, response: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<{ reviewId: string }>(RESPOND, [
          assignmentId,
          reviewId,
          response,
        ]);
        return { reviewId: one(rows, "response").reviewId };
      }),
    withdraw: (token: string, assignmentId: string, reviewId: string, reason: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<{ reviewId: string }>(WITHDRAW, [
          assignmentId,
          reviewId,
          reason,
        ]);
        return { reviewId: one(rows, "withdrawal").reviewId };
      }),
    tasks: (token: string, assignmentId: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<TaskRow>(TASKS, [assignmentId]);
        const state = rows[0]?.roundState ?? "none";
        const tasks = rows
          .filter((row) => row.taskId !== null)
          .map((row) => ({
            taskId: row.taskId!,
            state: row.taskState,
            dueAt: instant(row.dueAt, "task"),
            ...taskDetails(row),
          }));
        return { state, tasks };
      }),
    work: (token: string, taskId: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<WorkRow>(WORK, [taskId]);
        // Every row carries the same rubrics; a work with no block is one row with a null ord.
        const first = rows[0];
        if (first === undefined) throw new Error("missing peer review work");
        const info = one((await tx.query<TaskRow>(TASK_INFO, [taskId])).rows, "task");
        return {
          ...taskDetails(info),
          rubrics: anonymousRubrics(first.rubrics),
          document: { blocks: anonymousBlocks(rows) },
        };
      }),
    addReview: (
      token: string,
      taskId: string,
      input: {
        byRubric: readonly { key: string; text: string }[];
        general?: string;
        previousReviewId?: string;
      },
    ) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<{ reviewId: string }>(ADD_REVIEW, [
          taskId,
          JSON.stringify(input.byRubric.map(({ key, text }) => ({ key, text }))),
          input.general ?? null,
          input.previousReviewId ?? null,
        ]);
        return { reviewId: one(rows, "review").reviewId };
      }),
    received: (token: string, assignmentId: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<ReceivedRow>(RECEIVED, [assignmentId]);
        const reviews = rows.map((row) => ({
          ...anonymousReview(row),
          ...(row.moderated ? { moderated: true, response: row.response } : {}),
        }));
        return { reviews };
      }),
    addCalibrationSample: (
      token: string,
      assignmentId: string,
      input: {
        title: string;
        text: string;
        levels: readonly { key: string; level: number }[];
        /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
        requestKey?: string | undefined;
      },
    ) =>
      withActor(token, async (tx) => {
        const levels = Object.fromEntries(input.levels.map(({ key, level }) => [key, level]));
        // Repeated keys would silently collapse into one: refuse them as invalid input.
        if (Object.keys(levels).length !== input.levels.length) {
          throw Object.assign(new Error("invalid input"), { code: "ZD422" });
        }
        const content = [input.title, input.text, JSON.stringify(levels)];
        const { rows } =
          input.requestKey === undefined
            ? await tx.query<{ sampleId: string }>(ADD_SAMPLE, [assignmentId, ...content])
            : await tx.query<{ sampleId: string }>(ADD_SAMPLE_WITH_KEY, [
                assignmentId,
                input.requestKey,
                ...content,
              ]);
        return { sampleId: one(rows, "sample").sampleId };
      }),
    calibrationOverview: (token: string, assignmentId: string) =>
      withActor(token, async (tx) => {
        const round = one((await tx.query<RoundStateRow>(GET_ROUND, [assignmentId])).rows, "round");
        const rubrics = round.roundId === null ? [] : anonymousRubrics(round.rubrics);
        const { rows } = await tx.query<CalibrationRow>(CALIBRATION_OVERVIEW, [assignmentId]);
        const reviewerOf = (row: CalibrationRow) =>
          personOf(text(row.reviewerId, "reviewer"), row.reviewerGivenName, row.reviewerFamilyName);
        const teacherOf = new Map(
          rows
            .filter((row) => row.part === "sample")
            .map((row) => [row.sampleId, row.teacherLevels]),
        );
        return {
          rubrics,
          samples: rows
            .filter((row) => row.part === "sample")
            .map((row) => ({
              sampleId: text(row.sampleId, "sample"),
              title: text(row.title, "title"),
              text: text(row.body, "text"),
              levels: calibrationLevels(rubrics, row.teacherLevels),
            })),
          // The order of the database: sample, then the reviewer's name. Never an amount.
          ratings: rows
            .filter((row) => row.part === "calibration")
            .map((row) => ({
              sampleId: text(row.sampleId, "sample"),
              reviewer: reviewerOf(row),
              rated:
                row.ownLevels === null
                  ? null
                  : {
                      levels: calibrationCompared(
                        rubrics,
                        row.ownLevels,
                        teacherOf.get(row.sampleId),
                        row.deviation,
                      ),
                    },
            })),
          usefulness: rows
            .filter((row) => row.part === "usefulness")
            .map((row) => ({
              reviewId: text(row.reviewId, "review"),
              reviewer: reviewerOf(row),
              level: row.level,
            })),
        };
      }),
    calibration: (token: string, assignmentId: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<SampleRow>(SAMPLES, [assignmentId]);
        const usefulness = (
          await tx.query<{ taskId: string; level: number }>(USEFULNESS_RECEIVED, [assignmentId])
        ).rows;
        return {
          samples: rows.map((row) => {
            const rubrics = anonymousRubrics(row.rubrics);
            return {
              sampleId: row.sampleId,
              title: row.title,
              text: row.body,
              rubrics,
              rated:
                row.ownLevels === null
                  ? null
                  : {
                      levels: calibrationCompared(
                        rubrics,
                        row.ownLevels,
                        row.teacherLevels,
                        row.deviation,
                      ),
                    },
            };
          }),
          usefulness: usefulness.map(({ taskId, level }) => ({ taskId, level })),
        };
      }),
    rateCalibration: (
      token: string,
      assignmentId: string,
      sampleId: string,
      input: { levels: readonly { key: string; level: number }[] },
    ) =>
      withActor(token, async (tx) => {
        const levels = Object.fromEntries(input.levels.map(({ key, level }) => [key, level]));
        if (Object.keys(levels).length !== input.levels.length) {
          throw Object.assign(new Error("invalid input"), { code: "ZD422" });
        }
        const row = one(
          (
            await tx.query<Omit<SampleRow, "ord" | "title" | "body" | "rubrics">>(RATE_SAMPLE, [
              assignmentId,
              sampleId,
              JSON.stringify(levels),
            ])
          ).rows,
          "calibration rating",
        );
        // The levels come back in the order of the keys the caller sent, which the
        // database has checked to be exactly the rubrics of the round.
        const rubrics = input.levels.map(({ key }) => ({ key }));
        return {
          sampleId: row.sampleId,
          levels: calibrationCompared(rubrics, row.ownLevels, row.teacherLevels, row.deviation),
        };
      }),
    rateUsefulness: (token: string, assignmentId: string, reviewId: string, rating: number) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<{ reviewId: string }>(RATE_USEFULNESS, [
          assignmentId,
          reviewId,
          rating,
        ]);
        return { reviewId: one(rows, "usefulness").reviewId };
      }),
  };
}
