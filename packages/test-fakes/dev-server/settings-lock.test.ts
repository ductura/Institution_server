// ARH-E5: on the dev fake server, as on the real one, a person sees that the
// institution locked a personal setting. All values are invented.
import { expect, it } from "vitest";

import { createState } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PERSONAL = "/api/v1/settings/personal";

it("shows the institution's lock, refuses a personal write and opens again without the row", async () => {
  const state = createState();
  const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const lock = async (value: string | null, locked: boolean) => {
    const body = { key: "display.theme", level: "institution", course: null, value, locked };
    const got = await send(state, "/api/v1/settings/values", {
      method: "PUT",
      headers: admin,
      body: { ...body, min: null, max: null },
    });
    expect(got.status).toBe(200);
  };
  const choose = async (value: string | null) =>
    (
      await send(state, PERSONAL, {
        method: "PATCH",
        headers: student,
        body: { values: [{ key: "display.theme", value }] },
      })
    ).status;
  const theme = async () => {
    const got = await send(state, PERSONAL, { headers: student });
    expect(contractProblems("settings.personal.get", got)).toEqual([]);
    return (got.json as { values: { key: string }[] }).values.find(
      ({ key }) => key === "display.theme",
    );
  };

  expect(await choose("dark")).toBe(200);
  expect(await theme()).toMatchObject({ value: "dark", source: "personal", bound: null });
  await lock("system", true);
  const locked = {
    key: "display.theme",
    value: "system",
    source: "institution",
    bound: { locked: true },
    updatedAt: null,
  };
  expect(await theme()).toEqual(locked);
  expect(await choose("dark")).toBe(409);
  expect(await choose(null)).toBe(200);
  expect(await theme()).toEqual(locked);
  // The lock removed the person's row, so the default holds after it.
  await lock(null, false);
  expect(await theme()).toMatchObject({ value: "system", source: "default", bound: null });
  expect(await choose("dark")).toBe(200);
});
