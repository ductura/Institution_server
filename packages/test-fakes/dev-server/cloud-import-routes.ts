// A cloud import into a work on the dev fake server (F4-PM2-R21-SRV, M8.11,
// D-198): both providers are on, the consent page and the versions are
// invented, and no provider is ever called (D-09: this is never a sign-in).
// The connection is kept in memory per fake state and provider; the preview
// is confirmed with work.imports.confirm.post like a file import.
import { createHash } from "node:crypto";

import {
  CLOUD_CONNECT_LIFETIME_MS,
  CLOUD_IMPORT_PROVIDERS,
  IMPORT_PENDING_LIFETIME_MS,
} from "../../../server/contracts/index.ts";

import type { Operations } from "../../contracts/index.ts";

import {
  fakeImportCount,
  fakeImportIds,
  fakeImportOf,
  fakeTakesImport,
  registerFakeImport,
} from "./import-routes.ts";
import { registerFakeCloudMilestoneVersion } from "./milestone-version-routes.ts";
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";

type PreviewContent = Operations["work.cloud-imports.versions.post"]["success"]["body"]["content"];

/** The providers each fake state is connected to. */
const CONNECTED = new WeakMap<State, Set<string>>();

function connectedOf(state: State): Set<string> {
  let all = CONNECTED.get(state);
  if (all === undefined) CONNECTED.set(state, (all = new Set()));
  return all;
}

type KeptVersions =
  Operations["work.cloud-imports.milestone-versions.post"]["success"]["body"]["versions"];

/** ARH-S9b: what one request for milestone versions kept, by its first version id. */
const KEPT = new WeakMap<State, Map<string, KeptVersions>>();

function keptOf(state: State): Map<string, KeptVersions> {
  let all = KEPT.get(state);
  if (all === undefined) KEPT.set(state, (all = new Map()));
  return all;
}

/** The two invented versions of every file, newest first. */
const VERSIONS = [
  { versionId: "izmisljena-verzija-0002", savedAt: "2026-11-20T10:15:00.000Z", byteLength: 18432 },
  { versionId: "izmisljena-verzija-0001", savedAt: "2026-11-18T09:00:00.000Z", byteLength: null },
] as const;

/** A Google file id has no ":"; a Microsoft one is "{driveId}:{itemId}". */
function refFits(provider: string, fileRef: string): boolean {
  return (provider === "microsoft") === fileRef.includes(":");
}

/** Whether the fake state is connected to a provider (SRV-GDOCS shares the connection). */
export function fakeCloudConnected(state: State, provider: string): boolean {
  return connectedOf(state).has(provider);
}

/** Opens the connection to a provider, as the callback does. */
export function fakeCloudConnect(state: State, provider: string): void {
  connectedOf(state).add(provider);
}

export const CLOUD_IMPORT_HANDLERS: Handlers = {
  "cloud-imports.providers.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const connected = connectedOf(state);
    return {
      status: 200,
      body: {
        providers: CLOUD_IMPORT_PROVIDERS.map((provider) => ({
          provider,
          enabled: true,
          connected: connected.has(provider),
        })),
      },
    };
  },
  "work.cloud-imports.connect.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner")
      return { error: "not_found" };
    if (!fakeTakesImport(state, work)) return { error: "import_not_allowed" };
    return {
      status: 200,
      body: {
        authorizationUrl: `https://oblak.izmisljeno.invalid/${params.provider}/autorizacija?state=izmisljeno-stanje`,
        expiresAt: new Date(now.getTime() + CLOUD_CONNECT_LIFETIME_MS).toISOString(),
      },
    };
  },
  // The fake has no consent page: coming back always connects and ends at "/".
  "cloud-imports.callback.get": ({ state, account, params, query }) => {
    if (account !== null && query?.error === undefined) fakeCloudConnect(state, params.provider);
    return { status: 303, headers: { location: "/" } };
  },
  "work.cloud-imports.versions.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner")
      return { error: "not_found" };
    if (!fakeTakesImport(state, work)) return { error: "import_not_allowed" };
    if (!refFits(params.provider, query.fileRef)) return { error: "invalid_input" };
    if (!connectedOf(state).has(params.provider)) return { error: "cloud_not_connected" };
    return {
      status: 200,
      body: {
        provider: params.provider,
        fileRef: query.fileRef,
        versions: VERSIONS.map((version) => ({ ...version })),
        complete: false,
      },
    };
  },
  "work.cloud-imports.versions.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner")
      return { error: "not_found" };
    if (!fakeTakesImport(state, work)) return { error: "import_not_allowed" };
    if (!refFits(params.provider, body.fileRef)) return { error: "invalid_input" };
    if (!connectedOf(state).has(params.provider)) return { error: "cloud_not_connected" };
    const version = VERSIONS.find((v) => v.versionId === body.versionId);
    if (version === undefined) return { error: "not_found" };
    // ARH-S9b: a repeat answers with the import the first request stored.
    const key = requestKeyOf(
      state,
      account.id,
      "work.cloud-imports.versions.post",
      body.requestKey,
      [work.documentId, params.provider, body.fileRef, body.versionId],
    );
    if (key.use === "other") return { error: "invalid_input" };
    const stored = key.outcomeId === null ? undefined : fakeImportOf(state, key.outcomeId);
    const ids = fakeImportIds(
      stored === undefined
        ? fakeImportCount(state) + 1
        : Number.parseInt(key.outcomeId!.slice(-12), 16),
    );
    const content = {
      schemaVersion: 2,
      nodes: [
        {
          type: "paragraph",
          id: ids.uuid(),
          children: [{ type: "text", text: "Odlomak iz oblaka.", marks: [] }],
        },
      ],
      sources: [],
    } as PreviewContent;
    const manifestSha256 = createHash("sha256")
      .update(JSON.stringify({ importId: ids.importId, content, savedAt: version.savedAt }))
      .digest("hex");
    const rawByteLength = version.byteLength ?? 1024;
    const { preparedAt, baseRevision } = stored ?? {
      preparedAt: now.getTime(),
      baseRevision: work.revision,
    };
    if (stored === undefined) {
      registerFakeImport(state, ids.importId, {
        documentId: work.documentId,
        manifestSha256,
        preparedAt,
        baseRevision,
        rawByteLength,
      });
    }
    key.remember(ids.importId);
    return {
      status: 201,
      body: {
        importId: ids.importId,
        manifestSha256,
        source: "import",
        evidenceKind: "imported",
        importKind: "cloud-version",
        fileFormat: "docx",
        content,
        traces: [],
        rawByteLength,
        fileName: null,
        savedAt: version.savedAt,
        baseRevision,
        expiresAt: new Date(preparedAt + IMPORT_PENDING_LIFETIME_MS).toISOString(),
      },
    };
  },
  // PROC-DRIVE-SRV: the chosen versions become versions against a milestone; the connection is
  // used once and dropped, as the real server revokes the token after an import.
  "work.cloud-imports.milestone-versions.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner")
      return { error: "not_found" };
    const milestoneId = params.milestoneId.toLowerCase();
    const milestones = state.milestones.get(work.documentId) ?? [];
    if (!milestones.some((m) => m.id.toLowerCase() === milestoneId)) return { error: "not_found" };
    if (!refFits(params.provider, body.fileRef)) return { error: "invalid_input" };
    if (new Set(body.versionIds).size !== body.versionIds.length) return { error: "invalid_input" };
    const connected = connectedOf(state);
    if (!connected.has(params.provider)) return { error: "cloud_not_connected" };
    connected.delete(params.provider);
    const chosen = body.versionIds.map((id) => VERSIONS.find((v) => v.versionId === id));
    if (chosen.some((v) => v === undefined)) return { error: "not_found" };
    if (work.state === "submitted") return { error: "import_not_allowed" };
    // ARH-S9b: a repeat (after a new connection) answers with what the first request kept.
    const key = requestKeyOf(
      state,
      account.id,
      "work.cloud-imports.milestone-versions.post",
      body.requestKey,
      [work.documentId, params.provider, milestoneId, body.fileRef, ...body.versionIds],
    );
    if (key.use === "other") return { error: "invalid_input" };
    const first = key.outcomeId === null ? undefined : keptOf(state).get(key.outcomeId);
    if (first !== undefined) return { status: 201, body: { versions: first } };
    const preparedAt = now.getTime();
    const expiresAt = new Date(preparedAt + IMPORT_PENDING_LIFETIME_MS).toISOString();
    const versions: KeptVersions = chosen.map((version) => {
      const rawByteLength = version!.byteLength ?? 1024;
      const kept = registerFakeCloudMilestoneVersion(state, {
        documentId: work.documentId,
        milestoneId,
        provider: params.provider,
        providerSavedAt: version!.savedAt,
        rawByteLength,
        preparedAt,
        content: (uuid) => ({
          schemaVersion: 2,
          nodes: [
            {
              type: "paragraph",
              id: uuid(),
              children: [{ type: "text", text: "Odlomak iz oblaka.", marks: [] }],
            },
          ],
          sources: [],
        }),
      });
      return {
        versionId: kept.versionId,
        milestoneId,
        contentSha256: kept.contentSha256,
        source: "import" as const,
        evidenceKind: "imported" as const,
        provider: params.provider,
        providerSavedAt: version!.savedAt,
        fileFormat: "docx" as const,
        content: kept.content as never,
        rawByteLength,
        expiresAt,
      };
    });
    const id = versions[0]!.versionId;
    keptOf(state).set(id, versions);
    key.remember(id);
    return { status: 201, body: { versions } };
  },
  "cloud-imports.disconnect.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    connectedOf(state).delete(params.provider);
    return { status: 204 };
  },
};
