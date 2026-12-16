import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export function servingApplicationTopology(rows, expectedContainer, native) {
  const fail = () => { throw new Error('SERVING_BACKEND_TOPOLOGY_UNPROVEN'); };
  if (!Array.isArray(rows) || rows.length !== 1 || !/^[a-f0-9]{64}$/.test(expectedContainer)) fail();
  const backend = rows[0], labels = backend?.Config?.Labels;
  if (backend?.Id !== expectedContainer || backend.State?.Running !== true ||
      labels?.['com.docker.compose.project'] !== 'sabalanerp' || labels['com.docker.compose.service'] !== 'backend' ||
      !Array.isArray(backend.Config.Env)) fail();
  if (native !== undefined) {
    const transport = backend.Config.Env.filter(value => value.startsWith('SABALAN_DATABASE_TRANSPORT='));
    if (native === '1') {
      if (transport.length !== 1 || transport[0] !== 'SABALAN_DATABASE_TRANSPORT=native-postgres-v1') fail();
    } else if (native !== '0' || transport.length ||
        labels['com.docker.compose.project.config_files']?.includes('docker-compose.native-postgres.yml') ||
        backend.Mounts?.some(m => m.Destination === '/run/sabalan-postgres')) fail();
  }
  const marker = backend.Config.Env.filter(value => value.startsWith('DEPLOYMENT_APPLICATION_TOPOLOGY='));
  if (marker.length > 1) fail();
  const env = marker[0]?.slice('DEPLOYMENT_APPLICATION_TOPOLOGY='.length) ?? 'legacy-inquiry';
  const build = labels['io.sabalan.release.application-topology'] ?? 'legacy-inquiry';
  if (!['legacy-inquiry','erp-only'].includes(env) || env !== build) fail();
  return env;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (![3,4].includes(process.argv.length)) throw new Error();
    console.log(servingApplicationTopology(JSON.parse(fs.readFileSync(0,'utf8')),process.argv[2],process.argv[3]));
  } catch {
    console.error('SERVING_BACKEND_TOPOLOGY_UNPROVEN');
    process.exitCode = 1;
  }
}
