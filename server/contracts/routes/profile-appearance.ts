import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

const backup = (maximum: number, minLength: number) =>
  closed({
    revision: Type.Integer({ minimum: 0, maximum }),
    data: Type.String({ minLength, maxLength: 524288 }),
  });

export const ProfileAppearance = backup(2147483647, 0);
const own = {
  path: "/api/v1/profile/appearance",
  inventory: "app/api/profile/appearance/route.ts",
  access: "signed_in",
} as const;

export const profileAppearanceGet = defineRoute({
  ...own,
  id: "profile.appearance.get",
  method: "GET",
  summary:
    "The signed-in person's own appearance backup, across roles. A new account gets revision 0 and an empty string. No other account's backup can be requested.",
  request: {},
  responses: [{ status: 200, description: "current backup", body: ProfileAppearance }],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const profileAppearancePut = defineRoute({
  ...own,
  id: "profile.appearance.put",
  method: "PUT",
  summary:
    "Replace only the signed-in person's appearance backup. Send the revision last read and a serialized JSON object with version 1 (up to 512 KiB UTF-8). Returns the incremented revision and stored data. A stale revision yields 409 without a write.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1048576,
    body: backup(2147483646, 1),
  },
  responses: [{ status: 200, description: "stored backup", body: ProfileAppearance }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const profileAppearanceRoutes = [profileAppearanceGet, profileAppearancePut] as const;
