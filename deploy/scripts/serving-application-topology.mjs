import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export function servingApplicationTopology(rows, expectedContainer) {
  const fail = () => { throw new Error('SERVING_BACKEND_TOPOLOGY_UNPROVEN'); };
  if (!Array.isArray(rows) || rows.length !== 1 || !/^[a-f0-9]{64}$/.test(expectedContainer)) fail();
  const backend = rows[0], labels = backend?.Config?.Labels;
  if (backend?.Id !== expectedContainer || backend.State?.Running !== true ||
      labels?.['com.docker.compose.project'] !== 'sabalanerp' || labels['com.docker.compose.service'] !== 'backend' ||
      !Array.isArray(backend.Config.Env)) fail();
  const marker = backend.Config.Env.filter(value => value.startsWith('DEPLOYMENT_APPLICATION_TOPOLOGY='));
  if (marker.length > 1) fail();
  const env = marker[0]?.slice('DEPLOYMENT_APPLICATION_TOPOLOGY='.length) ?? 'legacy-inquiry';
  const build = labels['io.sabalan.release.application-topology'] ?? 'legacy-inquiry';
  if (!['legacy-inquiry','erp-only'].includes(env) || env !== build) fail();
  return env;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error();
    console.log(servingApplicationTopology(JSON.parse(fs.readFileSync(0,'utf8')),process.argv[2]));
  } catch {
    console.error('SERVING_BACKEND_TOPOLOGY_UNPROVEN');
    process.exitCode = 1;
  }
}

