import fs from 'node:fs';

export const releaseEnvironmentKeys = [
  'PERFORMANCE_RELEASE_COMMIT', 'PERFORMANCE_RELEASE_SOURCE_HASH',
  'PERFORMANCE_RELEASE_SCHEMA_HASH', 'PERFORMANCE_RELEASE_POLICY_HASH',
  'PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH', 'PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH',
  'PERFORMANCE_RELEASE_BACKEND_IMAGE', 'PERFORMANCE_RELEASE_FRONTEND_IMAGE',
  'PERFORMANCE_RELEASE_INQUIRY_IMAGE',
];

export const validateReleaseEnvironment = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid rollback runtime identity.');
  if (Object.keys(input).some((key) => !releaseEnvironmentKeys.includes(key) && key !== 'DEPLOYMENT_APPLICATION_TOPOLOGY')) throw new Error('Unexpected rollback identity field.');
  const topology = input.DEPLOYMENT_APPLICATION_TOPOLOGY || '';
  if (topology && !['erp-only', 'legacy-inquiry'].includes(topology)) throw new Error('Invalid rollback application topology.');
  if (topology === 'erp-only' && input.PERFORMANCE_RELEASE_INQUIRY_IMAGE) throw new Error('ERP release includes Inquiry image.');
  const result = Object.fromEntries(releaseEnvironmentKeys.map((key) => {
    const value = input[key] ?? '';
    const pattern = key.endsWith('_COMMIT') ? /^[a-f0-9]{40}$/
      : key.endsWith('_IMAGE') ? /^sha256:[a-f0-9]{64}$/ : /^[a-f0-9]{64}$/;
    if (typeof value !== 'string' || (value && !pattern.test(value))) throw new Error(`Invalid rollback identity: ${key}`);
    return [key, value];
  }));
  return { ...result, ...(topology && { DEPLOYMENT_APPLICATION_TOPOLOGY: topology }) };
};

const validateRuntimeReleaseId = value => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(value)) throw new Error('Invalid rollback release ID.');
  return value;
};

if (process.argv[2] === 'capture') {
  const [container] = JSON.parse(fs.readFileSync(0, 'utf8'));
  const entries = (container.Config.Env ?? []).map((entry) => {
    const split = entry.indexOf('=');
    return [entry.slice(0, split), entry.slice(split + 1)];
  });
  const { DEPLOYMENT_RELEASE_ID: releaseId } = Object.fromEntries(entries);
  const environment = validateReleaseEnvironment(Object.fromEntries(entries.filter(([key]) =>
    releaseEnvironmentKeys.includes(key) || key === 'DEPLOYMENT_APPLICATION_TOPOLOGY')));
  process.stdout.write(JSON.stringify({ ...environment, ...(releaseId && { DEPLOYMENT_RELEASE_ID: validateRuntimeReleaseId(releaseId) }) }));
} else if (process.argv[2] === 'restore') {
  const session = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
  // Old journals predate runtime-identity capture. Their recovery behavior stays unchanged.
  if (session.rollbackPerformanceEnvironment !== undefined) {
    const { DEPLOYMENT_RELEASE_ID: releaseId, ...performance } = session.rollbackPerformanceEnvironment;
    const environment = validateReleaseEnvironment(performance);
    if (releaseId !== undefined) console.log(`export DEPLOYMENT_RUNTIME_RELEASE_ID='${validateRuntimeReleaseId(releaseId)}'`);
    for (const [key, value] of Object.entries(environment)) console.log(`export ${key}='${value}'`);
    // The application commit must describe the same validated previous release.
    if (environment.PERFORMANCE_RELEASE_COMMIT) console.log(`export APP_COMMIT='${environment.PERFORMANCE_RELEASE_COMMIT}'`);
  }
}
