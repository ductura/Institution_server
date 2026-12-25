import { readFileSync } from "node:fs";

import { describe, expect, expectTypeOf, it } from "vitest";

import {
  EDITOR_PORT_OPERATIONS,
  type EditorAssignmentRulesPort,
  type EditorAssistantPort,
  type EditorFacultyRules,
  type EditorFilePort,
  type EditorLocalProfile,
  type EditorPortName,
  type EditorPorts,
  type InstitutionEditorPorts,
  type Operations,
  type StandaloneEditorPorts,
} from "./index.ts";

// LM-E4-SRV: the editor's ports. `pnpm typecheck` checks the expectTypeOf lines, vitest the rest.
const PORTS: readonly EditorPortName[] = [
  "saving",
  "rules",
  "checks",
  "sources",
  "assistant",
  "signIn",
];
const operations = Object.values(EDITOR_PORT_OPERATIONS).flat();

describe("the operations of the institution's ports", () => {
  it("names the six ports of the editor, each operation under one port", () => {
    expect(Object.keys(EDITOR_PORT_OPERATIONS)).toEqual(PORTS);
    expect(new Set(operations).size).toBe(operations.length);
  });

  it("names only operations of the published document", () => {
    const document = JSON.parse(
      readFileSync(new URL("../../openapi/v1.json", import.meta.url), "utf8"),
    ) as { paths: Record<string, Record<string, { operationId?: string }>> };
    const published = Object.values(document.paths).flatMap((methods) =>
      Object.values(methods).map((operation) => operation.operationId),
    );
    for (const id of operations) expect(published, id).toContain(id);
  });

  it("signs in only through the AAI route, and saves only through the evidence routes (D-09)", () => {
    expect(EDITOR_PORT_OPERATIONS.signIn).toEqual([
      "profile.me.get",
      "auth.login.get",
      "auth.logout.post",
    ]);
    expect(EDITOR_PORT_OPERATIONS.saving.filter((id) => !id.startsWith("evidence."))).toEqual([
      "work.restore.post",
    ]);
  });
});

describe("the port types", () => {
  it("takes the server's rules answer unchanged", () => {
    type Answer = Operations["student.assignment-format-rules.get"]["success"]["body"];
    type Ready = Extract<Awaited<ReturnType<EditorAssignmentRulesPort>>, { kind: "ready" }>;
    expectTypeOf<Omit<Answer, "facultyRules">>().toExtend<Ready["rules"]>();
    expectTypeOf<NonNullable<Answer["facultyRules"]>>().toExtend<EditorFacultyRules>();
    expectTypeOf<EditorFacultyRules["rules"][number]["status"]>().toEqualTypeOf<
      "verified" | "unverified"
    >();
  });

  it("gives a standalone editor no session, no evidence and no transfer record", () => {
    expectTypeOf<StandaloneEditorPorts["signIn"]>().toEqualTypeOf<EditorLocalProfile>();
    expectTypeOf<StandaloneEditorPorts["recordTransfer"]>().toEqualTypeOf<null>();
    expectTypeOf<StandaloneEditorPorts["saving"]>().toEqualTypeOf<EditorFilePort<unknown>>();
    expectTypeOf<InstitutionEditorPorts["saving"]>().not.toExtend<EditorFilePort<unknown>>();
    expectTypeOf<EditorFilePort<unknown>>().not.toExtend<InstitutionEditorPorts["saving"]>();
    type Mixed = Omit<StandaloneEditorPorts, "saving"> & Pick<InstitutionEditorPorts, "saving">;
    expectTypeOf<Mixed>().not.toExtend<EditorPorts>();
    type Unsigned = Omit<InstitutionEditorPorts, "signIn"> & Pick<StandaloneEditorPorts, "signIn">;
    expectTypeOf<Unsigned>().not.toExtend<EditorPorts>();
  });

  it("keeps a local profile apart from a person's journal scope", () => {
    expectTypeOf<{ kind: "none"; scope: "local:rad" }>().toExtend<EditorLocalProfile>();
    expectTypeOf<{ kind: "none"; scope: string }>().not.toExtend<EditorLocalProfile>();
    expectTypeOf<keyof EditorLocalProfile>().toEqualTypeOf<"kind" | "scope">();
  });

  it("never passes a provider's key through the assistant port", () => {
    type Question = Parameters<EditorAssistantPort["ask"]>[0];
    expectTypeOf<keyof Question>().toEqualTypeOf<
      "assignmentId" | "conversationId" | "purposeKey" | "paragraph"
    >();
  });
});
