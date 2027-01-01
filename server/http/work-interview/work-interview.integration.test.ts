import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createWorkInterviewRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const STUDENT = "s".repeat(43);
const TEACHER = "t".repeat(43);
const ID = "00000000-0000-4000-8000-000000000001";
const SLOT = "00000000-0000-4000-8000-0000000000b1";
const PATH = "/api/v1/works/doc-izmisljeni/interview";
const AT = "2026-12-04T12:00:00.000Z";
const CREATED = "2026-11-24T09:00:00.000Z";
const query = vi.fn<(token: string, sql: string, values?: readonly unknown[]) => unknown[]>();
const withActor: WithActor = (token, run) =>
  run({
    query: async (sql, values) => {
      const rows = sql.includes("identity.touch_current_session")
        ? [{ touched: false }]
        : query(token!, sql, values);
      return { rows, rowCount: rows.length };
    },
  } as ActorTransaction);

let server: Running;
beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createWorkInterviewRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  query.mockReset();
});

function call(method: string, path: string, token?: string, body?: string, origin = ORIGIN) {
  const headers = new Headers({ origin });
  if (token !== undefined) headers.set("cookie", `__Host-ductus_session=${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

// The database writes timestamps into JSON with an offset; the adapter answers them in UTC.
const dbQuestion = {
  id: ID,
  paragraphRef: "odlomak-1",
  questionText: "Kako je nastao ovaj odlomak?",
  createdAt: "2026-11-24T10:00:00.000000+01:00",
  mine: true,
};
const apiQuestion = { ...dbQuestion, createdAt: CREATED };
const dbInterview = {
  invitedAt: "2026-11-24T10:00:00.5+01:00",
  questions: [dbQuestion],
  explanations: [],
  appointment: { place: "Ured 12", at: "2026-12-04T13:00:00+01:00" },
  heldOn: null,
};
const apiInterview = {
  invitedAt: "2026-11-24T09:00:00.500Z",
  questions: [apiQuestion],
  explanations: [],
  appointment: { place: "Ured 12", at: AT },
  heldOn: null,
};

describe("work interview preparation", () => {
  it("reads the preparation and answers its times in UTC", async () => {
    query.mockReturnValueOnce([{ result: dbInterview }]);
    const response = await call("GET", PATH, TEACHER);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(apiInterview);
    expect(query).toHaveBeenCalledWith(
      TEACHER,
      expect.stringContaining("institution.work_interview_get($1)"),
      ["doc-izmisljeni"],
    );
  });

  it("adds a question and removes it", async () => {
    query.mockReturnValueOnce([{ result: dbQuestion }]).mockReturnValueOnce([{ result: null }]);
    const created = await call(
      "POST",
      `${PATH}/questions`,
      TEACHER,
      JSON.stringify({ paragraphRef: "odlomak-1", questionText: dbQuestion.questionText }),
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    expect(await created.json()).toEqual(apiQuestion);
    expect(query).toHaveBeenNthCalledWith(
      1,
      TEACHER,
      expect.stringContaining("institution.add_work_interview_question($1, $2, $3, $4::bigint)"),
      ["doc-izmisljeni", "odlomak-1", dbQuestion.questionText, null],
    );

    const removed = await call("DELETE", `${PATH}/questions/${ID}`, TEACHER);
    expect(removed.status).toBe(204);
    expect(await removed.text()).toBe("");
    expect(query).toHaveBeenNthCalledWith(
      2,
      TEACHER,
      expect.stringContaining("institution.remove_work_interview_question($1, $2::uuid)"),
      ["doc-izmisljeni", ID],
    );
  });

  it("asks at a moment of the record and answers it back", async () => {
    query.mockReturnValueOnce([{ result: { ...dbQuestion, atRevision: 7 } }]);
    const body = (atRevision: unknown) =>
      JSON.stringify({ questionText: dbQuestion.questionText, atRevision });
    const created = await call("POST", `${PATH}/questions`, TEACHER, body(7));
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ ...apiQuestion, atRevision: 7 });
    expect(query).toHaveBeenLastCalledWith(TEACHER, expect.any(String), [
      "doc-izmisljeni",
      null,
      dbQuestion.questionText,
      7,
    ]);
    for (const refused of [0, -1, 1.5, "7", Number.MAX_SAFE_INTEGER + 1]) {
      expect((await call("POST", `${PATH}/questions`, TEACHER, body(refused))).status).toBe(422);
    }
    expect(query).toHaveBeenCalledTimes(1);

    query.mockReturnValueOnce([{ result: dbQuestion }]);
    expect((await call("POST", `${PATH}/questions`, TEACHER, body(null))).status).toBe(201);
  });

  it("closes a question with the answer to the check and a reason", async () => {
    const closing = {
      closedAt: "2026-12-05T10:00:00.25+01:00",
      systemError: false,
      reason: "Objašnjenje je dovoljno.",
    };
    query.mockReturnValueOnce([{ result: { ...dbQuestion, closing } }]);
    const closed = await call(
      "POST",
      `${PATH}/questions/${ID}/close`,
      TEACHER,
      JSON.stringify({ systemError: false, reason: closing.reason }),
    );
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({
      ...apiQuestion,
      closing: { ...closing, closedAt: "2026-12-05T09:00:00.250Z" },
    });
    expect(query).toHaveBeenCalledWith(
      TEACHER,
      expect.stringContaining(
        "institution.close_work_interview_question($1, $2::uuid, $3::boolean, $4)",
      ),
      ["doc-izmisljeni", ID, false, closing.reason],
    );
  });

  it.each([
    ["without the answer to the check", { reason: "Razlog." }],
    ["without a reason", { systemError: true }],
    ["with an empty reason", { systemError: true, reason: "" }],
  ])("refuses a closing %s before the database (422)", async (_what, body) => {
    const response = await call(
      "POST",
      `${PATH}/questions/${ID}/close`,
      TEACHER,
      JSON.stringify(body),
    );
    expect(response.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it("links a question to a rubric criterion and removes the link", async () => {
    const criterion = {
      rubricVersion: 0,
      criterionId: "sources",
      title: "workingCriteria.sources",
    };
    query
      .mockReturnValueOnce([{ result: { ...dbQuestion, criterion } }])
      .mockReturnValueOnce([{ result: dbQuestion }]);
    const put = (body: unknown) =>
      call("PUT", `${PATH}/questions/${ID}/criterion`, TEACHER, JSON.stringify(body));
    const linked = await put({ criterion: { rubricVersion: 0, criterionId: "sources" } });
    expect(linked.status).toBe(200);
    expect(await linked.json()).toEqual({ ...apiQuestion, criterion });
    const removed = await put({ criterion: null });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual(apiQuestion);
    const sql = expect.stringContaining(
      "institution.set_work_interview_question_criterion($1, $2::uuid, $3::integer, $4)",
    );
    expect(query).toHaveBeenNthCalledWith(1, TEACHER, sql, ["doc-izmisljeni", ID, 0, "sources"]);
    expect(query).toHaveBeenNthCalledWith(2, TEACHER, sql, ["doc-izmisljeni", ID, null, null]);

    // Half a link, a level or a reason beside it never reaches the database.
    for (const body of [
      {},
      { criterion: { criterionId: "sources" } },
      { criterion: { rubricVersion: 0, criterionId: "sources", level: 1 } },
      { criterion: null, reason: "Razlog." },
    ]) {
      expect((await put(body)).status).toBe(422);
    }
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("passes a general question as no paragraph", async () => {
    query.mockReturnValueOnce([{ result: { ...dbQuestion, paragraphRef: null } }]);
    await call("POST", `${PATH}/questions`, TEACHER, '{"questionText":"Što bi promijenio/la?"}');
    expect(query).toHaveBeenCalledWith(TEACHER, expect.any(String), [
      "doc-izmisljeni",
      null,
      "Što bi promijenio/la?",
      null,
    ]);
  });

  it("invites, sets the appointment, marks held and takes an explanation", async () => {
    query
      .mockReturnValueOnce([{ result: dbInterview }])
      .mockReturnValueOnce([{ result: dbInterview }])
      .mockReturnValueOnce([{ result: dbInterview }])
      .mockReturnValueOnce([{ result: dbInterview }])
      .mockReturnValueOnce([
        { result: { id: ID, questionId: ID, text: "Objašnjenje.", createdAt: CREATED } },
      ]);
    expect((await call("POST", `${PATH}/invite`, TEACHER)).status).toBe(200);
    const free = await call(
      "PUT",
      `${PATH}/appointment`,
      TEACHER,
      JSON.stringify({ place: "Ured 12", at: AT }),
    );
    expect(free.status).toBe(200);
    expect(query).toHaveBeenNthCalledWith(
      2,
      TEACHER,
      expect.stringContaining("set_work_interview_appointment"),
      ["doc-izmisljeni", null, "Ured 12", AT],
    );
    const slot = await call(
      "PUT",
      `${PATH}/appointment`,
      STUDENT,
      JSON.stringify({ consultationSlotId: SLOT }),
    );
    expect(slot.status).toBe(200);
    expect(query).toHaveBeenNthCalledWith(3, STUDENT, expect.any(String), [
      "doc-izmisljeni",
      SLOT,
      null,
      null,
    ]);
    const held = await call("POST", `${PATH}/held`, TEACHER, '{"date":"2026-11-25"}');
    expect(held.status).toBe(200);
    expect(query).toHaveBeenNthCalledWith(4, TEACHER, expect.any(String), [
      "doc-izmisljeni",
      "2026-11-25",
    ]);
    const explained = await call(
      "POST",
      `${PATH}/explanations`,
      STUDENT,
      JSON.stringify({ questionId: ID, text: "Objašnjenje." }),
    );
    expect(explained.status).toBe(201);
    expect(await explained.json()).toEqual({
      id: ID,
      questionId: ID,
      text: "Objašnjenje.",
      createdAt: CREATED,
    });
  });

  it("hands the request key of an explanation on and refuses it for another one with 422", async () => {
    const requestKey = "0B6E1D52-3C47-4F8A-9D10-5E2F7A8B9C0D";
    const explain = () =>
      call(
        "POST",
        `${PATH}/explanations`,
        STUDENT,
        JSON.stringify({ questionId: null, text: "Objašnjenje.", requestKey }),
      );
    query.mockReturnValueOnce([
      { result: { id: ID, questionId: null, text: "Objašnjenje.", createdAt: CREATED } },
    ]);
    expect((await explain()).status).toBe(201);
    expect(query).toHaveBeenLastCalledWith(
      STUDENT,
      expect.stringContaining("institution.add_work_interview_explanation_with_key("),
      ["doc-izmisljeni", requestKey.toLowerCase(), null, "Objašnjenje."],
    );
    query.mockImplementationOnce(() => {
      throw Object.assign(new Error("conflict"), { code: "ZD409" });
    });
    const refused = await explain();
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ code: "invalid_input" });
  });

  it("keeps the 409 of a second invitation", async () => {
    query.mockImplementationOnce(() => {
      throw Object.assign(new Error("not allowed"), { code: "ZD409" });
    });
    expect((await call("POST", `${PATH}/invite`, TEACHER)).status).toBe(409);
  });

  it.each([
    ["POST", `${PATH}/invite`, undefined, undefined, 401],
    ["GET", PATH.replaceAll("doc-izmisljeni", "%00"), STUDENT, undefined, 404],
    ["DELETE", `${PATH}/questions/neispravan-id`, TEACHER, undefined, 404],
    ["POST", `${PATH}/questions`, TEACHER, "{", 400],
    ["POST", `${PATH}/questions`, TEACHER, '{"questionText":""}', 422],
    ["POST", `${PATH}/questions`, TEACHER, '{"questionText":"?","outcome":"x"}', 422],
    ["POST", `${PATH}/held`, TEACHER, '{"date":"25.11."}', 422],
    ["POST", `${PATH}/held`, TEACHER, '{"date":"2026-11-25","outcome":"x"}', 422],
    ["PUT", `${PATH}/appointment`, TEACHER, '{"place":"Ured"}', 422],
    ["PUT", `${PATH}/appointment`, TEACHER, `{"consultationSlotId":"${SLOT}","place":"Ured"}`, 422],
    ["POST", `${PATH}/explanations`, STUDENT, '{"text":""}', 422],
    ["POST", `${PATH}/explanations`, STUDENT, '{"text":"x","grade":5}', 422],
  ] as const)(
    "refuses an invalid %s %s before querying the database",
    async (method, path, token, body, status) => {
      expect((await call(method, path, token, body)).status).toBe(status);
      expect(query).not.toHaveBeenCalled();
    },
  );

  it("refuses a cross-origin mutation before querying the database", async () => {
    const response = await call(
      "POST",
      `${PATH}/invite`,
      TEACHER,
      undefined,
      "https://druga.invalid",
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "origin_mismatch" });
    expect(query).not.toHaveBeenCalled();
  });

  describe("a note attached by the student", () => {
    const text = Buffer.from("Moja bilješka uz razgovor.\n", "utf8");
    const pdf = Buffer.from("%PDF-1.4\n%izmisljeni\n", "latin1");
    const dbNote = {
      id: ID,
      fileName: "biljeska.txt",
      mediaType: "text/plain",
      byteSize: text.length,
      sha256: "a".repeat(64),
      createdAt: "2026-11-24T10:00:00.000000+01:00",
    };
    const note = (fileName: string, mediaType: string, bytes: Buffer | string) =>
      JSON.stringify({
        fileName,
        mediaType,
        contentBase64: typeof bytes === "string" ? bytes : bytes.toString("base64"),
      });

    it("keeps a text note of the owner after the invitation (201)", async () => {
      query.mockReturnValueOnce([{ result: dbNote }]);
      const response = await call(
        "POST",
        `${PATH}/notes`,
        STUDENT,
        note("biljeska.txt", "text/plain", text),
      );
      expect(response.status).toBe(201);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ ...dbNote, createdAt: CREATED });
      const [token, sql, values] = query.mock.calls[0]!;
      expect(token).toBe(STUDENT);
      expect(sql).toContain("institution.add_work_interview_note($1, $2, $3, $4::bytea)");
      expect(values?.slice(0, 3)).toEqual(["doc-izmisljeni", "biljeska.txt", "text/plain"]);
      expect(Buffer.from(values![3] as Uint8Array).equals(text)).toBe(true);
    });

    it("keeps a PDF note", async () => {
      query.mockReturnValueOnce([
        { result: { ...dbNote, fileName: "skica.pdf", mediaType: "application/pdf" } },
      ]);
      const response = await call(
        "POST",
        `${PATH}/notes`,
        STUDENT,
        note("skica.pdf", "application/pdf", pdf),
      );
      expect(response.status).toBe(201);
      expect(Buffer.from(query.mock.calls[0]![2]![3] as Uint8Array).equals(pdf)).toBe(true);
    });

    it.each([
      ["ZD403", 403, "forbidden", "before the invitation, another student or a teacher"],
      ["ZD409", 409, "conflict", "a held interview"],
      ["ZD422", 422, "invalid_input", "a work at its bound of notes"],
    ] as const)(
      "answers the database refusal %s as %i (%s: %s)",
      async (dbCode, status, code, _why) => {
        query.mockImplementationOnce(() => {
          throw Object.assign(new Error("test refusal"), { code: dbCode });
        });
        const response = await call(
          "POST",
          `${PATH}/notes`,
          TEACHER,
          note("biljeska.txt", "text/plain", text),
        );
        expect(response.status).toBe(status);
        expect(await response.json()).toMatchObject({ code });
      },
    );

    it.each([
      ["an image", note("slika.png", "image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47]))],
      ["a PDF without its header", note("lazni.pdf", "application/pdf", text)],
      ["a text that is not UTF-8", note("b.txt", "text/plain", Buffer.from([0xff, 0xfe, 0x00]))],
      ["a text with a control character", note("b.txt", "text/plain", Buffer.from("a\u0007b"))],
      ["Base64 that is not canonical", note("b.txt", "text/plain", "YWJjZA=x")],
      ["Base64 with padding bits", note("b.txt", "text/plain", "YR==")],
      ["a file name with a path", note("mapa/b.txt", "text/plain", text)],
      ["a file name with surrounding spaces", note(" b.txt", "text/plain", text)],
      ["an empty file name", note("", "text/plain", text)],
      ["a file over 1 MiB", note("v.txt", "text/plain", Buffer.alloc(1_048_577, 0x61))],
      [
        "an extra field",
        JSON.stringify({ ...JSON.parse(note("b.txt", "text/plain", text)), grade: 5 }),
      ],
    ])("refuses %s before querying the database (422)", async (_why, body) => {
      const response = await call("POST", `${PATH}/notes`, STUDENT, body);
      expect(response.status).toBe(422);
      expect(query).not.toHaveBeenCalled();
    });

    it("takes a file of exactly 1 MiB", async () => {
      query.mockReturnValueOnce([{ result: { ...dbNote, byteSize: 1_048_576 } }]);
      const response = await call(
        "POST",
        `${PATH}/notes`,
        STUDENT,
        note("t.txt", "text/plain", Buffer.alloc(1_048_576, 0x62)),
      );
      expect(response.status).toBe(201);
    });

    it("refuses a note without a session (401) and a cross-origin one (403)", async () => {
      expect(
        (await call("POST", `${PATH}/notes`, undefined, note("b.txt", "text/plain", text))).status,
      ).toBe(401);
      const crossSite = await call(
        "POST",
        `${PATH}/notes`,
        STUDENT,
        note("b.txt", "text/plain", text),
        "https://druga.invalid",
      );
      expect(crossSite.status).toBe(403);
      expect(query).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["GET", PATH, "ZD403", 403, "forbidden"],
    ["POST", `${PATH}/invite`, "ZD409", 409, "conflict"],
    ["POST", `${PATH}/held`, "22008", 422, "invalid_input"],
  ] as const)("uses the database refusal for %s %s", async (method, path, dbCode, status, code) => {
    query.mockImplementationOnce(() => {
      throw Object.assign(new Error("test refusal"), { code: dbCode });
    });
    const response = await call(
      method,
      path,
      TEACHER,
      method === "GET" || path.endsWith("invite") ? undefined : '{"date":"2026-02-30"}',
    );
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
  });
});
