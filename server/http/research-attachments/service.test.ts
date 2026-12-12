// The checks of an upload that the research attachment service makes before it
// reaches the database or storage (SRV-PRILOZI-ISTR). Invented data only.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../../database/index.ts";
import type { AttachmentStorage } from "../attachments/index.ts";
import { createResearchAttachmentService } from "./service.ts";

const DESCRIPTION = {
  title: "Izmišljeni skup podataka",
  authors: ["Horvat, A."],
  year: 2026,
  versionLabel: null,
  description: null,
  license: null,
  includeInSubmission: true,
};

function service() {
  const calls: string[] = [];
  const withActor: WithActor = () => {
    calls.push("withActor");
    return Promise.reject(new Error("the database is not reached in this test"));
  };
  const storage: AttachmentStorage = {
    put: () => Promise.reject(new Error("storage is not reached in this test")),
    read: () => Promise.reject(new Error("storage is not reached in this test")),
  };
  return { calls, service: createResearchAttachmentService(withActor, storage) };
}

const upload = (fileName: string, text: string) => {
  const { calls, service: s } = service();
  const result = s.upload("D".repeat(43), "00000000-0000-4000-8000-000000000001", {
    kind: "dataset",
    fileName,
    contentBase64: Buffer.from(text, "utf8").toString("base64"),
    description: DESCRIPTION,
  });
  return { calls, result };
};

describe("research attachment upload checks", () => {
  it.each(["this is not JSON", '{"a":1', '{"a":1}\n{"b":2}', "\ufeff[1, 2]", "{'a': 1}"])(
    "refuses a .json file that is not one JSON text: %j",
    async (text) => {
      const { calls, result } = upload("podaci.json", text);
      await expect(result).resolves.toEqual({ status: "invalid_input" });
      expect(calls).toEqual([]);
    },
  );

  it.each(['{"odgovori":[1,2,3]}', "[]", '  "izmišljeno"\n', "42"])(
    "lets a .json file that is one JSON text through to the database: %j",
    async (text) => {
      const { calls, result } = upload("podaci.json", text);
      await expect(result).rejects.toThrow("the database is not reached");
      expect(calls).toEqual(["withActor"]);
    },
  );

  it("does not parse other text types as JSON", async () => {
    const { calls, result } = upload("kod.py", "this is not JSON\n");
    await expect(result).rejects.toThrow("the database is not reached");
    expect(calls).toEqual(["withActor"]);
  });
});
