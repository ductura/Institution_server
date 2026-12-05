import { sign } from "node:crypto";

import { describe, expect, it } from "vitest";

import { verifyEvidenceLogConsistency } from "../log-proofs/index.ts";

import {
  anchorDailyCheckpoint,
  DAILY_ANCHOR_FORMAT,
  dailyAnchorObjectHash,
  decodeDailyAnchor,
  encodeDailyAnchor,
  type DailyAnchorAlarm,
  type DailyAnchorDeps,
  type DailyPublishAnswer,
  type DailyWitnessAnswer,
  type DailyWitnessPort,
} from "./anchor.ts";
import { parseSignedCheckpointNote } from "./checkpoint-note.ts";
import { decodeDailyCheckpoint } from "./checkpoint.ts";
import { cosignatureLine, cosignatureMessage, verifyCosignature } from "./cosignature.ts";
import {
  createFakeSigner,
  createFakeStore,
  entries,
  INSTITUTION,
  ORIGIN,
} from "./daily-root.fixture.ts";
import { dailyRootOf, type DailyRootEntry } from "./daily-root.ts";
import {
  DAILY_ROOT_OBJECT_GROUP,
  dailyCheckpointObjectHash,
  dailyRootJob,
  DailyRootError,
  type DailyCheckpointDeps,
} from "./job.ts";
import { cosignLine, testWitness, type TestWitness } from "./witness.fixture.ts";

// EVID-JAVNO-SIDRO: the daily checkpoint is cosigned by witnesses (C2SP
// tlog-witness) and published outside our infrastructure. The witnesses and
// the destination here are fakes of the ports; the HTTP clients are tested in
// server/external/anchor. Invented entries and names only.

const signal = new AbortController().signal;
const DAY = "2026-11-20";
const SLOT = new Date("2026-11-21T00:00:00.000Z");
const NEXT_DAY = "2026-11-21";
const NEXT_SLOT = new Date("2026-11-22T00:00:00.000Z");
const TIME = 1_795_000_000;
const utf8 = (text: string) => new TextEncoder().encode(text);

const LOG: DailyRootEntry[] = [
  ...entries(3, DAY),
  ...entries(2, NEXT_DAY).map((entry, n) => ({ ...entry, receiptId: `next-${n}` })),
];

/**
 * A witness that keeps the size and root it last cosigned, as tlog-witness
 * requires: `conflict` with that size for any other old size, and the
 * consistency proof checked against the root it holds.
 */
function fakeWitness(witness: TestWitness) {
  const state = {
    size: 0,
    root: null as Uint8Array | null,
    calls: [] as { oldSize: number; proofLength: number }[],
  };
  const answer = async (input: Parameters<DailyWitnessPort>[0]): Promise<DailyWitnessAnswer> => {
    state.calls.push({ oldSize: input.oldSize, proofLength: input.proof.length });
    if (input.oldSize !== state.size) return { status: "conflict", size: state.size };
    const note = parseSignedCheckpointNote(input.note)!;
    if (state.root !== null && state.size > 0) {
      const consistent = await verifyEvidenceLogConsistency({
        firstSize: state.size,
        firstRoot: state.root,
        secondSize: note.treeSize,
        secondRoot: note.rootHash,
        proof: input.proof,
      });
      if (!consistent) return { status: "failed", code: "witness_proof_rejected" };
    }
    state.size = note.treeSize;
    state.root = note.rootHash;
    return { status: "cosigned", body: utf8(cosignLine(witness, note.text, TIME)) };
  };
  return { witness, state, answer };
}

type WitnessAnswer = (input: Parameters<DailyWitnessPort>[0]) => Promise<DailyWitnessAnswer>;

type Destination = { held: Map<string, string>; answer: DailyPublishAnswer | null; calls: number };

function setup(
  options: {
    witnesses?: TestWitness[];
    answers?: Map<string, WitnessAnswer>;
  } = {},
) {
  const store = createFakeStore();
  const alarms: DailyAnchorAlarm[] = [];
  const witnesses = options.witnesses ?? [testWitness("witness.invalid/w1")];
  const fakes = new Map(witnesses.map((w) => [w.name, fakeWitness(w)]));
  const destination: Destination = { held: new Map(), answer: null, calls: 0 };
  const anchor: DailyAnchorDeps = {
    witnesses,
    addCheckpoint: async (input) => {
      const own = options.answers?.get(input.witness);
      if (own) return own(input);
      const fake = fakes.get(input.witness);
      return fake ? fake.answer(input) : { status: "failed", code: "witness_not_configured" };
    },
    publish: async ({ day, note }) => {
      destination.calls += 1;
      if (destination.answer !== null) return destination.answer;
      const held = destination.held.get(day);
      if (held !== undefined) return { status: "existing", note: utf8(held) };
      destination.held.set(day, note);
      return { status: "published" };
    },
    alarm: (event) => void alarms.push(event),
  };
  const deps: Extract<DailyCheckpointDeps, { timeStamps: object }> = {
    institutionId: INSTITUTION,
    origin: ORIGIN,
    readEntries: async (_from, to) => LOG.filter((e) => Date.parse(e.acceptedAt) < to.getTime()),
    signer: createFakeSigner(),
    store,
    timeStamps: { stamper: async () => [], tsaIds: ["digicert"], alarm: () => undefined },
    anchor,
  };
  const object = (key: string) =>
    store.objects.get(`v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${key}.json`);
  const record = (day = DAY) => {
    const text = object(dailyAnchorObjectHash(day));
    return text === undefined ? undefined : decodeDailyAnchor(new TextEncoder().encode(text));
  };
  const checkpoint = (day = DAY) =>
    decodeDailyCheckpoint(new TextEncoder().encode(object(dailyCheckpointObjectHash(day))!))!.note;
  return { deps, anchor, store, alarms, fakes, destination, record, checkpoint };
}

describe("public anchor of the daily checkpoint (EVID-JAVNO-SIDRO)", () => {
  it("publishes our note with each witness's verified cosignature and stores what was published", async () => {
    const w1 = testWitness("witness.invalid/w1");
    const w2 = testWitness("witness.invalid/w2");
    const t = setup({ witnesses: [w1, w2] });
    expect(await dailyRootJob(t.deps).execute(SLOT, signal)).toBe(3);

    const ours = t.checkpoint();
    const published = t.destination.held.get(DAY)!;
    expect(published.startsWith(ours)).toBe(true);
    const parsed = parseSignedCheckpointNote(published)!;
    expect(parsed.signatures.map((s) => s.name)).toEqual([ORIGIN, w1.name, w2.name]);
    for (const [i, w] of [w1, w2].entries())
      expect(verifyCosignature(parsed.text, parsed.signatures[i + 1]!, w)).toEqual({
        ok: true,
        time: TIME,
      });
    expect(t.record()).toEqual({ day: DAY, format: DAILY_ANCHOR_FORMAT, note: published });
    expect(t.alarms).toEqual([]);
    // A first witness of the log: old size 0, no proof, one call.
    expect(t.fakes.get(w1.name)!.state.calls).toEqual([{ oldSize: 0, proofLength: 0 }]);
  });

  it("a witness that knows the log gets the consistency proof from its size", async () => {
    const t = setup();
    await dailyRootJob(t.deps).execute(SLOT, signal);
    await dailyRootJob(t.deps).execute(NEXT_SLOT, signal);
    const calls = t.fakes.get("witness.invalid/w1")!.state.calls;
    // Day two: old 0 is refused with size 3, then old 3 with a proof the witness verifies.
    expect(calls.slice(1)).toEqual([
      { oldSize: 0, proofLength: 0 },
      { oldSize: 3, proofLength: expect.any(Number) },
    ]);
    expect(calls[2]!.proofLength).toBeGreaterThan(0);
    expect(t.fakes.get("witness.invalid/w1")!.state.size).toBe(5);
    expect(parseSignedCheckpointNote(t.record(NEXT_DAY)!.note)!.signatures).toHaveLength(2);
    expect(t.alarms).toEqual([]);
  });

  it("a second run of the slot finds the record and neither asks nor publishes again", async () => {
    const t = setup();
    await dailyRootJob(t.deps).execute(SLOT, signal);
    const calls = t.fakes.get("witness.invalid/w1")!.state.calls.length;
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.fakes.get("witness.invalid/w1")!.state.calls).toHaveLength(calls);
    expect(t.destination.calls).toBe(1);
  });

  it("a missing or lying witness is an alarm; the note is published without its line", async () => {
    const good = testWitness("witness.invalid/good");
    const down = testWitness("witness.invalid/down");
    const liar = testWitness("witness.invalid/liar");
    const impostor = testWitness("witness.invalid/liar");
    const t = setup({
      witnesses: [good, down, liar],
      answers: new Map<string, WitnessAnswer>([
        [
          "witness.invalid/down",
          async () => ({ status: "failed", code: "witness_unreachable" }) as const,
        ],
        // Signed by a key the operator did not configure under the same name.
        [
          "witness.invalid/liar",
          async (input: Parameters<DailyWitnessPort>[0]) => ({
            status: "cosigned" as const,
            body: utf8(cosignLine(impostor, parseSignedCheckpointNote(input.note)!.text, TIME)),
          }),
        ],
      ]),
    });
    await dailyRootJob(t.deps).execute(SLOT, signal);
    const parsed = parseSignedCheckpointNote(t.destination.held.get(DAY)!)!;
    expect(parsed.signatures.map((s) => s.name)).toEqual([ORIGIN, good.name]);
    expect(t.alarms).toEqual([
      {
        day: DAY,
        kind: "witness_missing",
        witnesses: [down.name, liar.name],
        codes: ["witness_unreachable", "cosignature_missing"],
      },
    ]);
  });

  it("refuses a cosignature over another text and a body that is not signature lines", async () => {
    const w = testWitness("witness.invalid/w1");
    for (const body of [
      cosignLine(w, "ductus.example/log\n99\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n", TIME),
      "not a signature line\n",
      "",
      `${cosignLine(w, "x\n", TIME)}`.repeat(200),
    ]) {
      const t = setup({
        witnesses: [w],
        answers: new Map([
          [w.name, async () => ({ status: "cosigned", body: utf8(body) }) as const],
        ]),
      });
      await dailyRootJob(t.deps).execute(SLOT, signal);
      expect(parseSignedCheckpointNote(t.destination.held.get(DAY)!)!.signatures).toHaveLength(1);
      expect(t.alarms[0]?.kind).toBe("witness_missing");
      expect(t.alarms[0]?.codes).toEqual(["cosignature_invalid"]);
    }
  });

  it("refuses a witness answer that is not UTF-8", async () => {
    const w = testWitness("witness.invalid/w1");
    const t = setup({
      witnesses: [w],
      answers: new Map([
        [w.name, async () => ({ status: "cosigned", body: new Uint8Array([0xff, 0x0a]) }) as const],
      ]),
    });
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.alarms[0]?.codes).toEqual(["cosignature_invalid"]);
  });

  it("a witness ahead of our log is a fork or a rollback: an alarm, never a proof", async () => {
    const w = testWitness("witness.invalid/w1");
    const t = setup({
      witnesses: [w],
      answers: new Map([[w.name, async () => ({ status: "conflict", size: 50 }) as const]]),
    });
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.alarms).toEqual([
      { day: DAY, kind: "witness_missing", witnesses: [w.name], codes: ["witness_ahead"] },
    ]);
  });

  it("a second conflict, a bad size, a throwing port and an unknown code become closed codes", async () => {
    const w = testWitness("witness.invalid/w1");
    const cases: [() => Promise<DailyWitnessAnswer>, string][] = [
      [async () => ({ status: "conflict", size: 1 }), "witness_conflict"],
      [async () => ({ status: "conflict", size: -1 }), "witness_outcome_invalid"],
      [async () => Promise.reject(new Error("secret detail")), "witness_failed"],
      [async () => ({ status: "failed", code: "Has Spaces and a secret" }), "witness_failed"],
      [async () => null as unknown as DailyWitnessAnswer, "witness_outcome_invalid"],
    ];
    for (const [answer, code] of cases) {
      const t = setup({ witnesses: [w], answers: new Map([[w.name, answer]]) });
      await dailyRootJob(t.deps).execute(SLOT, signal);
      expect(t.alarms).toEqual([
        { day: DAY, kind: "witness_missing", witnesses: [w.name], codes: [code] },
      ]);
      expect(JSON.stringify(t.alarms)).not.toContain("secret");
    }
  });

  it("a failed publication stores nothing and is an alarm; the next run publishes", async () => {
    const t = setup();
    t.destination.answer = { status: "failed", code: "publisher_unreachable" };
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.record()).toBeUndefined();
    expect(t.alarms).toEqual([
      { day: DAY, kind: "publication_failed", witnesses: [], codes: ["publisher_unreachable"] },
    ]);
    t.destination.answer = null;
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.record()?.note).toBe(t.destination.held.get(DAY));
  });

  it("a destination that already holds our note (other cosignature times) counts it as ours", async () => {
    const w = testWitness("witness.invalid/w1");
    const t = setup({ witnesses: [w] });
    await dailyRootJob(t.deps).execute(SLOT, signal);
    const first = t.destination.held.get(DAY)!;
    // As if that run had published, then stopped before storing its record.
    t.store.objects.delete(
      `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyAnchorObjectHash(DAY)}.json`,
    );
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.record()?.note).toBe(first);
    expect(t.destination.held.get(DAY)).toBe(first);
  });

  it("a destination that holds another note for the day is a conflict: nothing stored", async () => {
    const t = setup();
    const other = testWitness("ductus.example/log");
    t.destination.held.set(
      DAY,
      `ductus.example/log\n3\n${"A".repeat(43)}=\n\n${cosignLine(other, "x\n", 1)}`,
    );
    await dailyRootJob(t.deps).execute(SLOT, signal);
    expect(t.record()).toBeUndefined();
    expect(t.alarms).toEqual([
      { day: DAY, kind: "publication_failed", witnesses: [], codes: ["publication_conflict"] },
    ]);
  });

  it("a held note with our text but without our own signature line is refused", async () => {
    const t = setup();
    await dailyRootJob(t.deps).execute(SLOT, signal);
    const ours = t.checkpoint();
    const text = parseSignedCheckpointNote(ours)!.text;
    const forged = testWitness(ORIGIN);
    const line = cosignatureLine(
      forged,
      1,
      sign(null, cosignatureMessage(text, 1), forged.privateKey),
    );
    const t2 = setup();
    t2.destination.held.set(DAY, `${text}\n${line}`);
    await dailyRootJob(t2.deps).execute(SLOT, signal);
    expect(t2.record()).toBeUndefined();
    expect(t2.alarms[0]?.codes).toEqual(["publication_conflict"]);
  });

  it("storage that refuses or does not answer fails the job, as for the stamps", async () => {
    const t = setup();
    const readDayAddressed = t.store.readDayAddressed;
    t.store.readDayAddressed = async (input) =>
      input.dayKey === dailyAnchorObjectHash(DAY)
        ? { status: "unavailable", reason: "down" }
        : readDayAddressed(input);
    await expect(dailyRootJob(t.deps).execute(SLOT, signal)).rejects.toMatchObject({
      code: "storage_unavailable",
    });

    const u = setup();
    u.store.objects.set(
      `v2/${INSTITUTION}/${DAILY_ROOT_OBJECT_GROUP}/${dailyAnchorObjectHash(DAY)}.json`,
      "{}",
    );
    const thrown = await dailyRootJob(u.deps)
      .execute(SLOT, signal)
      .catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(DailyRootError);
    expect((thrown as DailyRootError).code).toBe("storage_invalid");
  });

  it("an aborted slot asks no witness and publishes nothing", async () => {
    const t = setup();
    const controller = new AbortController();
    const deps = {
      ...t.deps,
      timeStamps: {
        ...t.deps.timeStamps,
        stamper: async () => {
          controller.abort(new Error("slot ended"));
          return [];
        },
      },
    };
    // The stamping step gives up with the slot's reason; the anchor never starts.
    await dailyRootJob(deps)
      .execute(SLOT, controller.signal)
      .catch(() => undefined);
    expect(t.destination.calls).toBe(0);
    expect(t.fakes.get("witness.invalid/w1")!.state.calls).toEqual([]);
  });

  it("without an anchor the job publishes nothing (the owner has not opened a destination)", async () => {
    const t = setup();
    await dailyRootJob({ ...t.deps, anchor: null }).execute(SLOT, signal);
    expect(t.destination.calls).toBe(0);
    expect(t.record()).toBeUndefined();
  });

  it("a stored record reads back only in its one spelling", async () => {
    const t = setup();
    await dailyRootJob(t.deps).execute(SLOT, signal);
    const note = t.record()!.note;
    const bytes = encodeDailyAnchor({ day: DAY, format: DAILY_ANCHOR_FORMAT, note });
    expect(decodeDailyAnchor(bytes)).toEqual({ day: DAY, format: DAILY_ANCHOR_FORMAT, note });
    const text = new TextDecoder().decode(bytes);
    for (const bad of [
      text.replace("{", "{ "),
      text.replace(DAILY_ANCHOR_FORMAT, "other"),
      text.replace(DAY, "2026-13-40"),
      text.replace('"note"', '"extra":1,"note"'),
      JSON.stringify({ day: DAY, format: DAILY_ANCHOR_FORMAT, note: "not a note" }),
    ])
      expect(decodeDailyAnchor(new TextEncoder().encode(bad))).toBeNull();
    expect(decodeDailyAnchor("text")).toBeNull();
  });

  it("the root a witness cosigns is the root of the entries through the day", async () => {
    const t = setup();
    await dailyRootJob(t.deps).execute(SLOT, signal);
    const parsed = parseSignedCheckpointNote(t.destination.held.get(DAY)!)!;
    expect(Buffer.from(parsed.rootHash).toString("hex")).toBe(await dailyRootOf(LOG.slice(0, 3)));
  });

  it("anchorDailyCheckpoint refuses a note that does not parse", async () => {
    const t = setup();
    await expect(
      anchorDailyCheckpoint({
        institutionId: INSTITUTION,
        group: DAILY_ROOT_OBJECT_GROUP,
        day: DAY,
        note: "not a note",
        entriesThrough: async () => [],
        store: t.store,
        anchor: t.anchor,
        signal,
        fail: (code) => new DailyRootError(code),
      }),
    ).rejects.toMatchObject({ code: "storage_invalid" });
  });
});
