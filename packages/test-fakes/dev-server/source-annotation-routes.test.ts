import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

// SRV-PDF-CITAC: the fake keeps the rules of the production route
// (server/domain/source-annotations). Fictional data.
const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const SOURCE = {
  id: "00000000-0000-4000-8000-00000000c0a1",
  type: "book",
  authors: [{ kind: "person", family: "Izmišljeni", given: "Autor" }],
  year: 2019,
  title: "Izmišljena knjiga o kućnom kompostiranju",
  place: "Izmišljeni grad",
  publisher: "Izmišljena naklada",
};
const ANNOTATIONS = `/api/v1/works/${IDS.document}/sources/${SOURCE.id}/annotations`;

async function studentWithSource() {
  const state = createState();
  const headers = { ...(await signIn(state, "student")), ...ORIGIN };
  const saved = await send(
    state,
    `/api/v1/student/assignments/${IDS.assignment}/sources/${SOURCE.id}`,
    {
      method: "PUT",
      body: { record: SOURCE },
      headers,
    },
  );
  expect(saved.status).toBeLessThan(300);
  return { state, headers };
}

describe("source annotations in the dev fake", () => {
  it("refuses a change that names only one end of the range, as production does", async () => {
    const { state, headers } = await studentWithSource();
    const created = await send(state, ANNOTATIONS, {
      body: { page: 2, quote: "Izmišljeni odlomak.", textStart: 0, textEnd: 10 },
      headers,
    });
    expect(created.status).toBe(201);
    const { id } = created.json as { id: string };
    const oneEnd = await send(state, ANNOTATIONS, {
      method: "PATCH",
      body: { annotationId: id, textEnd: 15 },
      headers,
    });
    expect(oneEnd.status).toBe(422);
    const both = await send(state, ANNOTATIONS, {
      method: "PATCH",
      body: { annotationId: id, textStart: 1, textEnd: 15 },
      headers,
    });
    expect(both.json).toMatchObject({ textStart: 1, textEnd: 15 });
  });

  it("lists in page order and removes the annotations with their source", async () => {
    const { state, headers } = await studentWithSource();
    for (const page of [9, 3])
      await send(state, ANNOTATIONS, { body: { page, quote: `Stranica ${page}.` }, headers });
    const listed = await send(state, ANNOTATIONS, { headers });
    expect(
      (listed.json as { annotations: { page: number }[] }).annotations.map((a) => a.page),
    ).toEqual([3, 9]);
    await send(state, `/api/v1/student/assignments/${IDS.assignment}/sources/${SOURCE.id}`, {
      method: "DELETE",
      headers,
    });
    expect(state.sourceAnnotations.size).toBe(0);
  });

  it("answers 404 to another account", async () => {
    const { state } = await studentWithSource();
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    expect((await send(state, ANNOTATIONS, { headers: teacher })).status).toBe(404);
  });
});
