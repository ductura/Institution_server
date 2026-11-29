// Public interface of scripts/operations/migration-drill (POG-MIGRACIJE, M11.2):
// the local drill of a release migration and its way back.
export { DRILL_URL_ENV, LOCAL_CLUSTER_URL, main as migrationDrillMain } from "./cli.ts";
export {
  HEAD_MIGRATIONS_DIR,
  ephemeralEncryptor,
  isLocalCluster,
  migrationsUpTo,
  readState,
  runMigrationDrill,
  schemaChanges,
  versionProblem,
  type DatabaseState,
  type DrillOptions,
  type DrillProblem,
  type DrillReport,
} from "./drill.ts";
