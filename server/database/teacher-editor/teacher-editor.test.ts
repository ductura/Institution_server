// The teacher editor port over a fake withActor: the statements and their
// parameters, the refusals as outcomes, every row checked. Every value is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { createTeacherEditorStore, plansOf, usageOf } from "./teacher-editor.ts";

const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const T1 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const P1 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c11";
const P2 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c12";
const I1 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c21";
const I2 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c22";
const NODE = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c31";
const MINUTE = new Date("2026-12-10T09:30:00.000Z");
const MINUTE_ISO = "2026-12-10T09:30:00.000Z";
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

type Seen = { token: unknown; sql: string; values: readonly unknown[] };

function fake(answer: unknown[] | Error) {
  const seen: Seen[] = [];
  const withActor = (async (token, fn) =>
    fn({
      async query(sql: string, values: readonly unknown[] = []) {
        seen.push({ token, sql, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer, rowCount: answer.length };
      },
    } as unknown as ActorTransaction)) as WithActor;
  return { store: createTeacherEditorStore(withRefs(withActor)), seen };
}

const planRow = (over: Record<string, unknown> = {}) => ({
  planId: P1,
  revision: "3",
  planAt: MINUTE,
  itemId: I1,
  position: 1,
  itemText: "Dopuniti uvod.",
  nodeId: null,
  seq: null,
  stepKind: null,
  stepState: null,
  stepText: null,
  stepAt: null,
  ...over,
});
const stepCols = (seq: number, kind: string, state: string, text: string | null = null) => ({
  seq,
  stepKind: kind,
  stepState: state,
  stepText: text,
  stepAt: MINUTE,
});

describe("usage", () => {
  it("reads the caller's usage and keeps the order of the rows", async () => {
    const { store, seen } = fake([
      { id: T1, uses: 2, lastUsedAt: MINUTE },
      { id: P1, uses: 0, lastUsedAt: null },
    ]);
    expect(await store.usage(TOKEN)).toEqual({
      status: "ok",
      entries: [
        { id: T1, useCount: 2, lastUsedAt: MINUTE_ISO },
        { id: P1, useCount: 0, lastUsedAt: null },
      ],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.token).toBe(TOKEN);
    expect(seen[0]?.sql).toContain("FROM collaboration.list_comment_template_usage()");
    expect(seen[0]?.values).toEqual([]);
  });

  it("reads the usage of the whole visible bank from its own function", async () => {
    const { store, seen } = fake([{ id: T1, uses: 2, lastUsedAt: MINUTE }]);
    expect(await store.bankUsage(TOKEN)).toEqual({
      status: "ok",
      entries: [{ id: T1, useCount: 2, lastUsedAt: MINUTE_ISO }],
    });
    expect(seen.map((call) => call.token)).toEqual([TOKEN]);
    expect(seen[0]?.sql).toContain("FROM collaboration.list_comment_bank_usage()");
    expect(seen[0]?.values).toEqual([]);
  });

  it("answers an empty list", async () => {
    expect(await fake([]).store.usage(TOKEN)).toEqual({ status: "ok", entries: [] });
  });

  it("is unavailable when one row is not what the function returns", async () => {
    for (const bad of [
      { id: "nije-uuid", uses: 0, lastUsedAt: null },
      { id: T1, uses: 1, lastUsedAt: null },
      { id: T1, uses: 0, lastUsedAt: MINUTE },
      { id: T1, uses: -1, lastUsedAt: null },
      { id: T1, uses: 1.5, lastUsedAt: MINUTE },
      { id: T1, uses: "2", lastUsedAt: MINUTE },
      { id: T1, uses: 1, lastUsedAt: new Date("2026-12-10T09:30:05.000Z") },
      { id: T1, uses: 1, lastUsedAt: "2026-12-10T09:30:00.000Z" },
    ]) {
      expect(await fake([bad]).store.usage(TOKEN)).toEqual({ status: "unavailable" });
    }
    // One bad row spoils the whole list.
    expect(
      await fake([
        { id: T1, uses: 1, lastUsedAt: MINUTE },
        { id: P1, uses: 3, lastUsedAt: null },
      ]).store.usage(TOKEN),
    ).toEqual({ status: "unavailable" });
  });

  it("turns the database refusals into outcomes and rethrows the rest", async () => {
    expect(await fake(coded("ZD401")).store.usage(TOKEN)).toEqual({ status: "unauthenticated" });
    expect(await fake(coded("ZD403")).store.usage(TOKEN)).toEqual({ status: "not_found" });
    expect(await fake(coded("ZD409")).store.usage(TOKEN)).toEqual({ status: "conflict" });
    expect(await fake(coded("ZD422")).store.usage(TOKEN)).toEqual({ status: "invalid_input" });
    await expect(fake(coded("XX000")).store.usage(TOKEN)).rejects.toThrow("izmišljeno");
    await expect(fake(new Error("bez koda")).store.usage(TOKEN)).rejects.toThrow("bez koda");
    await expect(fake(coded("ZD503")).store.usage(TOKEN)).rejects.toThrow();
  });

  it("rethrows an error whose code cannot be read", async () => {
    const hostile = new Proxy(new Error("izmišljeno"), {
      has() {
        throw new Error("zamka");
      },
    });
    await expect(fake(hostile).store.usage(TOKEN)).rejects.toThrow();
  });
});

describe("recordUse", () => {
  it("counts a use of one template and answers its row", async () => {
    const { store, seen } = fake([{ uses: 4, lastUsedAt: MINUTE }]);
    expect(await store.recordUse(TOKEN, T1)).toEqual({
      status: "ok",
      entry: { id: T1, useCount: 4, lastUsedAt: MINUTE_ISO },
    });
    expect(seen[0]?.sql).toContain("FROM collaboration.record_comment_template_use($1::uuid)");
    expect(seen[0]?.values).toEqual([T1]);
  });

  it("is unavailable for no row, two rows, or a row that disagrees with itself", async () => {
    const good = { uses: 1, lastUsedAt: MINUTE };
    expect(await fake([]).store.recordUse(TOKEN, T1)).toEqual({ status: "unavailable" });
    expect(await fake([good, good]).store.recordUse(TOKEN, T1)).toEqual({ status: "unavailable" });
    expect(await fake([{ uses: 0, lastUsedAt: MINUTE }]).store.recordUse(TOKEN, T1)).toEqual({
      status: "unavailable",
    });
    expect(await fake([{ uses: 2, lastUsedAt: null }]).store.recordUse(TOKEN, T1)).toEqual({
      status: "unavailable",
    });
    expect(await fake([good]).store.recordUse(TOKEN, "nije-uuid")).toEqual({
      status: "unavailable",
    });
  });

  it("maps the refusals", async () => {
    expect(await fake(coded("ZD403")).store.recordUse(TOKEN, T1)).toEqual({ status: "not_found" });
    expect(await fake(coded("ZD401")).store.recordUse(TOKEN, T1)).toEqual({
      status: "unauthenticated",
    });
    await expect(fake(coded("23505")).store.recordUse(TOKEN, T1)).rejects.toThrow();
  });
});

describe("usageOf", () => {
  it("accepts a count with a time and none without, and nothing else", () => {
    expect(usageOf({ uses: 0, lastUsedAt: null }, T1)).toEqual({
      id: T1,
      useCount: 0,
      lastUsedAt: null,
    });
    expect(usageOf({ uses: 2_147_483_647, lastUsedAt: MINUTE }, T1)?.useCount).toBe(2_147_483_647);
    expect(usageOf({ uses: 2_147_483_648, lastUsedAt: MINUTE }, T1)).toBeNull();
    expect(usageOf(undefined, T1)).toBeNull();
    expect(usageOf({ uses: 1, lastUsedAt: MINUTE }, 7)).toBeNull();
    expect(usageOf({ uses: 1, lastUsedAt: new Date(Number.NaN) }, T1)).toBeNull();
  });
});

describe("plans", () => {
  it("reads the plans of a work and groups items and steps in the order of the rows", async () => {
    const { store, seen } = fake([
      planRow({ nodeId: NODE, ...stepCols(1, "response", "revised", "Gotovo.") }),
      planRow({ ...stepCols(2, "decision", "returned", "Još jednom.") }),
      planRow({ ...stepCols(3, "response", "kept") }),
      planRow({ itemId: I2, position: 2, itemText: "Popraviti popis izvora." }),
      planRow({ planId: P2, revision: "4", itemId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c23" }),
    ]);
    const answer = await store.plans(TOKEN, DOCUMENT);
    expect(seen[0]?.sql).toContain("FROM collaboration.list_revision_plans_v2($1)");
    expect(seen[0]?.values).toEqual([DOCUMENT]);
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(answer.plans.map((p) => [p.id, p.revision, p.items.length])).toEqual([
      [P1, 3, 2],
      [P2, 4, 1],
    ]);
    expect(answer.plans[0]?.createdAt).toBe(MINUTE_ISO);
    expect(answer.plans[0]?.items[0]).toEqual({
      id: I1,
      position: 1,
      text: "Dopuniti uvod.",
      nodeId: NODE,
      steps: [
        { seq: 1, kind: "response", state: "revised", text: "Gotovo.", createdAt: MINUTE_ISO },
        { seq: 2, kind: "decision", state: "returned", text: "Još jednom.", createdAt: MINUTE_ISO },
        { seq: 3, kind: "response", state: "kept", text: null, createdAt: MINUTE_ISO },
      ],
    });
    expect(answer.plans[0]?.items[1]?.steps).toEqual([]);
    expect(answer.plans[0]?.items[1]?.nodeId).toBeNull();
  });

  it("answers an empty list and maps the refusals", async () => {
    expect(await fake([]).store.plans(TOKEN, DOCUMENT)).toEqual({ status: "ok", plans: [] });
    expect(await fake(coded("ZD403")).store.plans(TOKEN, DOCUMENT)).toEqual({
      status: "not_found",
    });
    expect(await fake(coded("ZD401")).store.plans(TOKEN, DOCUMENT)).toEqual({
      status: "unauthenticated",
    });
    await expect(fake(new Error("kvar")).store.plans(TOKEN, DOCUMENT)).rejects.toThrow("kvar");
  });

  it("is unavailable when a row is not what the function returns", async () => {
    for (const bad of [
      planRow({ planId: "nije-uuid" }),
      planRow({ revision: "0" }),
      planRow({ revision: "03" }),
      planRow({ revision: 3 }),
      planRow({ revision: "9007199254740993" }),
      planRow({ planAt: new Date("2026-12-10T09:30:01.000Z") }),
      planRow({ itemId: "x" }),
      planRow({ position: "1" }),
      planRow({ itemText: null }),
      planRow({ nodeId: 5 }),
      planRow({ ...stepCols(0, "response", "revised") }),
      planRow({ ...stepCols(1.5, "response", "revised") }),
      planRow({ ...stepCols(1, "other", "revised") }),
      planRow({ ...stepCols(1, "response", "accepted") }),
      planRow({ ...stepCols(1, "decision", "kept") }),
      planRow({ ...stepCols(1, "response", "revised", "x"), stepAt: null }),
      planRow({ ...stepCols(1, "response", "revised"), stepText: 5 }),
    ]) {
      expect(await fake([bad]).store.plans(TOKEN, DOCUMENT)).toEqual({ status: "unavailable" });
    }
  });

  it("is unavailable for a plan or an item that comes twice, apart", () => {
    expect(
      plansOf([
        planRow(),
        planRow({ planId: P2, itemId: I2 }),
        planRow({ itemId: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c24" }),
      ]),
    ).toBeNull();
    // The same item again after another item of its plan (interleaved).
    expect(plansOf([planRow(), planRow({ itemId: I2, position: 2 }), planRow()])).toBeNull();
    // The same item id under another plan.
    expect(plansOf([planRow(), planRow({ planId: P2 })])).toBeNull();
    // Consecutive rows of one item are its steps, not duplicates.
    expect(
      plansOf([
        planRow({ ...stepCols(1, "response", "kept") }),
        planRow({ ...stepCols(2, "decision", "accepted") }),
      ])?.[0]?.items[0]?.steps,
    ).toHaveLength(2);
  });
});

describe("createPlan", () => {
  const items = [{ text: "Dopuniti uvod." }, { text: "Popraviti popis izvora.", nodeId: NODE }];
  const created = [
    { planId: P1, planAt: MINUTE, itemId: I1, position: 1 },
    { planId: P1, planAt: MINUTE, itemId: I2, position: 2 },
  ];

  it("sends the items as JSON with a null nodeId when none was given and answers the plan", async () => {
    const { store, seen } = fake(created);
    const answer = await store.createPlan(TOKEN, DOCUMENT, 3, items);
    expect(seen[0]?.sql).toContain(
      "FROM collaboration.create_revision_plan($1, $2::bigint, $3::jsonb)",
    );
    expect(seen[0]?.values?.slice(0, 2)).toEqual([DOCUMENT, 3]);
    expect(JSON.parse(seen[0]?.values[2] as string)).toEqual([
      { text: "Dopuniti uvod.", nodeId: null },
      { text: "Popraviti popis izvora.", nodeId: NODE },
    ]);
    expect(answer).toEqual({
      status: "ok",
      plan: {
        id: P1,
        revision: 3,
        createdAt: MINUTE_ISO,
        items: [
          { id: I1, position: 1, text: "Dopuniti uvod.", nodeId: null, steps: [] },
          { id: I2, position: 2, text: "Popraviti popis izvora.", nodeId: NODE, steps: [] },
        ],
      },
    });
  });

  it("asks nothing for a revision that is not a positive safe integer", async () => {
    for (const revision of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      const { store, seen } = fake(created);
      expect(await store.createPlan(TOKEN, DOCUMENT, revision, items)).toEqual({
        status: "invalid_input",
      });
      expect(seen).toEqual([]);
    }
  });

  it("is unavailable when the rows do not match the items", async () => {
    const at = (rows: unknown[]) => fake(rows).store.createPlan(TOKEN, DOCUMENT, 3, items);
    const unavailable = { status: "unavailable" };
    expect(await at([])).toEqual(unavailable);
    expect(await at([created[0]])).toEqual(unavailable);
    expect(await at([...created, created[1]])).toEqual(unavailable);
    expect(await at([created[0], { ...created[1], position: 3 }])).toEqual(unavailable);
    expect(await at([created[1], created[0]])).toEqual(unavailable);
    expect(await at([created[0], { ...created[1], planId: P2 }])).toEqual(unavailable);
    expect(await at([created[0], { ...created[1], itemId: "x" }])).toEqual(unavailable);
    expect(await at([{ ...created[0], planId: "x" }, created[1]])).toEqual(unavailable);
    expect(
      await at([{ ...created[0], planAt: new Date("2026-12-10T09:30:07.000Z") }, created[1]]),
    ).toEqual(unavailable);
  });

  it("maps the refusals", async () => {
    const run = (code: string) => fake(coded(code)).store.createPlan(TOKEN, DOCUMENT, 3, items);
    expect(await run("ZD401")).toEqual({ status: "unauthenticated" });
    expect(await run("ZD403")).toEqual({ status: "not_found" });
    expect(await run("ZD409")).toEqual({ status: "conflict" });
    expect(await run("ZD422")).toEqual({ status: "invalid_input" });
    await expect(run("40001")).rejects.toThrow();
  });
});

describe("addStep", () => {
  const input = { kind: "decision", state: "returned", text: "Nedostaje izvor." } as const;

  it("sends the step as given and answers it with its number and minute", async () => {
    const { store, seen } = fake([{ seq: 2, stepAt: MINUTE }]);
    expect(await store.addStep(TOKEN, DOCUMENT, P1, I1, input)).toEqual({
      status: "ok",
      step: {
        seq: 2,
        kind: "decision",
        state: "returned",
        text: "Nedostaje izvor.",
        createdAt: MINUTE_ISO,
      },
    });
    expect(seen[0]?.sql).toContain(
      "FROM collaboration.add_revision_plan_step($1, $2::uuid, $3::uuid, $4, $5, $6)",
    );
    expect(seen[0]?.values).toEqual([DOCUMENT, P1, I1, "decision", "returned", "Nedostaje izvor."]);
  });

  it("ARH-S9b: with a request key asks the function with the key", async () => {
    const { store, seen } = fake([{ seq: 2, stepAt: MINUTE }]);
    const key = "0f0f0f0f-0000-4000-8000-0000000000ab";
    expect(await store.addStep(TOKEN, DOCUMENT, P1, I1, input, key)).toMatchObject({
      status: "ok",
      step: { seq: 2, createdAt: MINUTE_ISO },
    });
    expect(seen[0]?.sql).toContain(
      "FROM collaboration.add_revision_plan_step_with_key($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7)",
    );
    expect(seen[0]?.values).toEqual([DOCUMENT, key, P1, I1, "decision", "returned", input.text]);
  });

  it("sends a missing text as null", async () => {
    const { store, seen } = fake([{ seq: 1, stepAt: MINUTE }]);
    const answer = await store.addStep(TOKEN, DOCUMENT, P1, I1, {
      kind: "response",
      state: "kept",
    });
    expect(seen[0]?.values.at(-1)).toBeNull();
    expect(answer.status === "ok" && answer.step.text).toBeNull();
  });

  it("is unavailable for no row, two rows or a row that is not a step", async () => {
    const good = { seq: 1, stepAt: MINUTE };
    const run = (rows: unknown[]) => fake(rows).store.addStep(TOKEN, DOCUMENT, P1, I1, input);
    expect(await run([])).toEqual({ status: "unavailable" });
    expect(await run([good, good])).toEqual({ status: "unavailable" });
    expect(await run([{ ...good, seq: "1" }])).toEqual({ status: "unavailable" });
    expect(await run([{ ...good, seq: 1.5 }])).toEqual({ status: "unavailable" });
    expect(await run([{ ...good, stepAt: new Date("2026-12-10T09:30:09.000Z") }])).toEqual({
      status: "unavailable",
    });
    expect(await run([{ seq: 1 }])).toEqual({ status: "unavailable" });
  });

  it("maps the refusals and rethrows the rest", async () => {
    const run = (code: string) => fake(coded(code)).store.addStep(TOKEN, DOCUMENT, P1, I1, input);
    expect(await run("ZD401")).toEqual({ status: "unauthenticated" });
    expect(await run("ZD403")).toEqual({ status: "not_found" });
    expect(await run("ZD409")).toEqual({ status: "conflict" });
    expect(await run("ZD422")).toEqual({ status: "invalid_input" });
    await expect(run("23514")).rejects.toThrow();
  });
});

describe("createPlan with a request key (ARH-S9b)", () => {
  const KEY = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c99";
  const items = [{ text: "Dopuniti uvod." }];

  it("asks the function that answers a repeat", async () => {
    const { store, seen } = fake([{ planId: P1, planAt: MINUTE, itemId: I1, position: 1 }]);
    const answer = await store.createPlan(TOKEN, DOCUMENT, 3, items, KEY);
    expect(answer).toMatchObject({ status: "ok", plan: { id: P1, items: [{ id: I1 }] } });
    expect(seen[0]?.sql).toContain(
      "collaboration.create_revision_plan_with_key($1, $2::uuid, $3::bigint, $4::jsonb)",
    );
    expect(seen[0]?.values).toEqual([
      DOCUMENT,
      KEY,
      3,
      JSON.stringify([{ text: "Dopuniti uvod.", nodeId: null }]),
    ]);
  });

  it("is a conflict for the key with other content", async () => {
    const { store } = fake(Object.assign(new Error("ZD409"), { code: "ZD409" }));
    expect(await store.createPlan(TOKEN, DOCUMENT, 3, items, KEY)).toEqual({ status: "conflict" });
  });
});
