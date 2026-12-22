// The databases the server reaches, by name. Only server/database opens a
// connection, through its registry (S-1F-a, DAN-783), and only on first use,
// so building this object opens nothing. The legal database serves the
// institution's legal addendum (ARH-D3); its state is in health() too.
import {
  actionLogQuery,
  type ActionLogQuery,
  actorReader,
  type ActorReader,
  closePools,
  confirmWebAuthnSession,
  createInstitutionAddendumStore,
  createSecondFactorStatusReader,
  createSettingsWriter,
  createWebAuthnCredentials,
  databaseHealth,
  type HealthReport,
  type InstitutionAddendumStore,
  legalQuery,
  metricSampleStore,
  operatorLogReader,
  type OperatorLogReader,
  rateLimitSettings,
  type RateLimitSettingsReader,
  type SecondFactorStatusReader,
  type SettingsWriter,
  totpAuth,
  type TotpAuth,
  type WebAuthnCredentials,
  withActor,
  type WithActor,
  workOpener,
  type WorkOpener,
} from "../database/index.ts";
import type { MetricSampleStore } from "../metrics/index.ts";

export type Databases = {
  readonly main: {
    readonly withActor: WithActor;
    readonly actorReader: ActorReader;
    readonly workOpener: WorkOpener;
    /** settings.set_value over the same withActor (DAN-826-2b; PUT /api/v1/settings/values). */
    readonly settingsWriter: SettingsWriter;
    /** Reads/registration use withActor; verified assertion completion uses the separate auth login. */
    readonly webauthnCredentials: WebAuthnCredentials;
    /** IDE-2FA-SRV: TOTP writes over the auth login, the caller's own status over withActor. */
    readonly totp: TotpAuth & { readonly status: SecondFactorStatusReader };
  };
  /** The state of main, logs and legal, each apart; the input of readiness (S-1M-a). */
  health(): Promise<HealthReport>;
  /** The metric_sample port over the logs database (DAN-834-5a); it opens on first write. */
  readonly metricSamples: MetricSampleStore;
  /** ARH-S5g: the stored request limits, without a session, for the rate limiter. */
  readonly rateLimitSettings: RateLimitSettingsReader;
  /**
   * The second login to the logs database, a member of ductus_logs_reader
   * (LOGS_READER_DATABASE_URL, DAN-843-2): only the operator's read of the log.
   * Without the variable the read rejects; it never uses the writer's pool.
   */
  readonly logsReader: {
    readonly operatorLog: OperatorLogReader;
    /** KONZ-CITANJE-SRV: the scoped reads of the action record, on the same login. */
    readonly actionLog: ActionLogQuery;
  };
  /** ARH-D3: the legal database (LEGAL_DATABASE_URL); it opens on first use. */
  readonly legal: { readonly addendum: InstitutionAddendumStore };
  /** Ends every open pool, on shutdown; each database of the registry closes here too. */
  close(): Promise<void>;
};

export function createDatabases(): Databases {
  return {
    main: {
      withActor,
      actorReader,
      workOpener,
      settingsWriter: createSettingsWriter(withActor),
      webauthnCredentials: {
        ...createWebAuthnCredentials(withActor),
        use: confirmWebAuthnSession,
      },
      totp: { ...totpAuth, status: createSecondFactorStatusReader(withActor) },
    },
    health: databaseHealth,
    metricSamples: metricSampleStore,
    rateLimitSettings,
    logsReader: { operatorLog: operatorLogReader, actionLog: actionLogQuery },
    legal: { addendum: createInstitutionAddendumStore(legalQuery) },
    close: closePools,
  };
}
