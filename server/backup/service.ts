// Service of server/backup (NF-O-KOPIJE-SRV): the state of the backups as the
// operator sees it. It reads the journal through the port and hands it on as
// it is; the journal holds closed facts only (status.ts), so there is nothing
// here to hide. Without a source the server keeps no journal: "not_configured".
import type { BackupStatusJournal, BackupStatusSource } from "./status.ts";

export type BackupStatusResult =
  | { readonly status: "ok"; readonly body: BackupStatusJournal }
  | { readonly status: "not_configured" };

export type BackupService = {
  readonly status: () => Promise<BackupStatusResult>;
};

/** A source that throws makes this throw; the route answers 503 and reports it. */
export function createBackupService(source: BackupStatusSource | null): BackupService {
  return {
    async status() {
      if (source === null) return { status: "not_configured" };
      const journal = await source.read();
      return journal === null ? { status: "not_configured" } : { status: "ok", body: journal };
    },
  };
}
