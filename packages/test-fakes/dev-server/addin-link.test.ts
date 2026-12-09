// PROC-DODATAK-SRV on the dev fake server: the pairing code works once and is normalised, the
// token sends records, a snapshot comes at most every 10 seconds, and disconnecting stops the add-in.
// All values are invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const LINK = `/api/v1/student/assignments/${IDS.assignment}/addin-link`;
/** The answer's JSON as the routes give it: strings, numbers, and a link with its state. */
type Answer = {
  code: string;
  token: string;
  recordId: string;
  source: string;
  recordCount: number;
  text: string | null;
  link: { state: string };
};
const json = (answer: { json: unknown }) => answer.json as Answer;

describe("add-in link on the dev fake server", () => {
  it("pairs once, records, lists newest first and gives a snapshot's text", async () => {
    const state = createState();
    const student = await signIn(state, "student");
    const made = await send(state, LINK, { method: "POST", headers: student });
    expect(made.status).toBe(201);
    const code: string = json(made).code;
    expect((await send(state, LINK, { method: "POST", headers: student })).status).toBe(201);
    expect(
      (await send(state, "/api/v1/addin/pair", { body: { code, application: "word" } })).status,
    ).toBe(404);
    const fresh: string = json(await send(state, LINK, { method: "POST", headers: student })).code;
    const typed = `${fresh.slice(0, 4).toLowerCase()} - ${fresh.slice(4)}`;
    const paired = await send(state, "/api/v1/addin/pair", {
      body: { code: typed, application: "libreoffice" },
    });
    expect(paired.status).toBe(200);
    expect(json(paired).source).toBe("addin_libreoffice");
    expect(
      (await send(state, "/api/v1/addin/pair", { body: { code: fresh, application: "word" } }))
        .status,
    ).toBe(404);
    expect((await send(state, LINK, { method: "POST", headers: student })).status).toBe(409);

    const auth = { authorization: `Bearer ${json(paired).token}` };
    const snap = { kind: "snapshot", trigger: "save", text: "Izmišljeni tekst." };
    const first = await send(state, "/api/v1/addin/records", { body: snap, headers: auth });
    expect(first.status).toBe(201);
    expect((await send(state, "/api/v1/addin/records", { body: snap, headers: auth })).status).toBe(
      429,
    );
    const paste = await send(state, "/api/v1/addin/records", {
      body: { kind: "paste", characters: 5 },
      headers: auth,
    });
    expect(paste.status).toBe(201);
    const bad = await send(state, "/api/v1/addin/records", {
      body: { kind: "snapshot", trigger: "save", text: "x\ud800" },
      headers: auth,
    });
    expect(bad.status).toBe(422);

    const state1 = json(await send(state, LINK, { headers: student }));
    expect(state1.recordCount).toBe(2);
    expect(state1.link.state).toBe("paired");
    const get = (id: string) =>
      send(state, `${LINK.replace("addin-link", "addin-records")}/${id}`, { headers: student });
    expect(json(await get(json(first).recordId)).text).toBe(snap.text);
    expect(json(await get(json(paste).recordId)).text).toBeNull();
    expect((await get("nije-uuid")).status).toBe(404);
  });

  it("disconnecting revokes the token and a second disconnect is 404", async () => {
    const state = createState();
    const student = await signIn(state, "student");
    expect((await send(state, LINK, { method: "DELETE", headers: student })).status).toBe(404);
    const code: string = json(await send(state, LINK, { method: "POST", headers: student })).code;
    const paired = await send(state, "/api/v1/addin/pair", { body: { code, application: "word" } });
    const auth = { authorization: `Bearer ${json(paired).token}` };
    const revoked = await send(state, LINK, { method: "DELETE", headers: student });
    expect(json(revoked).link.state).toBe("revoked");
    expect((await send(state, LINK, { method: "DELETE", headers: student })).status).toBe(404);
    const after = await send(state, "/api/v1/addin/records", {
      body: { kind: "paste", characters: 1 },
      headers: auth,
    });
    expect(after.status).toBe(401);
    expect((await send(state, LINK, { headers: await signIn(state, "nastavnik") })).status).toBe(
      404,
    );
  });
});
