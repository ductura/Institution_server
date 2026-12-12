import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  ACTION_RECORD_ACTIONS,
  ACTION_RECORD_ACTOR_ROLES,
  ACTION_RECORD_DRAIN_MS,
  ACTION_RECORD_JOB_ACTIONS,
  ACTION_RECORD_QUEUE_WAIT_MS,
  ACTION_RECORD_SESSION_ACTIONS,
  ACTION_RECORD_SUBJECT_KINDS,
  ACTION_RECORD_SYSTEM_JOBS,
  ACTION_RECORD_TEACHING_ACTIONS,
  ACTION_RECORD_TEACHING_SUBJECT_KINDS,
  actionRecordStoreFor,
  checkActionRecord,
  createActionRecorder,
} from "./action-record.ts";

// Invented ids only.
const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
const SUBJECT = "00000000-0000-4000-8000-0000000000b1";
const REQUEST = "00000000-0000-4000-8000-0000000000c1";
const SESSION = "00000000-0000-4000-8000-0000000000d1";
// The shape server/session deviceLabel gives: version 8, RFC 9562 variant.
const DEVICE = "00000000-0000-8000-8000-0000000000e1";

const operatorSwitch = {
  actorKind: "account",
  actorId: ACCOUNT,
  actorRole: "operator",
  action: "app_state_changed",
  subjectKind: "app_state_change",
  subjectId: 7,
  requestId: REQUEST,
};
const login = {
  actorKind: "account",
  actorId: ACCOUNT,
  actorRole: "student",
  action: "login_succeeded",
  subjectKind: "session",
  subjectId: SESSION,
  requestId: REQUEST,
  sessionId: SESSION,
};
const job = {
  actorKind: "system",
  systemJob: "chain_check",
  action: "job_completed",
  subjectKind: "none",
};

const grade = {
  actorKind: "account",
  actorId: ACCOUNT,
  actorRole: "teacher",
  action: "grade_changed",
  subjectKind: "work",
  subjectId: SUBJECT,
  requestId: REQUEST,
};

const viewerRead = {
  actorKind: "account",
  actorId: ACCOUNT,
  actorRole: "institution_admin",
  action: "sessions_viewed",
  subjectKind: "account",
  subjectId: SUBJECT,
  requestId: REQUEST,
};

const REFUSED = { ok: false, error: { code: "ACTION_RECORD_REFUSED" } };

describe("checkActionRecord: the actions of teaching (KONZ-NASTAVA-SRV)", () => {
  it.each(
    ACTION_RECORD_TEACHING_ACTIONS.flatMap((action) =>
      ACTION_RECORD_TEACHING_SUBJECT_KINDS.map((subjectKind) => [action, subjectKind] as const),
    ),
  )("takes %s by a teacher on a %s", (action, subjectKind) => {
    expect(checkActionRecord({ ...grade, action, subjectKind })).toEqual({
      ok: true,
      value: { ...grade, action, subjectKind, systemJob: null, sessionId: null, deviceLabel: null },
    });
  });

  it.each([
    ["a student", { ...grade, actorRole: "student" }],
    ["an operator", { ...grade, actorRole: "operator" }],
    ["an administrator of the institution", { ...grade, actorRole: "institution_admin" }],
    [
      "a job of the system",
      {
        actorKind: "system",
        systemJob: "backup",
        action: "grade_given",
        subjectKind: "work",
        subjectId: SUBJECT,
      },
    ],
    ["a subject that is an account", { ...grade, subjectKind: "account" }],
    ["a subject that is a session", { ...grade, subjectKind: "session" }],
    ["no subject", { ...grade, subjectKind: "none", subjectId: null }],
    ["no request", { ...grade, requestId: null }],
    ["a grade as free text", { ...grade, action: "ocjena 5" }],
    ["the grade itself as a key", { ...grade, level: 2 }],
  ])("refuses a teaching action by or on %s", (_why, input) => {
    expect(checkActionRecord(input)).toEqual(REFUSED);
  });

  it("adds assignment to the subject kinds and every teaching action to the actions", () => {
    expect(
      checkActionRecord({ ...operatorSwitch, subjectKind: "assignment", subjectId: SUBJECT }),
    ).toMatchObject({ ok: true });
    expect(ACTION_RECORD_SUBJECT_KINDS).toContain("assignment");
    for (const action of ACTION_RECORD_TEACHING_ACTIONS) {
      expect(ACTION_RECORD_ACTIONS).toContain(action);
    }
  });
});

describe("checkActionRecord", () => {
  it("takes an operator action, a login with its session and a job of the system", () => {
    expect(checkActionRecord(operatorSwitch)).toEqual({
      ok: true,
      value: {
        ...operatorSwitch,
        subjectId: "7",
        systemJob: null,
        sessionId: null,
        deviceLabel: null,
      },
    });
    expect(checkActionRecord(login)).toMatchObject({ ok: true, value: { sessionId: SESSION } });
    expect(checkActionRecord(job)).toEqual({
      ok: true,
      value: {
        ...job,
        actorId: null,
        actorRole: null,
        subjectId: null,
        requestId: null,
        sessionId: null,
        deviceLabel: null,
      },
    });
  });

  it("takes the device label of an account action as the server issued it", () => {
    expect(checkActionRecord({ ...operatorSwitch, deviceLabel: DEVICE })).toMatchObject({
      ok: true,
      value: { deviceLabel: DEVICE, sessionId: null },
    });
    expect(checkActionRecord({ ...login, deviceLabel: DEVICE })).toMatchObject({
      ok: true,
      value: { deviceLabel: DEVICE, sessionId: SESSION },
    });
  });

  it.each([
    ["free text as the action", { ...operatorSwitch, action: "promijenio stanje aplikacije" }],
    ["a role outside the list", { ...operatorSwitch, actorRole: "superuser" }],
    ["a subject kind outside the list", { ...operatorSwitch, subjectKind: "oib" }],
    ["an e-mail as the account", { ...operatorSwitch, actorId: "ana.izmisljena@primjer.invalid" }],
    [
      "an OIB as the subject",
      { ...operatorSwitch, subjectKind: "account", subjectId: "12345678903" },
    ],
    ["an OIB as the account", { ...operatorSwitch, actorId: "12345678903" }],
    ["a number as an account subject", { ...operatorSwitch, subjectKind: "account", subjectId: 7 }],
    ["a uuid as the change of state", { ...operatorSwitch, subjectId: SUBJECT }],
    ["a digit string as the change of state", { ...operatorSwitch, subjectId: "7" }],
    ["a change of state that is not whole", { ...operatorSwitch, subjectId: 7.5 }],
    ["a change of state of zero", { ...operatorSwitch, subjectId: 0 }],
    ["an upper-case id", { ...operatorSwitch, actorId: ACCOUNT.toUpperCase().replace("A1", "B1") }],
    ["a login without its session", { ...login, sessionId: undefined }],
    ["an access event without its session", { ...login, action: "access_denied", sessionId: null }],
    ["an account action without its request", { ...operatorSwitch, requestId: null }],
    ["an account without its role", { ...operatorSwitch, actorRole: undefined }],
    ["an account completing a job", { ...operatorSwitch, action: "job_completed" }],
    ["an account naming a job", { ...operatorSwitch, systemJob: "backup" }],
    ["a subject kind without its id", { ...operatorSwitch, subjectId: null }],
    ["an id with the subject none", { ...operatorSwitch, subjectKind: "none" }],
    ["an account subject with an upper-case id", { ...login, subjectId: SUBJECT.toUpperCase() }],
    ["an actor kind outside the list", { ...operatorSwitch, actorKind: "person" }],
    ["a job outside the list", { ...job, systemJob: "cleanup" }],
    ["a system job with an account", { ...job, actorId: ACCOUNT }],
    ["a system job with a session", { ...job, sessionId: SESSION }],
    ["a system job with a device", { ...job, deviceLabel: DEVICE }],
    ["a device label that is a random uuid (version 4)", { ...login, deviceLabel: SESSION }],
    ["a device label in upper case", { ...login, deviceLabel: DEVICE.toUpperCase() }],
    [
      "a device label of the wrong variant",
      { ...login, deviceLabel: DEVICE.replace("-8000-8", "-8000-c") },
    ],
    ["a device name from the client", { ...login, deviceLabel: "Anin laptop" }],
    ["a device label as a number", { ...login, deviceLabel: 1 }],
    ["a system job doing an account action", { ...job, action: "log_read" }],
    ["a key outside the record (free text)", { ...operatorSwitch, note: "slobodan tekst" }],
    ["a password key", { ...login, password: "tajna" }],
    ["a missing action", { actorKind: "system", systemJob: "backup", subjectKind: "none" }],
  ])("refuses %s", (_why, input) => {
    expect(checkActionRecord(input)).toEqual(REFUSED);
  });

  it("refuses what is no plain object, and never runs a getter or a proxy trap", () => {
    const getter = vi.fn(() => "app_state_changed");
    const withGetter = { ...operatorSwitch };
    Object.defineProperty(withGetter, "action", { get: getter, enumerable: true });
    const trap = vi.fn(() => undefined);
    const proxy = new Proxy({ ...operatorSwitch }, { get: trap, getOwnPropertyDescriptor: trap });
    for (const input of [null, "app_state_changed", 7, [operatorSwitch], new Map(), withGetter]) {
      expect(checkActionRecord(input)).toEqual(REFUSED);
    }
    expect(checkActionRecord(proxy)).toEqual(REFUSED);
    expect(getter).not.toHaveBeenCalled();
    expect(trap).not.toHaveBeenCalled();
    expect(
      checkActionRecord(Object.assign(Object.create({ evil: 1 }) as object, operatorSwitch)),
    ).toEqual(REFUSED);
  });

  it("keeps the session list and the job list inside the list of actions", () => {
    for (const action of [...ACTION_RECORD_SESSION_ACTIONS, ...ACTION_RECORD_JOB_ACTIONS]) {
      expect(ACTION_RECORD_ACTIONS).toContain(action);
    }
    expect(new Set(ACTION_RECORD_ACTIONS).size).toBe(ACTION_RECORD_ACTIONS.length);
  });
});

describe("the lists are the migration's", () => {
  // The up part of every logs migration, oldest first: a later ALTER that
  // drops and adds a CHECK again (20261118100000) holds its newest list.
  const directory = new URL("../../db/logs/migrations/", import.meta.url);
  const migrations = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(new URL(name, directory), "utf8").split("-- migrate:down")[0]!);
  /** The quoted codes of the first IN list of the newest definition of one named CHECK, in order. */
  const codesOf = (constraint: string, column: string): string[] => {
    const migration = migrations.findLast((text) =>
      text.includes(`CONSTRAINT ${constraint} CHECK (`),
    );
    expect(migration).toBeDefined();
    const start = migration!.indexOf(`CONSTRAINT ${constraint} CHECK (`);
    const list = migration!.indexOf(`${column} IN (`, start);
    expect(list).toBeGreaterThan(start);
    const body = migration!.slice(list, migration!.indexOf(")", list));
    return [...body.matchAll(/'([a-z_]+)'/gu)].map((m) => m[1]!);
  };

  it.each([
    ["action_record_actor_role", "actor_role", ACTION_RECORD_ACTOR_ROLES],
    ["action_record_system_job", "system_job", ACTION_RECORD_SYSTEM_JOBS],
    ["action_record_action", "action", ACTION_RECORD_ACTIONS],
    ["action_record_subject_kind", "subject_kind", ACTION_RECORD_SUBJECT_KINDS],
    ["action_record_session", "action NOT", ACTION_RECORD_SESSION_ACTIONS],
    ["action_record_teaching", "action NOT", ACTION_RECORD_TEACHING_ACTIONS],
    ["action_record_teaching", "subject_kind", ACTION_RECORD_TEACHING_SUBJECT_KINDS],
  ])("%s holds the same codes", (constraint, column, list) => {
    expect(codesOf(constraint, column)).toEqual([...list]);
  });
});

describe("createActionRecorder", () => {
  it("hands the checked row to the store without waiting and stores nothing refused", async () => {
    const append = vi.fn(() => new Promise<never>(() => undefined));
    const record = createActionRecorder({ store: { append } });
    const input = { ...operatorSwitch };
    expect(record(input)).toMatchObject({ ok: true });
    expect(record({ ...operatorSwitch, action: "slobodan tekst" })).toEqual(REFUSED);
    await Promise.resolve();
    await Promise.resolve();
    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0]).toEqual([
      { ...operatorSwitch, subjectId: "7", systemJob: null, sessionId: null, deviceLabel: null },
    ]);
  });

  it("never throws for a store that throws or rejects", async () => {
    const throwing = createActionRecorder({
      store: {
        append: () => {
          throw new Error("down");
        },
      },
    });
    const rejecting = createActionRecorder({
      store: { append: () => Promise.reject(new Error("down")) },
    });
    expect(throwing(job)).toMatchObject({ ok: true });
    expect(rejecting(job)).toMatchObject({ ok: true });
    await new Promise((resolve) => setImmediate(resolve));
  });

  // KONZ-PREGLED-VIDLJIV-SRV: one read may record a row per account it showed.
  it("appends one row at a time, in the order of the calls, after a failed one too", async () => {
    const pending: (() => void)[] = [];
    const started: string[] = [];
    const append = vi.fn((row: { subjectId: string | null }) => {
      started.push(row.subjectId!);
      if (started.length === 2) return Promise.reject(new Error("down"));
      return new Promise<void>((resolve) => pending.push(resolve));
    });
    const record = createActionRecorder({ store: { append } });
    const at = (n: number) => `acc00000-0000-4000-8000-00000000000${n}`;
    for (const n of [1, 2, 3]) {
      expect(record({ ...viewerRead, subjectKind: "account", subjectId: at(n) })).toMatchObject({
        ok: true,
      });
    }
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();
    expect(started).toEqual([at(1)]);
    pending.shift()!();
    await settle();
    // The second fails; the third still follows it.
    expect(started).toEqual([at(1), at(2), at(3)]);
  });

  it("waits for the row before at most ACTION_RECORD_QUEUE_WAIT_MS", async () => {
    vi.useFakeTimers();
    try {
      const started: string[] = [];
      const append = vi.fn((row: { subjectId: string | null }) => {
        started.push(row.subjectId!);
        return new Promise<never>(() => undefined);
      });
      const record = createActionRecorder({ store: { append } });
      const first = "acc00000-0000-4000-8000-000000000001";
      const second = "acc00000-0000-4000-8000-000000000002";
      record({ ...viewerRead, subjectKind: "account", subjectId: first });
      record({ ...viewerRead, subjectKind: "account", subjectId: second });
      await vi.advanceTimersByTimeAsync(ACTION_RECORD_QUEUE_WAIT_MS - 1);
      expect(started).toEqual([first]);
      await vi.advanceTimersByTimeAsync(1);
      expect(started).toEqual([first, second]);
    } finally {
      vi.useRealTimers();
    }
  });

  // KONZ-PREGLED-VIDLJIV-SRV review: the bound runs from the append before, not from the call.
  it("sends one append at a time when each one lasts longer than half the bound", async () => {
    vi.useFakeTimers();
    try {
      const lasts = Math.ceil(ACTION_RECORD_QUEUE_WAIT_MS * 0.6);
      const started: string[] = [];
      let inFlight = 0;
      let most = 0;
      const append = vi.fn((row: { subjectId: string | null }) => {
        started.push(row.subjectId!);
        inFlight += 1;
        most = Math.max(most, inFlight);
        return new Promise<void>((resolve) =>
          setTimeout(() => {
            inFlight -= 1;
            resolve();
          }, lasts),
        );
      });
      const record = createActionRecorder({ store: { append } });
      const at = (n: number) => `acc00000-0000-4000-8000-00000000000${n}`;
      for (const n of [1, 2, 3]) {
        record({ ...viewerRead, subjectKind: "account", subjectId: at(n) });
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(started).toEqual([at(1)]);
      await vi.advanceTimersByTimeAsync(lasts);
      expect(started).toEqual([at(1), at(2)]);
      // Past the bound counted from the call, the third still waits for the second.
      await vi.advanceTimersByTimeAsync(ACTION_RECORD_QUEUE_WAIT_MS - lasts + 1);
      expect(started).toEqual([at(1), at(2)]);
      await vi.advanceTimersByTimeAsync(2 * lasts - ACTION_RECORD_QUEUE_WAIT_MS - 1);
      expect(started).toEqual([at(1), at(2), at(3)]);
      await vi.advanceTimersByTimeAsync(lasts);
      expect(most).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drain waits for every queued row, also one recorded while it waits", async () => {
    const pending: (() => void)[] = [];
    const appended: string[] = [];
    const record = createActionRecorder({
      store: {
        append: (row) =>
          new Promise<void>((resolve) =>
            pending.push(() => {
              appended.push(row.subjectId!);
              resolve();
            }),
          ),
      },
    });
    const at = (n: number) => `acc00000-0000-4000-8000-00000000000${n}`;
    record({ ...viewerRead, subjectKind: "account", subjectId: at(1) });
    let drained = false;
    const done = record.drain().then(() => {
      drained = true;
    });
    record({ ...viewerRead, subjectKind: "account", subjectId: at(2) });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();
    pending.shift()!();
    await settle();
    expect(drained).toBe(false);
    pending.shift()!();
    await done;
    expect(appended).toEqual([at(1), at(2)]);
  });

  it("drain waits for held work and the rows it records, and a failed hold does not stop it", async () => {
    const appended: string[] = [];
    const record = createActionRecorder({
      store: {
        append: async (row) => {
          appended.push(row.subjectId!);
        },
      },
    });
    const at = (n: number) => `acc00000-0000-4000-8000-00000000000${n}`;
    let release!: () => void;
    const read = new Promise<void>((resolve) => {
      release = resolve;
    });
    // KONZ-UREDJAJ-TRAJNI-SRV: a read that records only once it answers.
    record.hold(
      read.then(() => record({ ...viewerRead, subjectKind: "account", subjectId: at(1) })),
    );
    record.hold(Promise.reject(new Error("down")));
    let drained = false;
    const done = record.drain().then(() => {
      drained = true;
    });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();
    expect(drained).toBe(false);
    release();
    await done;
    expect(appended).toEqual([at(1)]);
    // Once settled, nothing stays held: the next drain ends at once.
    await record.drain(10);
  });

  it("drain gives up after its bound for held work that never settles", async () => {
    vi.useFakeTimers();
    try {
      const record = createActionRecorder({ store: { append: async () => undefined } });
      record.hold(new Promise<never>(() => undefined));
      let drained = false;
      void record.drain(1_000).then(() => {
        drained = true;
      });
      await vi.advanceTimersByTimeAsync(999);
      expect(drained).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(drained).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drain gives up after its bound for a store that never answers, and never rejects", async () => {
    vi.useFakeTimers();
    try {
      const record = createActionRecorder({
        store: { append: () => new Promise<never>(() => undefined) },
      });
      record({ ...viewerRead });
      let drained = false;
      void record.drain(1_000).then(() => {
        drained = true;
      });
      await vi.advanceTimersByTimeAsync(999);
      expect(drained).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(drained).toBe(true);
      // Without a bound of its own it still ends within ACTION_RECORD_DRAIN_MS.
      let defaulted = false;
      void record.drain().then(() => {
        defaulted = true;
      });
      await vi.advanceTimersByTimeAsync(ACTION_RECORD_DRAIN_MS);
      expect(defaulted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("actionRecordStoreFor", () => {
  it("inserts the ten columns of the writer as parameters, never as SQL text", () => {
    const query = vi.fn();
    actionRecordStoreFor({ query }).append({
      actorKind: "account",
      actorId: ACCOUNT,
      actorRole: "student",
      systemJob: null,
      action: "login_succeeded",
      subjectKind: "session",
      subjectId: SESSION,
      requestId: REQUEST,
      sessionId: SESSION,
      deviceLabel: DEVICE,
    });
    expect(query).toHaveBeenCalledTimes(1);
    const [text, values] = query.mock.calls[0] as [string, unknown[]];
    expect(text).toMatch(
      /^INSERT INTO public\.action_record \(actor_kind, actor_id, actor_role, system_job, action, subject_kind, subject_id, request_id, session_id, device_label\) VALUES \(\$1/u,
    );
    expect(text).not.toContain(ACCOUNT);
    expect(values).toEqual([
      "account",
      ACCOUNT,
      "student",
      null,
      "login_succeeded",
      "session",
      SESSION,
      REQUEST,
      SESSION,
      DEVICE,
    ]);
  });
});
