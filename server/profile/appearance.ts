import type { WithActor } from "../database/index.ts";

type Backup = { revision: number; data: string };
export type AppearanceOutcome =
  { kind: "ok"; value: Backup } | { kind: "unauthorized" | "invalid" | "conflict" | "unavailable" };

function isBackup(value: unknown): value is Backup {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { revision, data } = value as Partial<Backup>;
  return (
    Object.keys(value).length === 2 &&
    typeof revision === "number" &&
    Number.isInteger(revision) &&
    revision >= 0 &&
    revision <= 2147483647 &&
    typeof data === "string" &&
    Buffer.byteLength(data, "utf8") <= 524288
  );
}

function isDocument(data: string): boolean {
  try {
    const doc: unknown = JSON.parse(data);
    return (
      doc !== null &&
      typeof doc === "object" &&
      !Array.isArray(doc) &&
      "version" in doc &&
      doc.version === 1
    );
  } catch {
    return false;
  }
}

export function isAppearanceBody(input: unknown): input is Backup {
  return isBackup(input) && input.revision < 2147483647 && isDocument(input.data);
}

/** No user or institution argument: the two database calls use only the live session. */
export async function accountAppearance(
  token: string,
  withActor: WithActor,
  write?: Backup,
): Promise<AppearanceOutcome> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { kind: "unauthorized" };
  if (write !== undefined && !isAppearanceBody(write)) return { kind: "invalid" };
  try {
    const value = await withActor(token, async (tx) => {
      const result = write
        ? await tx.query<Backup>(
            "SELECT * FROM identity.set_my_appearance($1::integer, $2::text)",
            [write.revision, write.data],
          )
        : await tx.query<Backup>("SELECT * FROM identity.my_appearance()", []);
      const row = result.rows[0];
      if (
        result.rows.length !== 1 ||
        !isBackup(row) ||
        (row.revision === 0 ? row.data !== "" : !isDocument(row.data)) ||
        (write && (row.revision !== write.revision + 1 || row.data !== write.data))
      ) {
        throw new Error("malformed appearance result");
      }
      return row;
    });
    return { kind: "ok", value };
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    if (code === "ZD401") return { kind: "unauthorized" };
    if (code === "ZD409") return { kind: "conflict" };
    if (code === "ZD422") return { kind: "invalid" };
    // Never log a query, parameters or a driver error containing the person's document.
    console.error(
      "appearance failed",
      typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : "unknown",
    );
    return { kind: "unavailable" };
  }
}
