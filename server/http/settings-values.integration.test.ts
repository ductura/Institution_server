// S-1J-g (DAN-826-1b; contract Ductus#1836 c.6934961046): PUT
// /api/v1/settings/values on a real server with the real pipeline, over a
// fake SettingsWriter. Every vector a socket can reach is sent as its bytes,
// cookie included (its token is valid since DAN-826-2b). Every refusal before
// the port leaves it uncalled.
// All values are invented.
import { readFileSync } from "node:fs";
import { connect } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  AppAdminReader,
  MyAccountReader,
  MyAccountRole,
  SecondFactorStatus,
  SecondFactorStatusReader,
  SettingsWriteOutcome,
  SettingsWriter,
  SettingWriteInput,
  TeacherAccessReader,
} from "../database/index.ts";

import { sessionTag } from "../session/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { createOperatorTrail, type OperatorTrail } from "./operator-trail.ts";
import { withSecondFactorGate } from "./second-factor-gate.ts";
import { createSettingsValuesPutRoute } from "./settings-values.ts";
import { type Running, startServer } from "./start.ts";

type Vector = {
  name: string;
  request: { headers: Record<string, string>; body?: unknown; rawBody?: string };
  response: { status: number; body: Record<string, unknown> };
};
const { vectors } = JSON.parse(
  readFileSync(new URL("../contracts/vectors/settings.values.put.json", import.meta.url), "utf8"),
) as { vectors: Vector[] };
const GOOD = vectors.find((v) => v.name === "saved")!.request;
const ORIGIN = GOOD.headers.origin!;
/** The vectors' own cookie; the cases outside the vectors use it too. */
const COOKIE = GOOD.headers.cookie!;
const TOKEN = COOKIE.slice("__Host-ductus_session=".length);
const BODY = GOOD.body as Record<string, unknown>;

/** What the fake writer answers for a vector that reaches it. */
function outcomeOf(v: Vector): SettingsWriteOutcome {
  if (v.response.status === 200) return { status: "saved", ...v.response.body } as never;
  const byCode = new Map<unknown, SettingsWriteOutcome>([
    ["not_found", { status: "not_found" }],
    ["bound_crossed", { status: "bound_crossed" }],
    ["unavailable", { status: "unavailable", reason: "db_down" }],
  ]);
  return byCode.get(v.response.body.code) ?? { status: "invalid" };
}

// The vectors' own trail only runs the write; the real trail is "the operator
// trail" below, and its own test operator-trail.test.ts.
const PASS: OperatorTrail = async (_token, _response, _who, run) => ({ ran: await run() });
/** By default the caller is no application administrator (app.my_app_admin() ZD403). */
const NOT_APP_ADMIN: AppAdminReader = async () => ({ ok: false, reason: "forbidden" });
/** The caller's confirmed teacher role (POST-SRV-NASTAVNIK-ZADANO); by default none. */
const teacherRole =
  (answer: "allowed" | "denied"): TeacherAccessReader =>
  async () => ({
    ok: true,
    access: answer,
    userId: "3f405162-7c8d-4e9f-a0b1-c2d3e4f50617",
    institutionId: "40516273-8d9e-4fa0-b1c2-d3e4f5061728",
  });

/** The caller's own account with these roles (POST-SRV-OPERATER-OSOBNO); by default none. */
const accountOf =
  (...roles: MyAccountRole[]): MyAccountReader =>
  async () => ({
    ok: true,
    value: {
      institution: { slug: "izmisljena", displayName: null },
      roles,
      displayName: null,
      unit: null,
    },
    userId: "3f405162-7c8d-4e9f-a0b1-c2d3e4f50617",
    institutionId: "40516273-8d9e-4fa0-b1c2-d3e4f5061728",
  });

/** The second-factor state server.ts's gate reads (IDE-2FA-SRV-PROVEDBA). */
const factor =
  (required: boolean): SecondFactorStatusReader =>
  async () => ({
    status: "read",
    value: {
      required,
      adminRequired: required,
      teacherRequired: false,
      totp: "none",
      webauthn: false,
      confirmed: false,
      recoveryCodesLeft: 0,
      locked: false,
    } satisfies SecondFactorStatus,
  });
/** By default no second factor is asked of the caller, so the handler decides. */
const NO_FACTOR_ASKED = factor(false);

let server: Running | undefined;
const calls: { token: string; write: SettingWriteInput }[] = [];
let answer: (write: SettingWriteInput) => Promise<SettingsWriteOutcome>;

async function start(
  outcome: () => Promise<SettingsWriteOutcome> | SettingsWriteOutcome,
  trail: OperatorTrail = PASS,
  appAdmin: AppAdminReader = NOT_APP_ADMIN,
  teacherAccess: TeacherAccessReader = teacherRole("denied"),
  secondFactor: SecondFactorStatusReader = NO_FACTOR_ASKED,
  readAccount: MyAccountReader = accountOf(),
) {
  answer = async () => outcome();
  const writer: SettingsWriter = {
    setValue: async (token, write) => {
      calls.push({ token, write });
      return answer(write);
    },
  };
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    // As server.ts mounts it: behind the second-factor gate.
    routes: withSecondFactorGate(
      [
        createSettingsValuesPutRoute({
          writer,
          trail,
          appAdmin,
          teacherAccess,
          readAccount,
          timeoutMs: 300,
        }),
      ],
      secondFactor,
    ),
  });
}
afterEach(async () => {
  calls.length = 0;
  await server?.close();
  server = undefined;
});

type Answer = { status: number; head: Record<string, string>; body: string };
function send(raw: Buffer): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = connect(server!.port, "127.0.0.1");
    let text = "";
    socket.write(raw);
    const finish = (): Answer => {
      const [head = "", ...rest] = text.split("\r\n\r\n");
      const headers: Record<string, string> = {};
      for (const field of head.split("\r\n").slice(1)) {
        const at = field.indexOf(":");
        headers[field.slice(0, at).toLowerCase()] = field.slice(at + 1).trim();
      }
      return { status: Number(head.split(" ")[1]), head: headers, body: rest.join("\r\n\r\n") };
    };
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const got = finish();
      if (!text.includes("\r\n\r\n")) return;
      if (Buffer.byteLength(got.body) >= Number(got.head["content-length"] ?? 0)) {
        socket.destroy();
        resolve(got);
      }
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(finish()));
  });
}

function request(headers: Record<string, string>, body: string | Buffer): Buffer {
  const all = { host: "127.0.0.1", "content-length": String(Buffer.byteLength(body)), ...headers };
  const lines = Object.entries(all).map(([k, v]) => `${k}: ${v}`);
  const head = `PUT /api/v1/settings/values HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`;
  return Buffer.concat([Buffer.from(head, "latin1"), Buffer.from(body)]);
}
const put = (body: string | Buffer, headers: Record<string, string> = {}) =>
  send(request({ ...GOOD.headers, cookie: COOKIE, ...headers }, body));
const refusal = (got: Answer) => JSON.parse(got.body) as { code: string; messageKey: string };

// A short body under a longer Content-Length is a wait (408) or a client gone
// on a real socket; the reader's own 400 is mutation-request.test.ts and
// "a client that stops mid-body" below.
const SOCKET_UNREACHABLE = new Set(["content-length-mismatch", "body-stream-error"]);
const REACHES_PORT = new Set(["not-callers-level", "bound-crossed", "unavailable"]);

describe("every vector of settings.values.put a socket can reach", () => {
  it.each(vectors.filter((v) => !SOCKET_UNREACHABLE.has(v.name)).map((v) => [v.name, v] as const))(
    "%s",
    async (_name, v) => {
      // "forbidden" is the gate's: an administrator without a confirmed second factor.
      await start(
        () => outcomeOf(v),
        PASS,
        NOT_APP_ADMIN,
        teacherRole("denied"),
        factor(v.name === "forbidden"),
      );
      const headers = v.request.headers;
      const got = await send(request(headers, v.request.rawBody ?? JSON.stringify(v.request.body)));
      expect(got.status).toBe(v.response.status);
      if (v.name === "content-length-invalid") return; // Node's parser answers -1 itself.
      expect(got.head["content-type"]?.split(";")[0]).toBe("application/json");
      expect(got.head["cache-control"]).toBe("no-store");
      expect(got.head["set-cookie"]).toBeUndefined();
      const body = JSON.parse(got.body) as Record<string, unknown>;
      if (v.response.status === 200) expect(body).toEqual(v.response.body);
      else expect(body).toEqual({ ...v.response.body, requestId: got.head["x-request-id"] });
      const reached = v.response.status === 200 || REACHES_PORT.has(v.name);
      expect(calls).toEqual(reached ? [expect.objectContaining({ token: TOKEN })] : []);
      if (v.response.status === 401 || v.response.status === 415) {
        expect(got.head.connection).toBe("close");
      }
    },
  );
});

const saved = () => outcomeOf(vectors[0]!);

describe("refusals before the port leave it uncalled", () => {
  it.each([
    ["two Content-Type", { "content-type": "application/json\r\ncontent-type: application/json" }],
    ["text/json", { "content-type": "text/json" }],
    ["application/jsonx", { "content-type": "application/jsonx" }],
  ])("%s is 415", async (_name, headers) => {
    await start(saved);
    const got = await put(JSON.stringify(BODY), headers);
    expect([got.status, refusal(got).code, calls.length]).toEqual([
      415,
      "unsupported_media_type",
      0,
    ]);
  });

  it.each([
    ["no cookie", "other=1"],
    ["two session cookies", `${COOKIE}; ${COOKIE}`],
    ["42 characters", `__Host-ductus_session=${"A".repeat(42)}`],
    ["a space inside", `__Host-ductus_session=${"A".repeat(21)} ${"A".repeat(21)}`],
    ["a tab inside", `__Host-ductus_session=${"A".repeat(21)}\t${"A".repeat(21)}`],
    ["NBSP", `__Host-ductus_session=${"A".repeat(42)}\u00a0`],
    ["percent-encoded", `__Host-ductus_session=${"A".repeat(40)}%41`],
  ])("cookie with %s is 401", async (_name, cookie) => {
    await start(saved);
    const got = await put(JSON.stringify(BODY), { cookie });
    expect([got.status, refusal(got).code, calls.length]).toEqual([401, "unauthorized", 0]);
  });

  it.each([
    ["its own mark", (tag: string) => `ductus-ended-${tag}=1`],
    ["the older shared mark", (tag: string) => `ductus-ended=${tag}`],
  ])(
    "an administrator's session cookie with %s of an ended session is 401 at the gate",
    async (_name, mark) => {
      // An administrator without a confirmed second factor (private finding 132).
      await start(saved, PASS, NOT_APP_ADMIN, teacherRole("denied"), factor(true));
      const institution = { ...BODY, level: "institution", key: "citation.style", value: "apa" };
      const got = await put(JSON.stringify(institution), {
        cookie: `${COOKIE}; ${mark(sessionTag(TOKEN)!)}`,
      });
      expect([got.status, refusal(got).code, calls.length]).toEqual([401, "unauthorized", 0]);
    },
  );

  it.each([
    ["invalid UTF-8", Buffer.from([0x7b, 0xff, 0x7d])],
    ["a byte order mark", `\ufeff${JSON.stringify(BODY)}`],
    ["NBSP between tokens", `{\u00a0${JSON.stringify(BODY).slice(1)}`],
  ])("%s is 400 invalid_json", async (_name, body) => {
    await start(saved);
    const got = await put(body);
    expect([got.status, refusal(got).code, calls.length]).toEqual([400, "invalid_json", 0]);
  });

  it.each([
    ["an array", "[]"],
    ["null", "null"],
    ["a number", "1"],
    ["a string", '"x"'],
    ["an eighth key", JSON.stringify({ ...BODY, extra: 1 })],
    ...["__proto__", "constructor", "toString"].map((key) => [
      `own key ${key}`,
      `${JSON.stringify(BODY).slice(0, -1)},"${key}":1}`,
    ]),
    ["a boolean as text", JSON.stringify({ ...BODY, value: "true" })],
    ...[14, 121].map((value) => [
      `idle minutes ${value}`,
      JSON.stringify({
        ...BODY,
        level: "network_security",
        key: "network.session_idle_minutes",
        value,
      }),
    ]),
    ...["\r\n", "\t", "\u00a0", "\u007f"].map((mark) => [
      `key with ${JSON.stringify(mark)}`,
      JSON.stringify({ ...BODY, key: `notifications.email${mark}` }),
    ]),
    ["a Windows path key", JSON.stringify({ ...BODY, key: "C:\\x" })],
    [
      "a duplicate key whose last value is wrong",
      `${JSON.stringify(BODY).slice(0, -1)},"value":"x"}`,
    ],
  ])("%s is 422 invalid_input", async (_name, body) => {
    await start(saved);
    const got = await put(body as string);
    expect([got.status, refusal(got).code, calls.length]).toEqual([422, "invalid_input", 0]);
    expect(refusal(got).messageKey).toBe("errors.invalidInput");
  });

  it("a client that stops mid-body never reaches the port", async () => {
    await start(saved);
    const got = await send(
      request({ ...GOOD.headers, cookie: COOKIE, "content-length": "113" }, "{"),
    );
    expect(got.status).toBe(408);
    expect(calls).toEqual([]);
  });
});

describe("the port's outcome", () => {
  it.each([
    ["unauthenticated", () => ({ status: "unauthenticated" }), 401, "unauthorized"],
    ["invalid", () => ({ status: "invalid" }), 422, "invalid_input"],
    ["an unknown status", () => ({ status: "other" }), 503, "unavailable"],
    ["a throw", () => Promise.reject(new Error("izmišljena tajna poruka")), 503, "unavailable"],
  ])("%s", async (_name, outcome, status, code) => {
    await start(outcome as () => Promise<SettingsWriteOutcome>);
    const got = await put(JSON.stringify(BODY));
    expect([got.status, refusal(got).code, calls.length]).toEqual([status, code, 1]);
    expect(got.body).not.toContain("izmišljena");
  });

  it("a duplicate key reaches the port with its last value (JSON.parse)", async () => {
    await start(saved);
    await put(`${JSON.stringify(BODY).slice(0, -1)},"value":true}`);
    expect(calls.map((c) => c.write.value)).toEqual([true]);
  });

  it("answers only key, value, bound and changed", async () => {
    await start(() => ({ ...saved(), secret: "x" }) as never);
    const got = await put(JSON.stringify(BODY));
    expect(JSON.parse(got.body)).toEqual({
      key: "notifications.email",
      value: false,
      bound: null,
      changed: true,
    });
  });
});

// SIG-OPERATER-TRAG: the real trail over a fake session and log. Invented ids.
describe("the operator trail", () => {
  const USER = "3c4d5e6f-7081-4293-a4b5-c6d7e8f90a1b";
  const INSTITUTION = "7e8f9a0b-1c2d-4e3f-8a5b-6c7d8e9f0a1b";

  function trailed(
    actor = { userId: USER as string | null, institutionId: INSTITUTION as string | null },
  ) {
    const reads = vi.fn(async (_token: string) => actor);
    const log = vi.fn(async (record: unknown) => ({ ok: true as const, value: record as never }));
    const trail = createOperatorTrail({
      actors: { currentActor: reads } as never,
      write: log,
      now: () => new Date("2026-12-11T10:00:00.000Z"),
    });
    const records = () => log.mock.calls.map(([record]) => record as Record<string, unknown>);
    return { trail, reads, records };
  }
  // A key of each level's own in the settings catalogue (server/domain/settings).
  // Pairs, not object keys, so the snake_case level stays a value (naming-convention).
  const KEYS: ReadonlyMap<string, { key: string; value: unknown }> = new Map([
    ["personal", { key: "notifications.email", value: false }],
    ["institution", { key: "citation.style", value: "apa" }],
    ["network_security", { key: "network.session_idle_minutes", value: 60 }],
    ["system", { key: "backup.enabled", value: true }],
  ]);
  const at = (level: string) => JSON.stringify({ ...BODY, level, ...KEYS.get(level) });
  const record = (accountKind: string, action: string, outcome: string) => ({
    event: "admin.action",
    accountKind,
    fields: { action, outcome, institutionId: INSTITUTION, userId: USER },
  });

  it.each([
    ["institution", "institution_admin", "change_institution_settings"],
    ["network_security", "institution_admin", "change_network_security_settings"],
    ["system", "app_admin", "change_system_settings"],
  ])("a saved write of %s is one succeeded record of %s", async (level, kind, action) => {
    const { trail, records } = trailed();
    await start(saved, trail);
    const got = await put(at(level));
    expect(got.status).toBe(200);
    expect(records()).toEqual([expect.objectContaining(record(kind, action, "succeeded"))]);
    expect(records()[0]?.requestId).toEqual(expect.any(String));
  });

  // Codex P2 on #1572: network_security has two writers since APP-ADMIN-PRIJAVA,
  // so the record names the kind the caller's account holds, never a fixed one.
  describe("network_security names the caller's own administrator kind", () => {
    const APP_ADMIN: AppAdminReader = async () => ({
      ok: true,
      since: new Date("2026-12-10T09:00:00.000Z"),
    });

    it.each([
      ["an application administrator", "app_admin", APP_ADMIN],
      ["an institution administrator", "institution_admin", NOT_APP_ADMIN],
    ])("a saved write by %s is one record of %s", async (_name, kind, appAdmin) => {
      const asked = vi.fn(appAdmin);
      const { trail, records } = trailed();
      await start(saved, trail, asked);
      expect((await put(at("network_security"))).status).toBe(200);
      expect(asked.mock.calls).toEqual([[TOKEN]]);
      expect(records()).toEqual([
        expect.objectContaining(record(kind, "change_network_security_settings", "succeeded")),
      ]);
    });

    it("a crossed bound by an application administrator is a failed record of app_admin", async () => {
      const { trail, records } = trailed();
      await start(() => ({ status: "bound_crossed" }), trail, APP_ADMIN);
      expect((await put(at("network_security"))).status).toBe(409);
      expect(records()).toEqual([
        expect.objectContaining(record("app_admin", "change_network_security_settings", "failed")),
      ]);
    });

    it("a write refused by the database leaves no record, whatever the kind", async () => {
      const { trail, records } = trailed();
      await start(() => ({ status: "not_found" }), trail, APP_ADMIN);
      expect((await put(at("network_security"))).status).toBe(404);
      expect(records()).toEqual([]);
    });

    it("no session in the check is 401: no write, no record", async () => {
      const { trail, reads, records } = trailed();
      await start(saved, trail, async () => ({ ok: false, reason: "unauthenticated" }));
      const got = await put(at("network_security"));
      expect([got.status, refusal(got).code, calls.length]).toEqual([401, "unauthorized", 0]);
      expect([reads.mock.calls.length, records()]).toEqual([0, []]);
    });

    it("a fault of the check is 503: no write, no record", async () => {
      const { trail, records } = trailed();
      await start(saved, trail, () => Promise.reject(new Error("izmišljeni kvar")));
      const got = await put(at("network_security"));
      expect([got.status, calls.length, records()]).toEqual([503, 0, []]);
    });

    it.each(["institution", "system", "personal"])(
      "the %s level does not ask the check",
      async (level) => {
        const asked = vi.fn(APP_ADMIN);
        const { trail } = trailed();
        await start(saved, trail, asked);
        expect((await put(at(level))).status).toBe(200);
        expect(asked).not.toHaveBeenCalled();
      },
    );
  });

  it("a crossed bound proves the administrator: one failed record", async () => {
    const { trail, records } = trailed();
    await start(() => ({ status: "bound_crossed" }), trail);
    const got = await put(at("institution"));
    expect([got.status, refusal(got).code]).toEqual([409, "bound_crossed"]);
    expect(records()).toEqual([
      expect.objectContaining(record("institution_admin", "change_institution_settings", "failed")),
    ]);
    expect(records()[0]?.requestId).toBe(got.head["x-request-id"]);
  });

  // A refusal of the role, a shape the database refused before its role
  // check, or a fault proves no account kind: no record claims one.
  it.each([
    ["not the caller's level", () => ({ status: "not_found" }), 404],
    ["refused by the database", () => ({ status: "invalid" }), 422],
    ["unavailable", () => ({ status: "unavailable", reason: "db_down" }), 503],
    ["a throw", () => Promise.reject(new Error("izmišljeni kvar")), 503],
  ])("%s writes no administrator record", async (_name, outcome, status) => {
    const { trail, records } = trailed();
    await start(outcome as () => Promise<SettingsWriteOutcome>, trail);
    const got = await put(at("institution"));
    expect([got.status, calls.length]).toEqual([status, 1]);
    expect(records()).toEqual([]);
  });

  // The course level has no key in the catalogue yet, so only personal reaches the port.
  it("the personal level does not run through the trail", async () => {
    const { trail, reads, records } = trailed();
    await start(saved, trail);
    expect((await put(at("personal"))).status).toBe(200);
    expect([reads.mock.calls.length, records(), calls.length]).toEqual([0, [], 1]);
  });

  it("a body the catalogue refuses never reaches the port and leaves no record", async () => {
    const { trail, records } = trailed();
    await start(saved, trail);
    const got = await put(JSON.stringify({ ...BODY, level: "institution" }));
    expect([got.status, calls.length, records()]).toEqual([422, 0, []]);
  });

  it.each([
    ["no user", { userId: null, institutionId: null }, 401, "unauthorized"],
    ["no institution", { userId: USER, institutionId: null }, 503, "unavailable"],
  ])("with %s the trail refuses: %s and no write", async (_name, actor, status, code) => {
    const { trail, records } = trailed(actor);
    await start(saved, trail);
    const got = await put(at("institution"));
    expect([got.status, refusal(got).code, calls.length, records()]).toEqual([status, code, 0, []]);
  });
});

// POST-SRV-NASTAVNIK-ZADANO (Daniel 12. 12. 2026.): a teacher.* key of a caller
// without the confirmed teacher role is refused before the port. The contract
// of this route has no 403 for it (contracts:breaking), so the refusal is the
// contract's 422, as any key the caller may not hold.
describe("the teacher's own defaults", () => {
  // BODY is a personal write with no bound; only the key and value change.
  const teacherBody = JSON.stringify({
    ...BODY,
    key: "teacher.default_late",
    value: "prima_s_oznakom",
  });

  it("refuses a student's teacher.* write with 422 and writes nothing", async () => {
    await start(() => ({ status: "invalid" }));
    const got = await put(teacherBody);
    expect(got.status).toBe(422);
    expect(refusal(got).code).toBe("invalid_input");
    expect(calls).toEqual([]);
  });

  it("passes a teacher's write to the port", async () => {
    await start(
      () => ({
        status: "saved",
        key: "teacher.default_late",
        value: "prima_s_oznakom",
        bound: null,
        changed: true,
      }),
      PASS,
      NOT_APP_ADMIN,
      teacherRole("allowed"),
    );
    const got = await put(teacherBody);
    expect(got.status).toBe(200);
    expect(calls.map((call) => call.write.key)).toEqual(["teacher.default_late"]);
  });
});

// POST-SRV-OPERATER-OSOBNO (Daniel 12. 12. 2026.): an operator.* key is the
// network engineer's alone. The contract of this route has a 403 forbidden, so
// every other role gets it, before the port.
describe("the operator's own settings", () => {
  const operatorBody = (value: unknown = 30) =>
    JSON.stringify({ ...BODY, key: "operator.refresh_seconds", value });
  const as = (readAccount: MyAccountReader) =>
    start(
      () => ({
        status: "saved",
        key: "operator.refresh_seconds",
        value: 30,
        bound: null,
        changed: true,
      }),
      PASS,
      NOT_APP_ADMIN,
      teacherRole("allowed"),
      NO_FACTOR_ASKED,
      readAccount,
    );

  it.each<[string, MyAccountRole[]]>([
    ["no role", []],
    ["a student", ["student"]],
    ["a teacher", ["teacher"]],
    ["an institution administrator", ["institution_admin", "teacher"]],
  ])("refuses %s with 403 and writes nothing", async (_name, roles) => {
    await as(accountOf(...roles));
    for (const value of [30, null]) {
      const got = await put(operatorBody(value));
      expect(got.status).toBe(403);
      expect(refusal(got).code).toBe("forbidden");
    }
    expect(calls).toEqual([]);
  });

  it("passes a network engineer's write to the port", async () => {
    await as(accountOf("network_engineer"));
    expect((await put(operatorBody())).status).toBe(200);
    expect(calls.map((call) => call.write.key)).toEqual(["operator.refresh_seconds"]);
  });

  it("answers 401 for a closed session and 422 for a value outside the limits", async () => {
    await as(async () => ({ ok: false, reason: "unauthenticated" }));
    expect((await put(operatorBody())).status).toBe(401);
    expect((await put(operatorBody(9))).status).toBe(422);
    expect(calls).toEqual([]);
  });
});
