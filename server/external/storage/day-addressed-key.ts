// ISTR-2-K3-POHRANA: the object key of a record addressed by its day
// (decision (a) of c.7288707324). Pure rules, no I/O; the adapters share them.
import { evidenceObjectKey, isEvidencePackageId, isSha256Hex } from "../../domain/index.ts";

import { DAY_ADDRESSED_GROUPS, type DayAddressedGroup } from "./port.ts";

export function isDayAddressedGroup(value: unknown): value is DayAddressedGroup {
  return typeof value === "string" && (DAY_ADDRESSED_GROUPS as readonly string[]).includes(value);
}

/**
 * `v2/<institution>/<group>/<dayKey>.json` as path segments, the same shape
 * as `evidenceObjectKey`, or null for any input outside the allowed forms:
 * an institution that is not a lowercase UUID, a group off the closed list,
 * a day key that is not 64 lowercase hex digits.
 */
export function dayAddressedObjectKey(input: {
  institutionId: unknown;
  group: unknown;
  dayKey: unknown;
}): readonly string[] | null {
  if (
    !isDayAddressedGroup(input.group) ||
    !isEvidencePackageId(input.group) ||
    !isSha256Hex(input.dayKey)
  ) {
    return null;
  }
  return evidenceObjectKey({
    institutionId: input.institutionId,
    evidencePackageId: input.group,
    segmentHash: input.dayKey,
  });
}
