// SRV-LEKTA-ZAHTJEV-USTANOVE (migration 20261223340000_lekta_faculty_request.sql): the port of
// Lekta's waiting list. Every read and write goes through an RPC, never the table, and the
// account comes only from the session. The database decides who may: any signed-in account
// sends a request (at most three a UTC day); only the application administrator reads the list.
//
// Refusals are outcomes, never thrown: ZD401 unauthorized; ZD403 forbidden (the list);
// ZD422 invalid_input; ZD429 too_many_attempts. Anything else is thrown, and so is an answer of
// another shape.
import type { WithActor } from "../index.ts";

export type LektaFacultyRequestInput = {
  readonly facultyName: string;
  readonly studyName?: string | null;
  /** ARH-S9b: one per press of the button; a used key stores nothing more. */
  readonly requestKey?: string | undefined;
};
export type LektaFacultyRequestGroup = {
  readonly facultyName: string;
  readonly studyName: string | null;
  readonly requestCount: number;
  readonly firstRequestedOn: string;
  readonly lastRequestedOn: string;
};

type Unauthorized = { readonly status: "unauthorized" };
export type LektaFacultyRequestSend =
  | { readonly status: "sent" }
  | Unauthorized
  | { readonly status: "invalid_input" | "too_many_attempts" };
export type LektaFacultyRequestRead =
  | { readonly status: "listed"; readonly requests: readonly LektaFacultyRequestGroup[] }
  | Unauthorized
  | { readonly status: "forbidden" };

export type LektaFacultyRequests = {
  send(token: string, input: LektaFacultyRequestInput): Promise<LektaFacultyRequestSend>;
  list(token: string): Promise<LektaFacultyRequestRead>;
};

const SEND_SQL = "SELECT institution.submit_lekta_faculty_request($1::text, $2::text)";
const SEND_WITH_KEY_SQL =
  "SELECT institution.submit_lekta_faculty_request_with_key($1::uuid, $2::text, $3::text)";
const LIST_SQL = `SELECT faculty_name AS "facultyName", study_name AS "studyName", request_count AS "requestCount",
  to_char(first_requested_on, 'YYYY-MM-DD') AS "firstRequestedOn",
  to_char(last_requested_on, 'YYYY-MM-DD') AS "lastRequestedOn"
  FROM institution.lekta_faculty_requests()`;

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

type Row = Record<string, unknown>;

/** One row as a group of the list, checked; any other shape throws. */
export function requestGroupOf(row: Row | undefined): LektaFacultyRequestGroup {
  if (
    row === undefined ||
    typeof row.facultyName !== "string" ||
    row.facultyName === "" ||
    !(row.studyName === null || (typeof row.studyName === "string" && row.studyName !== "")) ||
    typeof row.requestCount !== "number" ||
    !Number.isSafeInteger(row.requestCount) ||
    row.requestCount < 1 ||
    typeof row.firstRequestedOn !== "string" ||
    !DAY.test(row.firstRequestedOn) ||
    typeof row.lastRequestedOn !== "string" ||
    !DAY.test(row.lastRequestedOn)
  ) {
    throw new Error("lektaFacultyRequests: malformed row");
  }
  return {
    facultyName: row.facultyName,
    studyName: row.studyName as string | null,
    requestCount: row.requestCount,
    firstRequestedOn: row.firstRequestedOn,
    lastRequestedOn: row.lastRequestedOn,
  };
}

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

export function createLektaFacultyRequests(withActor: WithActor): LektaFacultyRequests {
  return {
    async send(token, input) {
      try {
        await withActor(token, async (tx) => {
          const content = [input.facultyName, input.studyName ?? null];
          if (input.requestKey === undefined) await tx.query(SEND_SQL, content);
          else await tx.query(SEND_WITH_KEY_SQL, [input.requestKey, ...content]);
        });
        return { status: "sent" };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD422") return { status: "invalid_input" };
        if (code === "ZD429") return { status: "too_many_attempts" };
        throw error;
      }
    },
    async list(token) {
      try {
        const requests = await withActor(token, async (tx) =>
          (await tx.query<Row>(LIST_SQL)).rows.map((row) => requestGroupOf(row)),
        );
        return { status: "listed", requests };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "forbidden" };
        throw error;
      }
    },
  };
}
