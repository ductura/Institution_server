// NF-S-REPOZITORIJ-SRV: what the package of a defended thesis for the
// repository is made of, read in one transaction of the student owner and only
// through what that student may already read: the work and its assignment under
// the web role's RLS (app.work_document_in_assignment is the owner test), the
// stage, the topic and the committee through their app.* RPCs, and the saved
// text through app.read_work_export. Nothing here writes and no RPC is new.
// A refusal of the thesis RPCs (ZD404: not a thesis or not the caller's) and of
// the owner test is one `not_found`, so another's work reads like a missing one
// (C-23); ZD401 is `unauthenticated`. The rows are checked before they leave.
import type { PrintedStyleId, WorkFields } from "../../domain/index.ts";
import type { ActorTransaction as Tx, WithActor } from "../index.ts";
import {
  readSubmittedAttachments,
  type ResearchPackageItem,
} from "../research-attachments/index.ts";
import { REPOSITORY_DETAILS_EMPTY, REPOSITORY_DETAILS_READ } from "../repository-details/index.ts";
import { readExportCitationStyle } from "../settings/index.ts";
import {
  printedStyleOf,
  readFollowed,
  readWorkFields,
  requireKnownPrintVersion,
} from "../work-export/index.ts";
import { resolveWork } from "../work-ref/index.ts";

type Found = {
  readonly status: "found";
  readonly student: string;
  readonly institution: string;
  /** The title of the assignment version the work belongs to. */
  readonly workTitle: string;
  /** The mentor's name as the institution holds it; null while it holds none. */
  readonly advisor: string | null;
  /** The kind of thesis of the mentorship; null when it is not one the contract lists. */
  readonly workType: ThesisWorkType | null;
  /** The title the mentor approved, else null. */
  readonly topicTitle: string | null;
  /** The summary of the topic application ("" when there is none). */
  readonly abstract: string;
  readonly date: string;
  readonly committee: readonly {
    readonly name: { readonly givenName: string; readonly familyName: string } | null;
    readonly role: "chair" | "member";
  }[];
  readonly revision: number;
  readonly kind: "submitted";
  /** The exact stored bytes of the text of the revision. */
  readonly body: string;
  readonly savedAt: string;
  /** The style of the submission of that revision, also after the institution chose another. */
  readonly citationStyle: PrintedStyleId;
  /** What the fields of the text print, of the same submission as its style. */
  readonly fields: WorkFields;
};
type Refused =
  | { readonly status: "not_found" }
  | { readonly status: "unauthenticated" }
  | { readonly status: "not_defended" }
  /** The newest saved revision is not the one the student submitted (the mentor sets the stage on its own). */
  | { readonly status: "not_submitted" }
  | { readonly status: "unavailable"; readonly reason: "rows_malformed" };

export type RepositoryPackageSource<More = object> = (Found & More) | Refused;

/** The reader of a package; `More` is what a later version of it holds beside the first. */
export type RepositoryPackageReader<More = object> = (
  token: string,
  documentId: string,
) => Promise<RepositoryPackageSource<More>>;

type ByLanguage<T> = readonly ({ readonly language: string } & T)[];
/** What the student keeps with the thesis, as the contract writes it; the database checked it. */
export type RepositoryPackageDetails = {
  readonly language: string | null;
  readonly titles: ByLanguage<{ readonly text: string }>;
  readonly abstracts: ByLanguage<{ readonly text: string }>;
  readonly keywords: ByLanguage<{ readonly words: readonly string[] }>;
  readonly funding: string | null;
  readonly statement: string | null;
  readonly access: object | null;
};
/** ED-NOV-02-SRV: what the second version of the package adds. */
export type RepositoryPackageRecord = {
  readonly details: RepositoryPackageDetails;
  readonly attachments: readonly ResearchPackageItem[];
};

type Row = Record<string, unknown>;
const WORK_TYPES = [
  "bachelor_thesis",
  "master_thesis",
  "specialist_thesis",
  "doctoral_thesis",
] as const;
export type ThesisWorkType = (typeof WORK_TYPES)[number];
const MALFORMED = { status: "unavailable", reason: "rows_malformed" } as const;
const REVISION = /^[1-9][0-9]{0,15}$/;

const OWNER = `WITH me AS MATERIALIZED (
  SELECT coalesce(institution_display_name, institution_slug) AS institution, display_name AS student
  FROM app.my_account()
)
SELECT me.institution, me.student, v.title, m.work_type AS "workType",
  m.mentor_given_name AS "mentorGivenName", m.mentor_family_name AS "mentorFamilyName"
FROM me
CROSS JOIN evidence.document d
JOIN evidence.project p
  ON p.id = d.project_id AND p.institution_id = d.institution_id AND p.principal_id = d.principal_id
JOIN institution.assignment a ON a.id = p.assignment_id
JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
LEFT JOIN LATERAL (
  SELECT x.work_type, x.mentor_given_name, x.mentor_family_name
  FROM institution.student_mentored_assignments() x WHERE x.assignment_id = a.id LIMIT 1
) m ON true
WHERE d.id = $1
  AND d.principal_id = (SELECT app.current_user_id())
  AND d.institution_id = (SELECT app.current_institution_id())
  AND app.work_document_in_assignment(d.id, a.id)`;
const STAGE = `SELECT stage, defense_at AS "defenseAt", changed_at AS "changedAt"
  FROM app.read_work_thesis_stage($1)`;
const TOPIC = `SELECT state, title, summary FROM app.read_work_thesis_topic($1)`;
const COMMITTEE = `SELECT members FROM app.read_work_thesis_committee($1)`;
const EXPORT = `SELECT outcome, revision::text AS revision, kind, body, saved_at AS "savedAt"
  FROM app.read_work_export($1, NULL::bigint)`;

const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length >= 1 && value.length <= max;
const instant = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

async function one(tx: Tx, sql: string, documentId: string): Promise<Row[]> {
  return (await tx.query<Row>(sql, [documentId])).rows;
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** The record the student keeps and the files handed in with the work, for the student owner alone. */
async function readRecord(tx: Tx, documentId: string): Promise<RepositoryPackageRecord> {
  const { rows } = await tx.query<Row>(REPOSITORY_DETAILS_READ, [documentId]);
  const [row] = rows;
  if (rows.length !== 1 || row === undefined || typeof row.assignmentId !== "string") {
    throw new Error("repository package: expected one record");
  }
  return {
    details: (row.details ?? REPOSITORY_DETAILS_EMPTY) as RepositoryPackageDetails,
    attachments: (await readSubmittedAttachments(tx, row.assignmentId)).attachments,
  };
}

export const createRepositoryPackageReader = (withActor: WithActor): RepositoryPackageReader =>
  readerWith(withActor, async () => ({}));
export const createRepositoryPackageSecondReader = (
  withActor: WithActor,
): RepositoryPackageReader<RepositoryPackageRecord> => readerWith(withActor, readRecord);

function readerWith<More extends object>(
  withActor: WithActor,
  more: (tx: Tx, documentId: string) => Promise<More>,
): RepositoryPackageReader<More> {
  return async (token, documentId) => {
    try {
      return await withActor(token, async (tx): Promise<RepositoryPackageSource<More>> => {
        // The stage first: it raises ZD401 for a closed session and ZD404 for a work that is
        // not a thesis or not the caller's, before anything else is read.
        const stages = await one(tx, STAGE, documentId);
        const owner = await one(tx, OWNER, documentId);
        if (owner.length === 0) return { status: "not_found" };
        const [me] = owner;
        if (
          owner.length !== 1 ||
          me === undefined ||
          !text(me.institution, 512) ||
          !text(me.student, 512) ||
          !text(me.title, 512)
        ) {
          return MALFORMED;
        }
        const given: unknown = me.mentorGivenName;
        const family: unknown = me.mentorFamilyName;
        const namedMentor = text(given, 255) && text(family, 255);
        if (!namedMentor && (given !== null || family !== null)) return MALFORMED;
        const advisor = namedMentor ? `${given} ${family}` : null;
        const workType = WORK_TYPES.find((type) => type === me.workType) ?? null;
        const [stage] = stages;
        if (stages.length !== 1 || stage === undefined) return MALFORMED;
        if (stage.stage !== "defended") return { status: "not_defended" };
        const when = stage.defenseAt ?? stage.changedAt;
        if (!instant(when)) return MALFORMED;

        const topics = await one(tx, TOPIC, documentId);
        const [topic] = topics;
        if (topics.length !== 1 || topic === undefined) return MALFORMED;
        // Only a topic the mentor approved: a proposal or a returned one is not the title of the work.
        const hasTopic = topic.state === "approved";
        const topicTitle = hasTopic && text(topic.title, 512) ? topic.title : null;
        const abstract = hasTopic && typeof topic.summary === "string" ? topic.summary : "";
        if ([...abstract].length > 1000) return MALFORMED;

        const committees = await one(tx, COMMITTEE, documentId);
        const members: unknown = committees[0]?.members;
        if (committees.length !== 1 || !Array.isArray(members) || members.length > 5) {
          return MALFORMED;
        }
        const committee: Found["committee"][number][] = [];
        for (const member of members as Row[]) {
          const name = member.name as Row | null;
          if (member.role !== "chair" && member.role !== "member") return MALFORMED;
          if (name !== null && (!text(name?.givenName, 255) || !text(name?.familyName, 255))) {
            return MALFORMED;
          }
          committee.push({
            name:
              name === null
                ? null
                : { givenName: name.givenName as string, familyName: name.familyName as string },
            role: member.role,
          });
        }

        const exported = await one(tx, EXPORT, documentId);
        const [saved] = exported;
        if (exported.length !== 1 || saved === undefined) return MALFORMED;
        if (saved.outcome === "not_found") return { status: "not_found" };
        if (
          saved.outcome !== "found" ||
          typeof saved.revision !== "string" ||
          !REVISION.test(saved.revision) ||
          (saved.kind !== "saved" && saved.kind !== "submitted") ||
          typeof saved.body !== "string" ||
          saved.body === "" ||
          !instant(saved.savedAt)
        ) {
          return MALFORMED;
        }
        if (saved.kind !== "submitted") return { status: "not_submitted" };
        const { id } = await resolveWork(tx, documentId);
        const revision = Number(saved.revision);
        const followed = await readFollowed(tx, id, revision);
        if (followed === null) throw new Error("repository package: no submission");
        await requireKnownPrintVersion(tx, id, followed);
        const style = await readExportCitationStyle(tx, id, followed.submissionId);
        const fields = await readWorkFields(tx, id, followed);
        return {
          ...(await more(tx, documentId)),
          status: "found",
          student: me.student,
          institution: me.institution,
          workTitle: me.title,
          advisor,
          workType,
          topicTitle,
          abstract,
          date: when.toISOString(),
          committee,
          revision,
          kind: saved.kind,
          body: saved.body,
          savedAt: saved.savedAt.toISOString(),
          citationStyle: printedStyleOf(style),
          fields,
        };
      });
    } catch (error) {
      const code = codeOf(error);
      // ZD401: no open session. ZD403 and ZD404: not the caller's, or not a thesis (C-23).
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD403" || code === "ZD404") return { status: "not_found" };
      throw error;
    }
  };
}
