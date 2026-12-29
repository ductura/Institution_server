// R-180, R-195, EF-20. Internal projection for a single presentation rule.
// Inputs come from one complete, ordered, authorised ledger. It contains no
// original work, student text or mutable reference to the source record.
type Scope = { institutionId: string; displayId: string };
type Stamp = Scope & { version: number; actorId: string; atMs: number };
type Proposal = Stamp & {
  kind: "propose";
  proposalId: string;
  reason: string;
  evidenceRef: string;
  card: string;
  notice: string;
  pauseNotice: string;
};
type Approval = Stamp & { kind: "approve"; proposalId: string; reason: string };
type Report = Stamp & { kind: "report"; caseId: string };
type Confirmation = Stamp & { kind: "confirm"; caseId: string; evidenceRef: string };
type Withdrawal = Stamp & { kind: "withdraw"; reason: string; notice: string };
type Event = Proposal | Approval | Report | Confirmation | Withdrawal;
type Pin = Scope & { version: number; boundAtMs: number };
type Reviewed = {
  proposal: Proposal;
  approval: Approval;
  reports: Map<string, Report>;
  paused: boolean;
  withdrawal?: Withdrawal;
};
type Decision =
  | { kind: "approved"; version: number; card: string; notice: string }
  | { kind: "paused" | "withdrawn"; version: number; notice: string };

const uuid = (value: string) =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const described = (value: string) => typeof value === "string" && /[\p{L}\p{N}]/u.test(value);
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const fields = {
  propose: ["proposalId", "reason", "evidenceRef", "card", "notice", "pauseNotice"],
  approve: ["proposalId", "reason"],
  report: ["caseId"],
  confirm: ["caseId", "evidenceRef"],
  withdraw: ["reason", "notice"],
};
function exact(event: Event) {
  if (typeof event.kind !== "string" || !Object.hasOwn(fields, event.kind)) return false;
  const keys = [
    "institutionId",
    "displayId",
    "version",
    "actorId",
    "atMs",
    "kind",
    ...fields[event.kind],
  ];
  return (
    Object.keys(event).length === keys.length && keys.every((key) => Object.hasOwn(event, key))
  );
}

// R-195: the first independently confirmed error pauses this version.
// Reports alone have no effect. Neither elapsed time nor another report
// can lift a pause. A new version needs its own proposal and approval.
function confirm(state: Reviewed, event: Confirmation) {
  const report = state.reports.get(event.caseId);
  if (
    !report ||
    !described(event.evidenceRef) ||
    event.actorId === report.actorId ||
    event.actorId === state.proposal.actorId ||
    event.actorId === state.approval.actorId
  )
    return false;
  state.paused = true;
  return true;
}

/** One decision for either reader of the pinned version. A missing decision
 * must hide the presentation too. No version or fallback is inferred. */
export function displayDecision(
  pin: Pin,
  nowMs: number,
  events: readonly Event[],
): Readonly<Decision> | null {
  if (
    !pin ||
    !uuid(pin.institutionId) ||
    !uuid(pin.displayId) ||
    !positive(pin.version) ||
    !positive(pin.boundAtMs) ||
    !positive(nowMs) ||
    pin.boundAtMs > nowMs ||
    !Array.isArray(events)
  )
    return null;
  const versions: Reviewed[] = [];
  const proposals = new Map<string, Proposal>();
  let last = 0;
  for (const event of events) {
    if (
      !event ||
      !exact(event) ||
      event.institutionId !== pin.institutionId ||
      event.displayId !== pin.displayId ||
      !uuid(event.actorId) ||
      !positive(event.version) ||
      !positive(event.atMs) ||
      event.atMs < last ||
      event.atMs > nowMs
    )
      return null;
    last = event.atMs;
    if (event.kind === "propose") {
      if (
        event.version !== versions.length + 1 ||
        !uuid(event.proposalId) ||
        proposals.has(event.proposalId) ||
        !described(event.reason) ||
        !described(event.evidenceRef) ||
        !described(event.card) ||
        !described(event.notice) ||
        !described(event.pauseNotice)
      )
        return null;
      proposals.set(event.proposalId, event);
    } else if (event.kind === "approve") {
      const proposal = proposals.get(event.proposalId);
      if (
        !proposal ||
        proposal.version !== event.version ||
        event.version !== versions.length + 1 ||
        proposal.actorId === event.actorId ||
        !described(event.reason)
      )
        return null;
      versions.push({
        proposal,
        approval: event,
        reports: new Map(),
        paused: false,
      });
    } else {
      const state = versions[event.version - 1];
      if (!state) return null;
      if (event.kind === "withdraw") {
        if (state.withdrawal || !described(event.reason) || !described(event.notice)) return null;
        state.withdrawal = event;
      } else if (event.kind === "report") {
        if (!uuid(event.caseId) || state.reports.has(event.caseId)) return null;
        state.reports.set(event.caseId, event);
      } else if (event.kind === "confirm") {
        if (!confirm(state, event)) return null;
      } else return null;
    }
  }
  const state = versions[pin.version - 1];
  if (!state || state.approval.atMs > pin.boundAtMs) return null;
  const version = pin.version;
  if (state.withdrawal)
    return Object.freeze({ kind: "withdrawn", version, notice: state.withdrawal.notice });
  if (state.paused)
    return Object.freeze({ kind: "paused", version, notice: state.proposal.pauseNotice });
  const { card, notice } = state.proposal;
  return Object.freeze({ kind: "approved", version, card, notice });
}
