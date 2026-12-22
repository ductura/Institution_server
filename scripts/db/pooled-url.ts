// POGON-NEON-PRIPREMA: the address of a transaction pooler. Neon's pooled
// address is PgBouncer in transaction mode: a server connection belongs to a
// client for one transaction only. A tool that needs a session (the advisory
// locks of the migrations, pg_dump) must use the direct address: a session
// lock taken over the pooler stays on a pooled connection after the tool has
// ended (docs/DEPLOY.md, "Baza na Neonu").

/** PgBouncer's own port, for a pooler that is not Neon's. */
const POOLER_PORT = "6432";

/** Whether `url` is a pooled address: Neon's `<endpoint>-pooler.<…>` host, or PgBouncer's port. */
export function isPooledUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { hostname, port } = new URL(url);
  return port === POOLER_PORT || /^[^.]+-pooler(?:\.|$)/iu.test(hostname);
}
