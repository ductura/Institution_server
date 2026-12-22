// PROC-KT-SRV: versions of a work written outside Ductura against its milestones on the dev
// fake server (work.milestone-versions.*). The file is read by the real readers of
// server/import (DOCX or ODT, by content), so the preview is the one the server gives; only the
// student owner uploads, confirms and sends, only against a milestone of the work, and not
// after the work is submitted. The teacher sees only what was sent for review (C-19, D-202);
// the comparison is the block difference of SRV-9E over the two contents. The real record is
// the RPCs of 20261221770000; this fake keeps versions in memory.
// PROC-META-SRV: the fake is the demo with invented people only, so the institution's switch
// of the file facts is on here (the database default is off); the facts are read at upload by
// the real reader (server/import/file-facts) and shown by the rule of the real read.
import { createHash } from "node:crypto";

import {
  IMPORT_PENDING_LIFETIME_MS,
  IMPORT_READ_LIMITS,
  MAX_IMPORT_RAW_BYTES,
  type ImportFileFactsV1,
} from "../../../server/contracts/index.ts";
import { blocksOf, diffBlocks, MAX_COMPARE_BLOCKS } from "../../../server/evidence/index.ts";
import { importFormatOf, readDocx, readFileFacts, readOdt } from "../../../server/import/index.ts";

import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";

type Version = {
  readonly documentId: string;
  readonly milestoneId: string;
  readonly fileFormat: "docx" | "odt";
  readonly rawByteLength: number;
  readonly canonical: string;
  readonly contentSha256: string;
  readonly preparedAt: number;
  /** Null for a version imported from a cloud drive: its file facts are not kept. */
  readonly facts: ImportFileFactsV1 | null;
  /** PROC-DRIVE-SRV: the provider and its time of a version imported from a cloud drive. */
  readonly cloud: { readonly provider: string; readonly providerSavedAt: string } | null;
  confirmedAt: number | null;
  sharedAt: number | null;
};

/**
 * The ids of the n-th version of a fake state (from 1): a fixed version id and fixed node ids,
 * so a scenario can name the version and the hash of its content.
 */
export function fakeMilestoneVersionIds(n: number): { versionId: string; uuid: () => string } {
  const hex = n.toString(16).padStart(12, "0");
  let node = 0;
  return {
    versionId: `0000017f-0000-4000-8000-${hex}`,
    uuid: () => {
      node += 1;
      return `${(0x7f00 + n).toString(16).padStart(8, "0")}-0000-4000-9000-${node.toString(16).padStart(12, "0")}`;
    },
  };
}

/** The content of a file as the fake reads it with the given node ids, or null. */
export function fakeMilestoneVersionRead(
  bytes: Uint8Array,
  uuid?: () => string,
): { format: "docx" | "odt"; content: unknown; canonical: string; sha256: string } | null {
  const format = importFormatOf(bytes);
  if (format !== "docx" && format !== "odt") return null;
  const read =
    format === "docx"
      ? readDocx(bytes, IMPORT_READ_LIMITS, uuid)
      : readOdt(bytes, IMPORT_READ_LIMITS, uuid);
  if (!read.ok) return null;
  const sha256 = createHash("sha256").update(read.contentCanonical, "utf8").digest("hex");
  return { format, content: read.content, canonical: read.contentCanonical, sha256 };
}

const VERSIONS = new WeakMap<State, Map<string, Version>>();
function versionsOf(state: State): Map<string, Version> {
  let all = VERSIONS.get(state);
  if (all === undefined) VERSIONS.set(state, (all = new Map()));
  return all;
}

/**
 * PROC-DRIVE-SRV: keeps a version imported from a cloud drive as an uploaded one, with its
 * provider and the provider's time; confirmed and sent by the same routes. The fake has no file,
 * so the content is the given one and its canonical text is its JSON.
 */
export function registerFakeCloudMilestoneVersion(
  state: State,
  input: {
    readonly documentId: string;
    readonly milestoneId: string;
    readonly provider: string;
    readonly providerSavedAt: string;
    readonly rawByteLength: number;
    readonly content: (uuid: () => string) => unknown;
    readonly preparedAt: number;
  },
): { versionId: string; content: unknown; contentSha256: string } {
  const versions = versionsOf(state);
  const ids = fakeMilestoneVersionIds(versions.size + 1);
  const content = input.content(ids.uuid);
  const canonical = JSON.stringify(content);
  const contentSha256 = createHash("sha256").update(canonical, "utf8").digest("hex");
  versions.set(ids.versionId, {
    documentId: input.documentId,
    milestoneId: input.milestoneId,
    fileFormat: "docx",
    rawByteLength: input.rawByteLength,
    canonical,
    contentSha256,
    preparedAt: input.preparedAt,
    facts: null,
    cloud: { provider: input.provider, providerSavedAt: input.providerSavedAt },
    confirmedAt: null,
    sharedAt: null,
  });
  return { versionId: ids.versionId, content, contentSha256 };
}

const minute = (ms: number) => new Date(Math.floor(ms / 60_000) * 60_000).toISOString();

export const MILESTONE_VERSION_HANDLERS: Handlers = {
  "work.milestone-versions.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    const milestoneId = params.milestoneId.toLowerCase();
    const milestones = state.milestones.get(work.documentId) ?? [];
    if (!milestones.some((m) => m.id.toLowerCase() === milestoneId)) return { error: "not_found" };
    const bytes = Buffer.from(body.fileBase64, "base64");
    if (bytes.toString("base64") !== body.fileBase64) return { error: "invalid_input" };
    if (bytes.length > MAX_IMPORT_RAW_BYTES) return { error: "body_too_large" };
    const versions = versionsOf(state);
    // ARH-S9b: a repeat finds the version of the first request and answers with its ids and time.
    const key = requestKeyOf(state, account.id, "work.milestone-versions.post", body.requestKey, [
      work.documentId,
      milestoneId,
      body.fileBase64,
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    const stored = key.outcomeId === null ? undefined : versions.get(key.outcomeId);
    const ids = fakeMilestoneVersionIds(
      stored === undefined ? versions.size + 1 : Number.parseInt(key.outcomeId!.slice(-12), 16),
    );
    const read = fakeMilestoneVersionRead(new Uint8Array(bytes), ids.uuid);
    if (read === null) return { error: "invalid_document" };
    if (work.state === "submitted") return { error: "import_not_allowed" };
    const preparedAt = stored?.preparedAt ?? now.getTime();
    const row: Version = stored ?? {
      documentId: work.documentId,
      milestoneId,
      fileFormat: read.format,
      rawByteLength: bytes.length,
      canonical: read.canonical,
      contentSha256: read.sha256,
      preparedAt,
      facts: readFileFacts(new Uint8Array(bytes), read.format, IMPORT_READ_LIMITS),
      cloud: null,
      confirmedAt: null,
      sharedAt: null,
    };
    versions.set(ids.versionId, row);
    key.remember(ids.versionId);
    return {
      status: 201,
      body: {
        versionId: ids.versionId,
        milestoneId,
        contentSha256: read.sha256,
        source: "import",
        evidenceKind: "imported",
        fileFormat: read.format,
        content: read.content as never,
        rawByteLength: bytes.length,
        expiresAt: new Date(preparedAt + IMPORT_PENDING_LIFETIME_MS).toISOString(),
      },
    };
  },
  "work.milestone-versions.confirm.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const version = versionsOf(state).get(params.versionId);
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (
      version === undefined ||
      work === undefined ||
      version.documentId !== work.documentId ||
      version.milestoneId !== params.milestoneId.toLowerCase() ||
      readerOf(state, work, account) !== "owner"
    ) {
      return { error: "import_not_found" };
    }
    if (version.confirmedAt !== null) {
      if (body.contentSha256 !== version.contentSha256)
        return { error: "import_manifest_mismatch" };
      return {
        status: 200,
        body: { versionId: params.versionId, confirmedMinute: minute(version.confirmedAt) },
      };
    }
    if (body.contentSha256 !== version.contentSha256) return { error: "import_manifest_mismatch" };
    if (now.getTime() - version.preparedAt >= IMPORT_PENDING_LIFETIME_MS) {
      return { error: "import_expired" };
    }
    if (work.state === "submitted") return { error: "import_not_allowed" };
    version.confirmedAt = now.getTime();
    return {
      status: 200,
      body: { versionId: params.versionId, confirmedMinute: minute(version.confirmedAt) },
    };
  },
  "work.milestone-versions.share.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const version = versionsOf(state).get(params.versionId);
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (
      version === undefined ||
      work === undefined ||
      version.documentId !== work.documentId ||
      version.milestoneId !== params.milestoneId.toLowerCase() ||
      version.confirmedAt === null ||
      readerOf(state, work, account) !== "owner"
    ) {
      return { error: "not_found" };
    }
    version.sharedAt ??= now.getTime();
    return {
      status: 200,
      body: { versionId: params.versionId, sharedMinute: minute(version.sharedAt) },
    };
  },
  "work.milestone-versions.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    const listed = [...versionsOf(state).entries()]
      .filter(
        ([, v]) =>
          v.documentId === work.documentId &&
          v.confirmedAt !== null &&
          (reader === "owner" || v.sharedAt !== null),
      )
      .reverse()
      .slice(0, 200)
      .map(([versionId, v]) => ({
        versionId,
        milestoneId: v.milestoneId,
        source: "import" as const,
        evidenceKind: "imported" as const,
        fileFormat: v.fileFormat,
        rawByteLength: v.rawByteLength,
        confirmedMinute: minute(v.confirmedAt!),
        sharedMinute: v.sharedAt === null ? null : minute(v.sharedAt),
      }));
    return { status: 200, body: { versions: listed } };
  },
  "work.milestone-versions.compare.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (query.from === query.to) return { error: "invalid_input" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    const visible = (id: string) => {
      const v = versionsOf(state).get(id);
      return v !== undefined &&
        v.documentId === work.documentId &&
        v.confirmedAt !== null &&
        (reader === "owner" || v.sharedAt !== null)
        ? v
        : undefined;
    };
    const from = visible(query.from);
    const to = visible(query.to);
    if (from === undefined || to === undefined) return { error: "not_found" };
    const before = blocksOf(from.canonical);
    const after = blocksOf(to.canonical);
    if (before === null || after === null) return { error: "unavailable" };
    if (before.length > MAX_COMPARE_BLOCKS || after.length > MAX_COMPARE_BLOCKS) {
      return { error: "unavailable" };
    }
    return {
      status: 200,
      body: { from: query.from, to: query.to, blocks: diffBlocks(before, after) },
    };
  },
  "work.milestone-versions.file-facts.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    const version = versionsOf(state).get(params.versionId);
    if (
      version === undefined ||
      version.facts === null ||
      version.documentId !== work.documentId ||
      (reader !== "owner" && version.sharedAt === null)
    ) {
      return { error: "not_found" };
    }
    return {
      status: 200,
      body: {
        versionId: params.versionId,
        source: "import",
        statedBy: "file",
        facts: version.facts,
      },
    };
  },
  // PROC-DRIVE-SRV: the owner reads it always, a teacher only once sent for review.
  "work.milestone-versions.cloud-source.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    const version = versionsOf(state).get(params.versionId);
    if (
      version === undefined ||
      version.cloud === null ||
      version.documentId !== work.documentId ||
      (reader !== "owner" && version.sharedAt === null)
    ) {
      return { error: "not_found" };
    }
    return {
      status: 200,
      body: {
        versionId: params.versionId,
        source: "import",
        provider: version.cloud.provider as never,
        providerSavedAt: version.cloud.providerSavedAt,
      },
    };
  },
};
