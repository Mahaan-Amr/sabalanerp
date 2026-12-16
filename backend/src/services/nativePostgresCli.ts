/** Translate a cloned Prisma URI for native libpq tools without changing the application's pool URI. */
export const nativePostgresCliConnection = (databaseUrl: string, databaseName?: string) => {
  let url: URL;
  try {
    url = new URL(databaseUrl);
    if (!['postgresql:', 'postgres:'].includes(url.protocol)) throw new Error('Unsupported protocol');
  } catch {
    throw Object.assign(new Error('A valid PostgreSQL connection identity is required.'), { code: 'NATIVE_POSTGRES_URL_INVALID' });
  }
  if (databaseName !== undefined) url.pathname = `/${databaseName}`;
  // These are Prisma client options, not libpq connection parameters. SSL and native options remain untouched.
  for (const key of ['schema', 'connection_limit', 'pool_timeout', 'pgbouncer', 'statement_cache_size', 'socket_timeout']) url.searchParams.delete(key);
  const password = url.searchParams.get('password') ?? decodeURIComponent(url.password);
  url.password = '';
  url.searchParams.delete('password');
  return { url: url.toString(), environment: { PGPASSWORD: password } };
};

/** Only the verified runtime URL may select the host socket. Private restore
 * sandboxes supply their own isolated URLs to nativePostgresCliConnection. */
export function runtimePostgresHost(url: URL, transport: string | undefined): string {
  const hosts = url.searchParams.getAll('host');
  if (transport === undefined && !hosts.length) return url.hostname.replace(/^\[|\]$/g, '');
  if (transport !== 'native-postgres-v1' || hosts.length !== 1 || hosts[0] !== '/run/sabalan-postgres'
    || url.hostname !== 'localhost' || url.port !== '5432' || !url.password || url.hash
    || url.searchParams.getAll('schema').length !== 1 || url.searchParams.get('schema') !== 'public'
    || [...url.searchParams.keys()].some(key => !['host', 'schema', 'connection_limit', 'pool_timeout', 'application_name'].includes(key))) {
    throw new Error('RUNTIME_DATABASE_TRANSPORT_INVALID');
  }
  for (const [key, maximum] of [['connection_limit', 128], ['pool_timeout', 120]] as const) {
    const values = url.searchParams.getAll(key);
    if (values.length !== 1 || !/^[1-9][0-9]*$/.test(values[0]) || Number(values[0]) > maximum) {
      throw new Error('RUNTIME_DATABASE_POOL_BOUNDS_REQUIRED');
    }
  }
  return hosts[0];
}
