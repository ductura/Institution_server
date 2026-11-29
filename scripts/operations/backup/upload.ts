// `pnpm backup:upload <set>`: uploads an existing local backup set to the
// offsite S3-compatible storage again, reads it back and applies the offsite
// retention (POG-BACKUP-S3; docs/pogon/backup.md). For a night whose local set
// was written but whose offsite copy failed (`pnpm backup:create` exit 1 with
// `local: "kept"`).
//
// Exit 0: uploaded and verified. Exit 1: the upload, the check or the
// retention failed, or the set no longer matches its manifest. Exit 2: no
// usable S3 configuration or no set; nothing is sent. Only closed codes and
// counts are printed, never an endpoint or a key.
import { pathToFileURL } from "node:url";

import {
  BackupError,
  S3_OFFSITE_ENV,
  s3OffsiteFromEnv,
  uploadBackupSet,
  type UploadBackupSetOptions,
} from "../../../server/backup/index.ts";

type Env = Readonly<Record<string, string | undefined>>;

export async function main(
  args: readonly string[],
  env: Env,
  write: (line: string) => void,
  offsiteOptions: Pick<UploadBackupSetOptions, "fetch" | "retryDelaysMs" | "now"> = {},
): Promise<number> {
  const set = args[0];
  if (set === undefined || set === "" || args.length !== 1) {
    write("usage: pnpm backup:upload <set directory>");
    return 2;
  }
  const offsite = s3OffsiteFromEnv(env);
  if (offsite.state !== "on") {
    const variables =
      offsite.state === "invalid"
        ? offsite.variables
        : [S3_OFFSITE_ENV.endpoint, S3_OFFSITE_ENV.bucket, S3_OFFSITE_ENV.region];
    write(`upload refused: s3_config_invalid (${variables.join(", ")})`);
    return 2;
  }
  try {
    const result = await uploadBackupSet({
      set,
      destination: offsite.destination,
      ...offsiteOptions,
    });
    write(
      JSON.stringify({
        ok: true,
        location: result.location,
        objects: result.objects,
        bytes: result.bytes,
        verified: result.verified,
        removed: result.removed.length,
      }),
    );
    return 0;
  } catch (error) {
    const code = error instanceof BackupError ? error.code : "s3_upload_failed";
    write(JSON.stringify({ ok: false, problem: code }));
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env, (line) =>
    process.stdout.write(`${line}\n`),
  );
}
