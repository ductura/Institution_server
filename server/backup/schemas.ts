// Response schema of server/backup: the operator's read of the backups (NF-O-KOPIJE-SRV).
import { opsBackupsGet } from "../contracts/index.ts";

export const BACKUP_SCHEMAS = { status: opsBackupsGet.responses[0]!.body! } as const;
