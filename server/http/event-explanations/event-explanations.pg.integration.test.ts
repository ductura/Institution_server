// NF-STUDENT-OBJASNJENJE over the real functions: the student who owns the
// work explains an event and replaces the explanation, the teacher of its
// course reads the whole trail and cannot add (403), another student and
// another institution read a missing work (404), a forked trail is 409, and
// the process summary source of the work is the same before and after.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createEventExplanationRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const DOCUMENT = "doc-a";
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43);
const FIRST = { eventId: "pastes/0", context: "own_notes" };
const SECOND = { eventId: "pastes/0", context: "dictated", text: "Ipak sam ga diktirao." };

type Explanation = {
  explanationId: string;
  eventId: string;
  context: string;
  text: string | null;
  supersedes: string | null;
  createdAt: string;
};

it("the student explains and replaces, the teacher reads the trail, and the summary source is unchanged", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let close: (() => Promise<void>) | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createEventExplanationRoutesFor({ withActor }),
    });
    close = () => running.close();
    const url = (work: string) =>
      `http://127.0.0.1:${running.port}/api/v1/works/${work}/event-explanations`;
    const get = (token: string, work = DOCUMENT) =>
      fetch(url(work), { headers: { cookie: `__Host-ductus_session=${token}` } });
    const post = (token: string, body: unknown, work = DOCUMENT) =>
      fetch(url(work), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          cookie: `__Host-ductus_session=${token}`,
        },
        body: JSON.stringify(body),
      });
    const summarySource = () =>
      withActor(TEACHER, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(
          "SELECT outcome, institution_id, evidence_package_id, segment_hashes FROM app.read_process_summary_source($1)",
          [DOCUMENT],
        );
        return JSON.stringify(rows);
      });

    const before = await summarySource();
    expect(await (await get(STUDENT)).json()).toEqual({ explanations: [] });

    const first = await post(STUDENT, FIRST);
    expect(first.status).toBe(201);
    const one = (await first.json()) as { explanationId: string; createdAt: string };
    expect(Object.keys(one).sort()).toEqual(["createdAt", "explanationId"]);

    // A second first explanation of the same event forks the trail: 409.
    expect((await post(STUDENT, SECOND)).status).toBe(409);
    const replaced = await post(STUDENT, { ...SECOND, supersedes: one.explanationId });
    expect(replaced.status).toBe(201);
    const two = (await replaced.json()) as { explanationId: string; createdAt: string };
    // The replaced one cannot be replaced again: the trail stays linear.
    expect(
      (await post(STUDENT, { ...SECOND, text: "Treće.", supersedes: one.explanationId })).status,
    ).toBe(409);

    const [asStudent, asTeacher] = await Promise.all([get(STUDENT), get(TEACHER)]);
    expect(asTeacher.status).toBe(200);
    const list = (await asStudent.json()) as { explanations: Explanation[] };
    expect(await asTeacher.json()).toEqual(list);
    expect(list.explanations).toEqual([
      { ...FIRST, text: null, supersedes: null, ...one },
      { ...SECOND, supersedes: one.explanationId, ...two },
    ]);

    // The teacher reads but does not write; another's work is a missing one.
    expect((await post(TEACHER, FIRST)).status).toBe(403);
    for (const token of [OTHER_STUDENT, OTHER_TENANT]) {
      expect((await get(token)).status).toBe(404);
      expect((await post(token, { ...FIRST, eventId: "imports/1" })).status).toBe(404);
    }
    expect((await get(STUDENT, "doc-nema")).status).toBe(404);
    expect((await post(STUDENT, FIRST, "doc-nema")).status).toBe(404);
    expect((await post(STUDENT, { eventId: "pastes/1", context: "other" })).status).toBe(422);
    expect(
      ((await (await get(TEACHER)).json()) as { explanations: unknown[] }).explanations,
    ).toHaveLength(2);

    expect(await summarySource()).toBe(before);
  } finally {
    await close?.();
    await db.close();
  }
});
