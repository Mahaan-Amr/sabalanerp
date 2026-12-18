import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { validateReleaseEnvironment } from './performance-deployment-environment.mjs';

export function releaseServices(backend) {
  const policy = backend?.Config?.Labels?.['io.sabalan.release.upload-policy'];
  if (policy !== undefined && policy !== 'no-malware-scan') throw new Error('Unknown upload policy in backend release identity.');
  const label = backend?.Config?.Labels?.['io.sabalan.release.application-topology'];
  const topology = backend?.Config?.Env?.find(entry => entry.startsWith('DEPLOYMENT_APPLICATION_TOPOLOGY='))?.split('=')[1];
  if (label !== undefined && label !== 'erp-only') throw new Error('Unknown application topology in backend release identity.');
  if ((topology === 'erp-only') !== (label === 'erp-only')) throw new Error('Application topology does not match the backend image.');
  if (label === 'erp-only' && policy !== 'no-malware-scan') throw new Error('Unknown ERP release upload policy.');
  const services = ['backend', 'frontend', ...(label === 'erp-only' ? [] : ['inquiry']), 'nginx', 'postgres'];
  return policy === 'no-malware-scan' ? services : [...services, 'clamav'];
}
export function nativeBackupServices(backend) {
  const roles = releaseServices(backend);
  const transport = backend?.Config?.Env?.filter(entry => entry.startsWith('SABALAN_DATABASE_TRANSPORT='));
  if (roles.join(',') !== 'backend,frontend,nginx,postgres' || transport?.length !== 1 ||
      transport[0] !== 'SABALAN_DATABASE_TRANSPORT=native-postgres-v1') {
    throw new Error('Native backup requires the enrolled ERP runtime.');
  }
  return ['backend', 'frontend', 'nginx'];
}
export function existingRelease(containers, nativeBackup = false) {
  const backend = containers.find(c => c.Config?.Labels?.['com.docker.compose.service'] === 'backend');
  const services = nativeBackup ? nativeBackupServices(backend) : releaseServices(backend);
  if (nativeBackup && containers.length !== services.length) throw new Error('Unexpected native fleet.');
  const images = {};
  let identity;
  for (const service of services) {
    const matches = containers.filter(c => c.Config?.Labels?.['com.docker.compose.service'] === service);
    if (matches.length !== 1) throw new Error(`Existing release requires exactly one ${service} container.`);
    const container = matches[0];
    if (!container.State?.Running || container.State?.Health?.Status !== 'healthy') {
      throw new Error(`Existing release ${service} must be running and healthy.`);
    }
    if (!/^sha256:[a-f0-9]{64}$/.test(container.Image)) throw new Error(`Existing ${service} image is not immutable.`);
    images[service] = container.Image;
    if (service === 'backend') {
      const environment = Object.fromEntries(container.Config.Env.map(entry => {
        const split = entry.indexOf('='); return [entry.slice(0, split), entry.slice(split + 1)];
      }));
      identity = validateReleaseEnvironment(Object.fromEntries(Object.entries(environment).filter(([key]) =>
        key.startsWith('PERFORMANCE_RELEASE_') || key === 'PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH' ||
        key === 'DEPLOYMENT_APPLICATION_TOPOLOGY')));
      if (Object.entries(identity).some(([key, value]) => !value &&
        !(key === 'PERFORMANCE_RELEASE_INQUIRY_IMAGE' && identity.DEPLOYMENT_APPLICATION_TOPOLOGY === 'erp-only'))) {
        throw new Error('Existing release identity is incomplete.');
      }
    }
  }
  for (const service of services.filter(service => ['backend', 'frontend', 'inquiry'].includes(service))) {
    if (identity[`PERFORMANCE_RELEASE_${service.toUpperCase()}_IMAGE`] !== images[service]) {
      throw new Error(`Existing ${service} image disagrees with recorded release identity.`);
    }
  }
  return { images, identity };
}

export function releaseExports(release) {
  const environment = {
    ...release.identity,
    DEPLOYMENT_TARGET_COMMIT: release.identity.PERFORMANCE_RELEASE_COMMIT,
    ...(release.identity.DEPLOYMENT_APPLICATION_TOPOLOGY === 'erp-only' && { DEPLOYMENT_INQUIRY_IMAGE: '' }),
    ...Object.fromEntries(Object.entries(release.images).map(([service, image]) => [`DEPLOYMENT_${service.toUpperCase()}_IMAGE`, image])),
  };
  // Every value has been validated as a commit, digest or hash; no secrets or shell syntax.
  return Object.entries(environment).map(([key, value]) => `export ${key}='${value}'`).join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(releaseExports(existingRelease(JSON.parse(fs.readFileSync(0, 'utf8')), process.argv[2] === '--native-backup')));
}
