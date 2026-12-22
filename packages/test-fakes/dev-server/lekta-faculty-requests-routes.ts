// SRV-LEKTA-ZAHTJEV-USTANOVE in the dev fake: Lekta's waiting list, "ask for your faculty". Any
// signed-in account sends a request (at most three a UTC day); the fake keeps only the names and
// the day, as the database does. The fake has no application administrator account kind, so the
// operator account ("operater") stands in for it, as in app-admin.me.get; every other account
// is 403 on the list. Invented data only.
import {
  LEKTA_FACULTY_REQUEST_DAILY_LIMIT,
  LEKTA_FACULTY_REQUEST_LIST_MAX,
} from "../../../server/contracts/index.ts";

import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";

/** Trimmed, with runs of white space made one space, as the database stores a name. */
const stored = (name: string) => name.replace(/\s+/gu, " ").trim();

export const LEKTA_FACULTY_REQUEST_HANDLERS: Handlers = {
  "lekta.faculty-requests.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const facultyName = stored(body.facultyName);
    const studyName = body.studyName == null ? null : stored(body.studyName);
    if (facultyName === "" || studyName === "") return { error: "invalid_input" };
    // ARH-S9b: the request is anonymous, so its key keeps no trace of the names: a repeat with other
    // names is a repeat too.
    const requestKey = requestKeyOf(
      state,
      account.id,
      "lekta.faculty-requests.post",
      body.requestKey,
      [],
    );
    if (requestKey.use !== "new") return { status: 204 };
    const day = now.toISOString().slice(0, 10);
    const key = `${account.id}:${day}`;
    const sent = state.lektaFacultyRequestQuota.get(key) ?? 0;
    if (sent >= LEKTA_FACULTY_REQUEST_DAILY_LIMIT) return { error: "too_many_attempts" };
    state.lektaFacultyRequestQuota.set(key, sent + 1);
    state.lektaFacultyRequests.push({ facultyName, studyName, day });
    requestKey.remember();
    return { status: 204 };
  },
  "app-admin.lekta-faculty-requests.get": ({ state, account, header }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (account.key !== "operater") return { error: "forbidden" };
    const groups = new Map<
      string,
      {
        facultyName: string;
        studyName: string | null;
        requestCount: number;
        firstRequestedOn: string;
        lastRequestedOn: string;
      }
    >();
    for (const r of state.lektaFacultyRequests) {
      const key = `${r.facultyName.toLowerCase()}\u0000${(r.studyName ?? "").toLowerCase()}`;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, { ...r, requestCount: 1, firstRequestedOn: r.day, lastRequestedOn: r.day });
        continue;
      }
      group.facultyName = r.facultyName;
      group.studyName = r.studyName;
      group.requestCount += 1;
      group.lastRequestedOn = r.day;
    }
    const requests = [...groups.values()]
      .map(({ facultyName, studyName, requestCount, firstRequestedOn, lastRequestedOn }) => ({
        facultyName,
        studyName,
        requestCount,
        firstRequestedOn,
        lastRequestedOn,
      }))
      .sort(
        (a, b) =>
          b.requestCount - a.requestCount || b.lastRequestedOn.localeCompare(a.lastRequestedOn),
      )
      .slice(0, LEKTA_FACULTY_REQUEST_LIST_MAX);
    return { status: 200, headers: { "cache-control": "no-store" }, body: { requests } };
  },
};
