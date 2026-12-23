// The answers of work.versions.get (SRV-9A, Ductus#2028) and work.versions-second.get: the cursor of the
// query checked here, the page read through the database port, and every
// outcome turned into the one status and body of the contract. Who asks comes
// only from the session token; access, the submission cut and the teacher's
// access log row are the database's (app.read_work_versions). A failure of the
// read is thrown to the route, which answers 503.
import type { WorkVersionsItem, WorkVersionsReader } from "../../database/index.ts";

/** The query's beforeRevision: digits with no leading zero, as the contract writes it. */
const BEFORE_REVISION = /^[1-9][0-9]{0,15}$/u;

type Submission = Extract<WorkVersionsItem, { kind: "submission" }>;
type Checkpoint = Extract<WorkVersionsItem, { kind: "checkpoint" }>;

/** A version as the second version of the route writes it: null while the names are hidden. */
export type WorkVersionsSecondItem =
  | Checkpoint
  | (Omit<Submission, "savedMinute" | "afterDeadline"> & {
      readonly savedMinute: string | null;
      readonly afterDeadline: boolean | null;
    });

export type WorkVersionsAnswer<Item = WorkVersionsItem> =
  | {
      readonly status: 200;
      readonly shownRevision?: number;
      readonly body: {
        readonly versions: readonly Item[];
        readonly nextBeforeRevision: number | null;
      };
    }
  | { readonly status: 401; readonly code: "unauthorized" }
  | { readonly status: 404; readonly code: "not_found" }
  | { readonly status: 422; readonly code: "invalid_input" }
  /** The reason is a closed code for the server's record, never for the answer. */
  | { readonly status: 503; readonly code: "unavailable"; readonly reason: string };

const INVALID = { status: 422, code: "invalid_input" } as const;

/**
 * The cursor of the query: null when the query is empty, a safe integer of at
 * least 2 when it is exactly one beforeRevision in the contract's spelling,
 * undefined otherwise (another or a repeated parameter, another spelling, or a
 * cursor no version is below). The query is closed, as in the contract.
 */
export function beforeRevisionOf(query: URLSearchParams): number | null | undefined {
  const keys = [...query.keys()];
  if (keys.length === 0) return null;
  const value = query.get("beforeRevision");
  if (keys.length !== 1 || value === null || !BEFORE_REVISION.test(value)) return undefined;
  const before = Number(value);
  return Number.isSafeInteger(before) && before >= 2 ? before : undefined;
}

/** The items this route writes for a page; null when it has no form for it. */
type Items<Item> = (page: Found) => readonly Item[] | null;
type Found = Extract<Awaited<ReturnType<WorkVersionsReader>>, { status: "found" }>;

const plainItems: Items<WorkVersionsItem> = (page) => (page.withheld ? null : page.versions);

const secondItems: Items<WorkVersionsSecondItem> = (page) =>
  page.withheld
    ? page.versions.map((item) =>
        item.kind === "submission" ? { ...item, savedMinute: null, afterDeadline: null } : item,
      )
    : page.versions;

type Input = readonly [
  read: WorkVersionsReader,
  token: string,
  documentId: string,
  query: URLSearchParams,
  snapshot?: Parameters<WorkVersionsReader>[3],
];

/** One page of the versions; a page whose names are hidden has no form here (503). */
export const answerWorkVersions = (...input: Input): Promise<WorkVersionsAnswer> =>
  answer(plainItems, ...input);

/** As answerWorkVersions; a hidden submission keeps its revision and loses its minute and lateness. */
export const answerWorkVersionsSecond = (
  ...input: Input
): Promise<WorkVersionsAnswer<WorkVersionsSecondItem>> => answer(secondItems, ...input);

async function answer<Item>(
  itemsOf: Items<Item>,
  read: WorkVersionsReader,
  token: string,
  documentId: string,
  query: URLSearchParams,
  snapshot?: Parameters<WorkVersionsReader>[3],
): Promise<WorkVersionsAnswer<Item>> {
  const before = beforeRevisionOf(query);
  if (before === undefined) return INVALID;
  const page =
    snapshot && before === null
      ? await read(token, documentId, before, snapshot)
      : await read(token, documentId, before);
  switch (page.status) {
    case "found": {
      const versions = itemsOf(page);
      if (versions === null) return { status: 503, code: "unavailable", reason: "names_withheld" };
      return {
        status: 200,
        ...(page.shownRevision === undefined ? {} : { shownRevision: page.shownRevision }),
        body: { versions, nextBeforeRevision: page.nextBeforeRevision },
      };
    }
    case "not_found":
      return { status: 404, code: "not_found" };
    case "unauthenticated":
      return { status: 401, code: "unauthorized" };
    case "invalid_input":
      return INVALID;
    default:
      return { status: 503, code: "unavailable", reason: page.reason };
  }
}
