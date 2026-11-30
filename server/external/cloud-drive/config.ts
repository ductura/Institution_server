// The OAuth clients of the cloud providers (F4-PM2-R21-SRV, M8.11; D-198 t. 1).
// Read only from the environment the entry point passes in: a client id and
// secret are never in the repository. A provider is on only with both of its
// variables and a usable APP_ORIGIN (the redirect URI is built from it);
// otherwise it is off and its routes answer 503 cloud_import_disabled, while
// the import of a local file works as before. A half-configured provider is a
// start-up problem named by variable, never by value.
//
// Microsoft stays off even with its variables (D-198 t. 5): Graph has no
// delegated read scope narrowed to the one picked file, and the owner has not
// decided to build M8.11 for it without one (Owner queue, F4-PM2-R21-SRV).
// The port and the routes keep it tested; only the owner's decision adds it to
// APPROVED_PROVIDERS.

export type CloudProvider = "microsoft" | "google";

export type CloudClient = {
  readonly clientId: string;
  readonly clientSecret: string;
};

export type MicrosoftClient = CloudClient & {
  /** The Microsoft Entra tenant of the sign-in: a tenant id, a domain or "organizations". */
  readonly tenant: string;
};

export type CloudDriveConfig = {
  readonly microsoft: MicrosoftClient | null;
  readonly google: CloudClient | null;
};

export const CLOUD_DRIVE_VARIABLES = Object.freeze({
  microsoftClientId: "CLOUD_IMPORT_MICROSOFT_CLIENT_ID",
  microsoftClientSecret: "CLOUD_IMPORT_MICROSOFT_CLIENT_SECRET",
  microsoftTenant: "CLOUD_IMPORT_MICROSOFT_TENANT",
  googleClientId: "CLOUD_IMPORT_GOOGLE_CLIENT_ID",
  googleClientSecret: "CLOUD_IMPORT_GOOGLE_CLIENT_SECRET",
} as const);

/** The providers the owner allowed; another provider is off whatever the environment holds. */
export const APPROVED_PROVIDERS: ReadonlySet<CloudProvider> = new Set<CloudProvider>(["google"]);

/** Work and school accounts only (OneDrive for work and SharePoint); a tenant variable narrows it. */
export const DEFAULT_MICROSOFT_TENANT = "organizations";
const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/u;
const VALUE_RE = /^[\x21-\x7e]{1,512}$/u;

type Env = Readonly<Record<string, string | undefined>>;

const present = (value: string | undefined) => value !== undefined && value !== "";

function pairProblems(env: Env, id: string, secret: string): string[] {
  const hasId = present(env[id]);
  const hasSecret = present(env[secret]);
  if (hasId !== hasSecret)
    return [`${hasId ? secret : id} is missing while ${hasId ? id : secret} is set`];
  if (!hasId) return [];
  return [id, secret]
    .filter((name) => !VALUE_RE.test(env[name] ?? ""))
    .map((name) => `${name} is not a printable value`);
}

/** The problems of the cloud-import variables, by name only; empty when usable or unset. */
export function cloudDriveProblems(env: Env): string[] {
  const v = CLOUD_DRIVE_VARIABLES;
  const tenant = env[v.microsoftTenant];
  return [
    ...pairProblems(env, v.microsoftClientId, v.microsoftClientSecret),
    ...pairProblems(env, v.googleClientId, v.googleClientSecret),
    ...(present(tenant) && !TENANT_RE.test(tenant ?? "")
      ? [`${v.microsoftTenant} is not a tenant`]
      : []),
  ];
}

/** The configured clients; a provider with any problem stays off. */
export function cloudDriveConfigOf(env: Env): CloudDriveConfig {
  const v = CLOUD_DRIVE_VARIABLES;
  const usable = (id: string, secret: string) =>
    pairProblems(env, id, secret).length === 0 && present(env[id]);
  const tenant = present(env[v.microsoftTenant])
    ? (env[v.microsoftTenant] ?? "")
    : DEFAULT_MICROSOFT_TENANT;
  return {
    microsoft:
      APPROVED_PROVIDERS.has("microsoft") &&
      usable(v.microsoftClientId, v.microsoftClientSecret) &&
      TENANT_RE.test(tenant)
        ? {
            clientId: env[v.microsoftClientId] ?? "",
            clientSecret: env[v.microsoftClientSecret] ?? "",
            tenant,
          }
        : null,
    google:
      APPROVED_PROVIDERS.has("google") && usable(v.googleClientId, v.googleClientSecret)
        ? { clientId: env[v.googleClientId] ?? "", clientSecret: env[v.googleClientSecret] ?? "" }
        : null,
  };
}
