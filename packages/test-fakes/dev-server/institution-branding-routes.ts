// The display mark of the institution on the dev fake server
// (institution.branding.get, institution.branding-logo.get and
// institution.branding.put, SRV-USTANOVA-ZNAK). Every signed-in account reads
// the mark of its fake state; only the administrator replaces it. The logo is
// served under its SHA-256 only. The real checks (PNG or WebP header, the
// limits, the institution of the session) are server/institution/branding and
// migration 20261221460000; this fake checks the signature and the size only.
import { createHash } from "node:crypto";

import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";

type Stored = {
  shortLabel: string;
  universityNameHr: string | null;
  universityNameEn: string | null;
  sourceUrl: string | null;
  permissionNote: string | null;
  logo: { mediaType: "image/png" | "image/webp"; bytes: Buffer; sha256: string } | null;
  updatedAt: string;
};

const marks = new WeakMap<State, Stored>();
const isAdmin = (account: Account | null): boolean =>
  account?.roles.includes("institution_admin") ?? false;

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const signed = (type: string, bytes: Buffer): boolean =>
  type === "image/png"
    ? bytes.subarray(0, 8).equals(PNG)
    : bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";

function answer(stored: Stored | undefined) {
  if (stored === undefined) {
    return {
      shortLabel: null,
      universityNameHr: null,
      universityNameEn: null,
      logo: null,
      sourceUrl: null,
      permissionNote: null,
      updatedAt: null,
    };
  }
  const { logo, ...texts } = stored;
  return {
    ...texts,
    logo:
      logo === null
        ? null
        : {
            url: `/api/v1/institution/branding/logo/${logo.sha256}`,
            mediaType: logo.mediaType,
            width: 1,
            height: 1,
            sha256: logo.sha256,
            bytes: logo.bytes.length,
          },
  };
}

export const INSTITUTION_BRANDING_HANDLERS: Handlers = {
  "institution.branding.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    return { status: 200, body: answer(marks.get(state)) };
  },
  "institution.branding-logo.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const logo = marks.get(state)?.logo;
    if (logo === undefined || logo === null || logo.sha256 !== params.hash) {
      return { error: "not_found" };
    }
    return {
      status: 200,
      headers: {
        "cache-control": "private, max-age=31536000, immutable",
        etag: `"${logo.sha256}"`,
        "x-content-type-options": "nosniff",
      },
      body: new Blob([logo.bytes], { type: logo.mediaType }),
    };
  },
  "institution.branding.put": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    if ((body.logoMediaType === null) !== (body.logoBase64 === null)) {
      return { error: "invalid_input" };
    }
    let logo: Stored["logo"] = null;
    if (body.logoMediaType !== null && body.logoBase64 !== null) {
      const bytes = Buffer.from(body.logoBase64, "base64");
      if (bytes.length > 262_144 || !signed(body.logoMediaType, bytes)) {
        return { error: "invalid_input" };
      }
      logo = {
        mediaType: body.logoMediaType,
        bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }
    const stored: Stored = {
      shortLabel: body.shortLabel,
      universityNameHr: body.universityNameHr,
      universityNameEn: body.universityNameEn,
      sourceUrl: body.sourceUrl,
      permissionNote: body.permissionNote,
      logo,
      updatedAt: new Date(now).toISOString(),
    };
    marks.set(state, stored);
    return { status: 200, body: answer(stored) };
  },
};
