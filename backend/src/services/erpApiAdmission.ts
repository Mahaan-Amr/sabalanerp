import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import fs from 'node:fs';
import { applicationRuntimeDatabaseUrl } from './runtimeNativeAuthority';

// Loading the admin router creates upload directories during module initialization.
export function erpRecoveryEnvironment(directory: string) {
  return {success:true, data:{sanitizedEnvironment:fs.existsSync(directory + '/sanitized-environment.json')}};
}

type Request = {
  socket: {remoteAddress?: string};
  headers: {'x-deployment-id'?: string | string[]} | NodeJS.Dict<string | string[]>;
  method?: string; url?: string;
};

// The edge overwrites x-deployment-id after selecting from its durable head.
// The header alone is never authority to reach an unpublished API.
export function allowErpApiRequest(request: Request, environment: NodeJS.ProcessEnv = process.env) {
  const peer = request.socket.remoteAddress?.replace(/^::ffff:/,'');
  const build = environment.ERP_API_BUILD_ID;
  if (!build || !/^[a-z][a-z0-9_-]{7,95}$/.test(build)) return false;
  if (peer === '127.0.0.1') return request.method === 'GET' && request.url === '/api/ready';
  return !!peer && isIPv4(peer) && /^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(peer)
    && peer === environment.ERP_API_EDGE_IPV4 && request.headers['x-deployment-id'] === build;
}

export function assertErpApiOwnership() {
  const file = '/app/recovery-coordination/deployment-runtime-native.json';
  if (process.env.BACKEND_RUNTIME_ROLE !== 'erp-api' || !applicationRuntimeDatabaseUrl()
    || fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()
    || createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== process.env.ERP_API_WORKER_SHA256) {
    throw Error('ERP_API_OWNERSHIP_REQUIRED');
  }
}
