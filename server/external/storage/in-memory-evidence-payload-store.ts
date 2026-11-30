import { createHash } from "node:crypto";

import { canonicalizeJcs } from "../../domain/index.ts";
import { evidenceObjectKey, evidenceStorageRef } from "../../domain/index.ts";
import { MAX_EVIDENCE_SEGMENT_BYTES } from "../../domain/index.ts";
import type {
  EvidencePayloadReadResult,
  EvidencePayloadReader,
  InstitutionEvidencePayloadReader,
} from "./port.ts";
import type {
  EvidencePayloadLocator,
  EvidencePayloadPutResult,
  EvidencePayloadStore,
  EvidenceStorageRefResult,
} from "./port.ts";
import type { EvidencePayloadPresence, EvidencePayloadPresenceResult } from "./port.ts";
import type { DayAddressedGroup, DayAddressedObjectStore } from "./port.ts";
import { dayAddressedObjectKey } from "./day-addressed-key.ts";

type StoredPayload = {
  storageRef: string;
  canonicalPayload: string;
};

export class InMemoryEvidencePayloadStore
  implements
    EvidencePayloadStore,
    EvidencePayloadLocator,
    EvidencePayloadPresence,
    EvidencePayloadReader,
    InstitutionEvidencePayloadReader,
    DayAddressedObjectStore
{
  private readonly payloads = new Map<string, StoredPayload>();
  // A package row belongs to one institution, as the composite key in the
  // database enforces; the reader finds the institution through it.
  private readonly packageInstitutions = new Map<string, string>();
  // Day-addressed records, apart from payloads: their group is shared by
  // every institution, and their key is not the hash of their bytes.
  private readonly dayRecords = new Map<string, StoredPayload>();
  unavailableReason: string | null = null;

  async putImmutable(input: {
    institutionId: string;
    evidencePackageId: string;
    segmentHash: string;
    canonicalPayload: string;
  }): Promise<EvidencePayloadPutResult> {
    if (this.unavailableReason) {
      return { status: "unavailable", reason: this.unavailableReason };
    }

    const path = evidenceObjectKey(input);
    const owner = this.packageInstitutions.get(input.evidencePackageId);
    if (!path || (owner !== undefined && owner !== input.institutionId)) {
      return { status: "invalid" };
    }
    const key = canonicalizeJcs([...path]);
    const existing = this.payloads.get(key);
    if (existing) {
      return existing.canonicalPayload === input.canonicalPayload
        ? { status: "existing", storageRef: existing.storageRef }
        : { status: "conflict" };
    }

    const storageRef = evidenceStorageRef("memory", path);
    this.packageInstitutions.set(input.evidencePackageId, input.institutionId);
    this.payloads.set(key, {
      storageRef,
      canonicalPayload: input.canonicalPayload,
    });
    return { status: "stored", storageRef };
  }

  /** The reference putImmutable gives for this key, without storing anything. */
  async storageRefFor(input: {
    institutionId: string;
    evidencePackageId: string;
    segmentHash: string;
  }): Promise<EvidenceStorageRefResult> {
    if (this.unavailableReason) {
      return { status: "unavailable", reason: this.unavailableReason };
    }
    const path = evidenceObjectKey(input);
    return path
      ? { status: "ok", storageRef: evidenceStorageRef("memory", path) }
      : { status: "unavailable", reason: "storage_ref_invalid" };
  }

  /**
   * With `institutionId` (the storage reader of B2), a package of another
   * institution is `not_found`, as its object is under another prefix.
   */
  async readImmutable(input: {
    institutionId?: string;
    evidencePackageId: string;
    segmentHash: string;
  }): Promise<EvidencePayloadReadResult> {
    if (this.unavailableReason) {
      return { status: "unavailable", reason: this.unavailableReason };
    }
    if (
      input.institutionId !== undefined &&
      this.packageInstitutions.get(input.evidencePackageId) !== input.institutionId
    ) {
      return { status: "not_found" };
    }
    const stored = this.find(input.evidencePackageId, input.segmentHash);
    return stored
      ? {
          status: "found",
          bytes: new TextEncoder().encode(stored.canonicalPayload),
        }
      : { status: "not_found" };
  }

  /**
   * The HEAD of the S3 store: `present` only for this exact key with the
   * byte count and the SHA-256 of the hash; an invalid key is `unavailable`.
   */
  async headImmutable(input: {
    institutionId: string;
    evidencePackageId: string;
    segmentHash: string;
    payloadBytes: number;
  }): Promise<EvidencePayloadPresenceResult> {
    if (this.unavailableReason) {
      return { status: "unavailable", reason: this.unavailableReason };
    }
    const path = evidenceObjectKey(input);
    if (!path) return { status: "unavailable", reason: "storage_request_invalid" };
    const stored = this.payloads.get(canonicalizeJcs([...path]));
    if (!stored) return { status: "absent" };
    const bytes = new TextEncoder().encode(stored.canonicalPayload);
    return bytes.byteLength === input.payloadBytes &&
      createHash("sha256").update(bytes).digest("hex") === input.segmentHash
      ? { status: "present" }
      : { status: "mismatch" };
  }

  /** As the S3 store: the key is checked for its form, never against the bytes. */
  async putDayAddressed(input: {
    institutionId: string;
    group: DayAddressedGroup;
    dayKey: string;
    canonicalPayload: string;
  }): Promise<EvidencePayloadPutResult> {
    if (this.unavailableReason) {
      return { status: "unavailable", reason: this.unavailableReason };
    }
    const path = dayAddressedObjectKey(input);
    if (
      !path ||
      typeof input.canonicalPayload !== "string" ||
      input.canonicalPayload.length === 0 ||
      new TextEncoder().encode(input.canonicalPayload).byteLength > MAX_EVIDENCE_SEGMENT_BYTES
    ) {
      return { status: "invalid" };
    }
    const key = path.join("/");
    const existing = this.dayRecords.get(key);
    if (existing) {
      return existing.canonicalPayload === input.canonicalPayload
        ? { status: "existing", storageRef: existing.storageRef }
        : { status: "conflict" };
    }
    const storageRef = evidenceStorageRef("memory", path);
    this.dayRecords.set(key, { storageRef, canonicalPayload: input.canonicalPayload });
    return { status: "stored", storageRef };
  }

  /** The record of another institution sits under another prefix: `not_found`. */
  async readDayAddressed(input: {
    institutionId: string;
    group: DayAddressedGroup;
    dayKey: string;
  }): Promise<EvidencePayloadReadResult> {
    if (this.unavailableReason) {
      return { status: "unavailable", reason: this.unavailableReason };
    }
    const path = dayAddressedObjectKey(input);
    if (!path) return { status: "unavailable", reason: "storage_request_invalid" };
    const stored = this.dayRecords.get(path.join("/"));
    return stored
      ? { status: "found", bytes: new TextEncoder().encode(stored.canonicalPayload) }
      : { status: "not_found" };
  }

  get(evidencePackageId: string, segmentHash: string): StoredPayload | null {
    const value = this.find(evidencePackageId, segmentHash);
    return value ? structuredClone(value) : null;
  }

  private find(evidencePackageId: string, segmentHash: string): StoredPayload | undefined {
    const path = evidenceObjectKey({
      institutionId: this.packageInstitutions.get(evidencePackageId),
      evidencePackageId,
      segmentHash,
    });
    return path ? this.payloads.get(canonicalizeJcs([...path])) : undefined;
  }

  get size(): number {
    return this.payloads.size;
  }
}
