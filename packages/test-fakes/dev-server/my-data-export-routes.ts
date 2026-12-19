// POST-SRV-MOJI-PODACI: the download of the caller's own data on the dev fake
// server. A signed-in person of any role asks; the token is made here, kept as
// its SHA-256 and shown only in the answer; the export is ready at once, as on
// the real server, and its link lets the package through once within 24 hours
// (410 afterwards). One open export at a time (409), three requests in 24
// hours (429). The download answers the ZIP headers without bytes; the real
// package is built by server/http/my-data-export. All values are invented.
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { Handlers } from "./server.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The SHA-256 of a link token, as the state keeps it. */
export const myDataExportTokenHashOf = (token: string) =>
  createHash("sha256").update(token, "utf8").digest("hex");

export const MY_DATA_EXPORT_HANDLERS: Handlers = {
  "profile.my-data-exports.post": ({ state, account, now }) => {
    if (account === null) return { error: "unauthorized" };
    const own = state.myDataExports.filter((e) => e.userId === account.id);
    for (const e of own) {
      if (e.state === "ready" && Date.parse(e.expiresAt) <= now.getTime()) {
        e.state = "expired";
        e.tokenHash = null;
      }
    }
    if (own.some((e) => e.state === "ready")) {
      return {
        error: "conflict",
        body: { reason: "my_data_export_already_open", reasonKey: "myDataExport.alreadyOpen" },
      };
    }
    if (own.filter((e) => Date.parse(e.requestedAt) > now.getTime() - DAY_MS).length >= 3) {
      return {
        error: "too_many_attempts",
        body: { reason: "my_data_export_daily_limit", reasonKey: "myDataExport.dailyLimit" },
      };
    }
    const exportId = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + DAY_MS).toISOString();
    state.myDataExports.push({
      exportId,
      userId: account.id,
      state: "ready",
      requestedAt: now.toISOString(),
      expiresAt,
      tokenHash: myDataExportTokenHashOf(token),
    });
    return { status: 201, body: { exportId, token, expiresAt } };
  },
  "profile.my-data-export.get": ({ state, params, now }) => {
    const hash = myDataExportTokenHashOf(params.token);
    const found = state.myDataExports.find((e) => e.tokenHash === hash && e.state === "ready");
    if (found === undefined || Date.parse(found.expiresAt) <= now.getTime()) {
      return { error: "not_allowed" };
    }
    found.state = "downloaded";
    found.tokenHash = null;
    return {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="moji-podaci.zip"',
        "cache-control": "private, no-store",
        "x-content-sha256": createHash("sha256")
          .update(`moji-podaci-${found.exportId}`)
          .digest("hex"),
      },
    };
  },
};
