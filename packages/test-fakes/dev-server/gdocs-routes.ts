// Google Docs on the dev fake server (SRV-GDOCS): the feature is on in the
// fake, so the web can show both buttons; the consent page is invented, the
// connection is the cloud import's fake one (fakeCloudConnect, provider
// google) and no provider is ever called (D-09: this is never a sign-in). The
// export answers an invented Google document for a saved version the caller
// may download as a DOCX (work.export.get's reader).
import { createHash } from "node:crypto";

import { CLOUD_CONNECT_LIFETIME_MS } from "../../../server/contracts/index.ts";

import { fakeCloudConnected } from "./cloud-import-routes.ts";
import type { Handlers } from "./server.ts";
import { readerOf } from "./state.ts";

export const GDOCS_HANDLERS: Handlers = {
  "gdocs.status.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    return { status: 200, body: { enabled: true, connected: fakeCloudConnected(state, "google") } };
  },
  "gdocs.connect.post": ({ account, now }) => {
    if (account === null) return { error: "unauthorized" };
    return {
      status: 200,
      body: {
        authorizationUrl:
          "https://oblak.izmisljeno.invalid/google/autorizacija?state=izmisljeno-stanje",
        expiresAt: new Date(now.getTime() + CLOUD_CONNECT_LIFETIME_MS).toISOString(),
      },
    };
  },
  "work.gdocs-export.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!fakeCloudConnected(state, "google")) return { error: "cloud_not_connected" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    const asked = body.versionId === undefined ? work.revision : Number(body.versionId);
    if (work.revision < 1 || asked !== work.revision) return { error: "not_found" };
    const fileId = `izmisljeni${createHash("sha256")
      .update(`${work.documentId} ${asked}`)
      .digest("hex")
      .slice(0, 24)}`;
    return {
      status: 200,
      body: {
        fileId,
        documentUrl: `https://docs.google.com/document/d/${fileId}/edit`,
        revision: asked,
      },
    };
  },
};
