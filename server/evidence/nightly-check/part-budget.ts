import { isCount } from "./job.ts";
import { NIGHTLY_OVERDUE_MS, type NightlyPartAlarm, type NightlyPartSummary } from "./part-pass.ts";

/** An explicit objective for successful part checks, expressed as a fraction. */
type PartObjective = { readonly required: number; readonly outOf: number };

/**
 * One completed pass, in parts. checkPart counts the failed part once and
 * closes its work. A check that threw is a failed check, not proof of damage.
 * Never add unreadable works, unvisited parts or pending segments to checked.
 */
export function assessPartBudget(summary: NightlyPartSummary, objective: PartObjective) {
  const { checked, broken, unverified, pendingSegments, waitingParts, oldestWaitingMs } = summary;
  const { required, outOf } = objective;
  if (!isCount(required) || !isCount(outOf) || required === 0 || required > outOf) {
    throw new RangeError("Invalid part check objective");
  }
  if (
    ![checked, broken, unverified, pendingSegments, waitingParts].every(isCount) ||
    broken > checked ||
    (oldestWaitingMs !== null && !isCount(oldestWaitingMs)) ||
    (oldestWaitingMs === null) !== (waitingParts === 0 && unverified === 0)
  ) {
    throw new RangeError("Invalid part check counts");
  }
  const coverage = {
    unverifiedWorks: unverified,
    pendingSegments,
    waitingPartsAtLeast: waitingParts,
    overdue: oldestWaitingMs !== null && oldestWaitingMs > NIGHTLY_OVERDUE_MS,
  };
  if (checked === 0) return { coverage, measurement: null };

  // Compare exact products even on the objective boundary. No division by
  // zero for a zero-error objective, and no loss of tiny failure budgets.
  const spent = BigInt(broken) * BigInt(outOf);
  const allowed = BigInt(checked) * BigInt(outOf - required);
  return {
    coverage,
    measurement: {
      checkedParts: checked,
      failedChecks: broken,
      failedFraction: broken / checked,
      budgetFraction: (outOf - required) / outOf,
      burnRate: allowed === 0n ? null : Number(spent) / Number(allowed),
      overBudget: spent > allowed,
    },
  };
}

/**
 * A hold applies only to the named package in the same worker domain. The
 * caller supplies unresolved alarms. Absence of a hold grants no permission
 * and does not attest to the record or clear a previous hold.
 */
export function partHoldReason(evidencePackageId: string, alarm: NightlyPartAlarm) {
  if (alarm.evidencePackageId !== evidencePackageId) return null;
  switch (alarm.problem) {
    case "overdue":
      return "overdue";
    case "unreadable":
      return "unverified";
    default:
      return "check_failed";
  }
}
