import {
  WORK_TYPES,
  facultyRuleRefusal,
  type FacultyRuleInput,
  type FacultyRuleVersion,
  type WorkType,
} from "./faculty-rules.ts";

// Internal review of faculty rules only. The caller supplies one authorised
// institution, its already validated published chain and its ordered audit events.
// No role check, publication or change to origin thresholds takes place here.
type Scope = { institutionId: string; workType: WorkType };
type Stamp = Scope & { actorId: string; at: string; reason: string };
type Proposal = Stamp & {
  kind: "propose";
  proposalId: string;
  evidenceRef: string;
  notice: string;
  rule: FacultyRuleInput;
};
type Approval = Stamp & { kind: "approve"; proposalId: string };
type Withdrawal = Stamp & { kind: "withdraw"; versionNo: number; notice: string };
type Event = Proposal | Approval | Withdrawal;
type Version = Omit<FacultyRuleVersion, "aiPurposes"> & {
  aiPurposes: readonly FacultyRuleVersion["aiPurposes"][number][];
};
type Entry = Readonly<{
  rule: Readonly<Version>;
  review: Readonly<{
    proposalId: string;
    proposedBy: string;
    proposedAt: string;
    reason: string;
    evidenceRef: string;
    notice: string;
    approvedBy: string;
    approvedAt: string;
    approvalReason: string;
  }> | null;
  withdrawal: Readonly<Withdrawal> | null;
}>;

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const uuid = (value: string) => typeof value === "string" && UUID.test(value);
const fields = {
  propose: ["proposalId", "evidenceRef", "notice", "rule"],
  approve: ["proposalId"],
  withdraw: ["versionNo", "notice"],
};
function exactEvent(event: Event) {
  const keys = [
    "kind",
    "workType",
    "institutionId",
    "actorId",
    "at",
    "reason",
    ...fields[event.kind],
  ];
  return (
    Object.keys(event).length === keys.length && keys.every((key) => Object.hasOwn(event, key))
  );
}
const meaningful = (value: string) => typeof value === "string" && /[\p{L}\p{N}]/u.test(value);
const instant = (at: string) =>
  typeof at === "string" &&
  at.length === 24 &&
  Number.isFinite(Date.parse(at)) &&
  new Date(at).toISOString() === at;
const freeze = (rule: FacultyRuleVersion) =>
  Object.freeze({ ...rule, aiPurposes: Object.freeze([...rule.aiPurposes]) });

/**
 * Replay only a complete ordered history for one institution and work type.
 * A decision names an immutable proposal. It cannot supply replacement terms.
 * An approval models the point of publication for new assignments only.
 */
export function reviewFacultyRules(
  scope: Scope,
  published: readonly FacultyRuleVersion[],
  events: readonly Event[],
) {
  if (!scope || !Array.isArray(published) || !Array.isArray(events)) return null;
  const { institutionId, workType } = scope;
  if (!uuid(institutionId) || !WORK_TYPES.includes(workType)) return null;
  const versions: Entry[] = [];
  let last = "";
  for (const rule of published) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) return null;
    const { versionNo, publishedAt, origin, ...terms } = rule;
    if (
      versionNo !== versions.length + 1 ||
      !instant(publishedAt) ||
      publishedAt < last ||
      (origin !== "administrator" && origin !== "operator") ||
      facultyRuleRefusal({ ...terms, workType, basedOnVersionNo: versions.length || null }) !== null
    )
      return null;
    versions.push(Object.freeze({ rule: freeze(rule), review: null, withdrawal: null }));
    last = rule.publishedAt;
  }
  const proposals = new Map<string, Proposal>();
  const seen = new Set<string>();
  for (const event of events) {
    if (
      !event ||
      typeof event.kind !== "string" ||
      !Object.hasOwn(fields, event.kind) ||
      !exactEvent(event) ||
      event.institutionId !== institutionId ||
      event.workType !== workType ||
      !uuid(event.actorId) ||
      !meaningful(event.reason) ||
      !instant(event.at) ||
      event.at < last
    )
      return null;
    last = event.at;
    const latest = versions.at(-1);
    const base = latest?.rule.versionNo ?? null;
    if (event.kind === "propose") {
      if (
        !uuid(event.proposalId) ||
        seen.has(event.proposalId) ||
        !meaningful(event.evidenceRef) ||
        !meaningful(event.notice) ||
        facultyRuleRefusal(event.rule) !== null ||
        event.rule.workType !== workType ||
        event.rule.basedOnVersionNo !== base
      )
        return null;
      proposals.set(event.proposalId, event);
      seen.add(event.proposalId);
    } else if (event.kind === "approve") {
      const proposed = proposals.get(event.proposalId);
      if (
        !proposed ||
        proposed.actorId === event.actorId ||
        proposed.rule.basedOnVersionNo !== base ||
        versions.length >= 2_147_483_647
      )
        return null;
      const { aiPolicy, aiPurposes, evidenceProfile, importAllowed } = proposed.rule;
      const rule = freeze({
        versionNo: versions.length + 1,
        aiPolicy,
        aiPurposes,
        evidenceProfile,
        importAllowed,
        origin: "administrator",
        publishedAt: event.at,
      });
      const review = Object.freeze({
        proposalId: proposed.proposalId,
        proposedBy: proposed.actorId,
        proposedAt: proposed.at,
        reason: proposed.reason,
        evidenceRef: proposed.evidenceRef,
        notice: proposed.notice,
        approvedBy: event.actorId,
        approvedAt: event.at,
        approvalReason: event.reason,
      });
      versions.push(Object.freeze({ rule, review, withdrawal: null }));
      proposals.clear();
    } else if (event.kind === "withdraw") {
      if (!latest || latest.withdrawal || event.versionNo !== base || !meaningful(event.notice))
        return null;
      versions[versions.length - 1] = Object.freeze({
        ...latest,
        withdrawal: Object.freeze({ ...event }),
      });
      // Proposals made before a withdrawal must be reconsidered. Never reuse
      // their identifiers or silently reinstate an older publication.
      proposals.clear();
    } else return null;
  }
  const latest = versions.at(-1);
  return Object.freeze({
    forNewAssignment: latest && !latest.withdrawal ? latest.rule : null,
    history: Object.freeze(versions),
    forExistingAssignment(pin: Scope & { versionNo: number | null }) {
      if (
        !pin ||
        pin.institutionId !== institutionId ||
        pin.workType !== workType ||
        pin.versionNo === null ||
        !Number.isSafeInteger(pin.versionNo)
      )
        return null;
      return versions[pin.versionNo - 1]?.rule ?? null;
    },
  });
}
