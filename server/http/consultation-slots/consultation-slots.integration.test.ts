import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createConsultationSlotRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const STUDENT = "s".repeat(43);
const TEACHER = "t".repeat(43);
const STRANGER = "x".repeat(43);
const ID = "00000000-0000-4000-8000-000000000001";
const PATH = "/api/v1/works/doc-izmisljeni/consultation-slots";
const ITEM = `${PATH}/${ID}`;
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const START = "2026-12-04T12:00:00.000Z";
const NEXT = "2026-12-05T13:00:00.000Z";
const PROPOSED = "2026-11-20T11:11:00.000Z";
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
    routes: createConsultationSlotRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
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

const TOPIC = "Izmišljena tema: struktura uvoda";

function dbSlot(state: string, startsAt = START, topic: string | null = null) {
  return [{ id: ID, startsAt: new Date(startsAt), proposedAt: new Date(PROPOSED), state, topic }];
}

describe("work consultation slots", () => {
  it("returns an empty list and creates a student's request", async () => {
    query
      .mockReturnValueOnce([])
      .mockReturnValueOnce([{ id: ID }])
      .mockReturnValueOnce(dbSlot("requested"));
    const empty = await call("GET", PATH, STUDENT);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ slots: [] });
    expect(query).toHaveBeenNthCalledWith(
      1,
      STUDENT,
      expect.stringMatching(
        /institution\.consultation_slot_details\(\$1\) WHERE state IN \('requested', 'countered', 'confirmed'\)/u,
      ),
      ["doc-izmisljeni"],
    );

    const created = await call("POST", PATH, STUDENT, JSON.stringify({ startsAt: START }));
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    expect(await created.json()).toEqual({
      id: ID,
      startsAt: START,
      proposedAt: PROPOSED,
      state: "requested",
      topic: null,
    });
    expect(query).toHaveBeenNthCalledWith(
      2,
      STUDENT,
      expect.stringContaining(
        "institution.request_consultation_slot_detail($1, $2::timestamptz, $3::text,",
      ),
      ["doc-izmisljeni", START, null],
    );
    expect(query).toHaveBeenNthCalledWith(
      3,
      STUDENT,
      expect.stringContaining(
        "institution.consultation_slot_details($1) WHERE id = $2::uuid AND state IN",
      ),
      ["doc-izmisljeni", ID],
    );
  });

  it("passes a topic to the database and returns it in the list", async () => {
    query
      .mockReturnValueOnce([{ id: ID }])
      .mockReturnValueOnce(dbSlot("requested", START, TOPIC))
      .mockReturnValueOnce(dbSlot("requested", START, TOPIC));
    const created = await call(
      "POST",
      PATH,
      STUDENT,
      JSON.stringify({ startsAt: START, topic: TOPIC }),
    );
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ state: "requested", topic: TOPIC });
    expect(query).toHaveBeenNthCalledWith(1, STUDENT, expect.any(String), [
      "doc-izmisljeni",
      START,
      TOPIC,
    ]);
    const listed = await call("GET", PATH, TEACHER);
    expect(await listed.json()).toEqual({
      slots: [{ id: ID, startsAt: START, proposedAt: PROPOSED, state: "requested", topic: TOPIC }],
    });
  });

  it("sends the request key in lowercase and reads a slot closed since then as requested (ARH-S9b)", async () => {
    query.mockReturnValueOnce([{ id: ID }]).mockReturnValueOnce(dbSlot("withdrawn"));
    const body = JSON.stringify({ startsAt: START, requestKey: REQUEST_KEY });
    const repeated = await call("POST", PATH, STUDENT, body);
    expect(repeated.status).toBe(201);
    expect(await repeated.json()).toMatchObject({ id: ID, state: "requested" });
    expect(query).toHaveBeenNthCalledWith(
      1,
      STUDENT,
      expect.stringContaining("institution.request_consultation_slot_with_key("),
      ["doc-izmisljeni", REQUEST_KEY.toLowerCase(), START, null],
    );
  });

  it("refuses a request key that is not a UUID before the database (ARH-S9b)", async () => {
    const body = JSON.stringify({ startsAt: START, requestKey: "nije-uuid" });
    expect((await call("POST", PATH, STUDENT, body)).status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it("answers 503, not a closed state, when the written slot is no longer open", async () => {
    query.mockReturnValueOnce([{ id: ID }]).mockReturnValueOnce([]);
    const response = await call("PATCH", ITEM, TEACHER, '{"action":"confirm"}');
    expect(response.status).toBe(503);
  });

  it.each([
    [TEACHER, { action: "confirm" }, "confirmed", START, null],
    [TEACHER, { action: "counter", startsAt: NEXT }, "countered", NEXT, NEXT],
    [STUDENT, { action: "accept" }, "confirmed", NEXT, null],
  ] as const)(
    "passes the transition to the database for %s %j",
    async (token, input, state, startsAt, time) => {
      query.mockReturnValueOnce([{ id: ID }]).mockReturnValueOnce(dbSlot(state, startsAt, TOPIC));
      const updated = await call("PATCH", ITEM, token, JSON.stringify(input));
      expect(updated.status).toBe(200);
      expect(await updated.json()).toEqual({
        id: ID,
        startsAt,
        proposedAt: PROPOSED,
        state,
        topic: TOPIC,
      });
      expect(query).toHaveBeenCalledWith(
        token,
        expect.stringContaining(
          "institution.act_on_consultation_slot($1, $2::uuid, $3, $4::timestamptz)",
        ),
        ["doc-izmisljeni", ID, input.action, time],
      );
    },
  );

  it.each([
    ["POST", PATH, undefined, "{}", 401],
    ["GET", PATH.replaceAll("doc-izmisljeni", "%00"), STUDENT, undefined, 404],
    ["PATCH", `${PATH}/neispravan-id`, TEACHER, "{}", 404],
    ["POST", PATH, STUDENT, "{", 400],
    ["POST", PATH, STUDENT, '{"startsAt":"2026-12-04"}', 422],
    ["POST", PATH, STUDENT, JSON.stringify({ startsAt: START, state: "confirmed" }), 422],
    ["PATCH", ITEM, TEACHER, '{"action":"counter"}', 422],
    ["PATCH", ITEM, TEACHER, JSON.stringify({ action: "confirm", startsAt: START }), 422],
    ["PATCH", ITEM, STUDENT, '{"action":"request"}', 422],
    ["PATCH", ITEM, STUDENT, '{"action":"withdraw"}', 422],
    ["PATCH", ITEM, TEACHER, '{"action":"decline"}', 422],
    ["PATCH", ITEM, TEACHER, '{"action":"cancel"}', 422],
    ["POST", PATH, STUDENT, JSON.stringify({ startsAt: START, topic: "   " }), 422],
    ["POST", PATH, STUDENT, JSON.stringify({ startsAt: START, topic: "" }), 422],
    ["POST", PATH, STUDENT, JSON.stringify({ startsAt: START, topic: "a".repeat(201) }), 422],
    ["POST", PATH, STUDENT, JSON.stringify({ startsAt: START, topic: null }), 422],
  ] as const)(
    "refuses an invalid %s %s before querying the database",
    async (method, path, token, body, status) => {
      expect((await call(method, path, token, body)).status).toBe(status);
      expect(query).not.toHaveBeenCalled();
    },
  );

  it("refuses a cross-origin PATCH before querying the database", async () => {
    const response = await call(
      "PATCH",
      ITEM,
      TEACHER,
      '{"action":"confirm"}',
      "https://druga.invalid",
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "origin_mismatch" });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ["GET", PATH, STRANGER, undefined, "ZD403", 403, "forbidden"],
    ["PATCH", ITEM, STUDENT, '{"action":"confirm"}', "ZD403", 403, "forbidden"],
    ["PATCH", ITEM, TEACHER, '{"action":"confirm"}', "ZD409", 409, "conflict"],
    [
      "POST",
      PATH,
      STUDENT,
      JSON.stringify({ startsAt: START, requestKey: REQUEST_KEY }),
      "ZD409",
      422,
      "invalid_input",
    ],
    ["POST", PATH, STUDENT, '{"startsAt":"2026-02-30T12:00:00Z"}', "22008", 422, "invalid_input"],
  ] as const)(
    "uses the database refusal for %s %s",
    async (method, path, token, body, dbCode, status, code) => {
      query.mockImplementationOnce(() => {
        throw Object.assign(new Error("test refusal"), { code: dbCode });
      });
      const response = await call(method, path, token, body);
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ code });
    },
  );
});
