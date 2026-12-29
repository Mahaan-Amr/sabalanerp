import fs from 'node:fs';
import path from 'node:path';
import {canonicalConfigurationSha256} from './canonical-previous-release-configuration.mjs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
import {validatePreservationJournal} from './preserved-clamav.mjs';
import {readMaintenanceRecord} from '../../backend/scripts/maintenance-image-binding.mjs';
import {assertLock} from './maintenance-image-selection.mjs';

const root = '/opt/sabalanerp';
const envFile = root + '/deploy/.env.prod';
const base = root + '/docker-compose.prod.yml';
const sha = data => createHash('sha256').update(data).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const reject = () => new Error('ERP_PREVIOUS_WORKER_RENDER_UNPROVEN');
function check(ok) { if (!ok) throw reject(); }

// Reconstruct the prior native Maintenance release from its recorded images
// and completed journal. The live container is only compared by the caller.
export function renderPreviousWorker({reports, releaseId, sourceCommit, backendImage,
  nginxImage, socketGid, environmentBindSha256}) {
  try {
    assertLock(root);
    check(reports === root + '/reports/deploy' && /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12,16}-release$/.test(releaseId) &&
      /^[a-f0-9]{40}$/.test(sourceCommit) && /^sha256:[a-f0-9]{64}$/.test(nginxImage) &&
      Number.isSafeInteger(socketGid) && socketGid > 0 && digest(environmentBindSha256));
    const operation = 'deploy-' + releaseId;
    const pins = new Map();
    function read(name) {
      const file = reports + '/' + name;
      const bytes = readPinnedContent(file, undefined, {maximum: 16 * 1024 ** 2});
      pins.set(file, sha(bytes));
      return bytes.toString('utf8');
    }
    const report = JSON.parse(read(operation + '.json'));
    const raw = read(operation + '.journal.jsonl');
    check(raw.endsWith('\n'));
    const events = raw.slice(0,-1).split('\n').map(line => JSON.parse(line));
    const first = validatePreservationJournal(events);
    const last = events.at(-1);
    check(report.mode === 'RELEASE' && report.applicationTopology === 'erp-only' &&
      report.deploymentId === operation && report.releaseId === releaseId && report.targetCommit === sourceCommit &&
      first.deploymentId === operation && first.event === 'deployment-prepared' &&
      last.event === 'deployment-finished' && last.phase === 'COMPLETED');
    const binding = first.details.maintenanceImages;
    const record = reports + '/maintenance-images-' + operation + '.json';
    readMaintenanceRecord(record, binding);
    const m = binding.content;
    check(m.applicationCommit === sourceCommit && m.images.backend.image === backendImage &&
      m.inquirySourceCommit === null && m.uploadPolicy === 'no-malware-scan' &&
      isDeepStrictEqual(m.target, {composeFile:'docker-compose.prod.yml', qaPlanSha256:null}));
    const {schemaHash, policyHash} = JSON.parse(read('performance-database-' + operation + '.json'));
    check(digest(schemaHash) && digest(policyHash));
    const originalOverrides = {APP_COMMIT:sourceCommit, DEPLOYMENT_RELEASE_ID:releaseId,
      PERFORMANCE_RELEASE_COMMIT:sourceCommit, PERFORMANCE_RELEASE_SOURCE_HASH:m.applicationSourceHash,
      PERFORMANCE_RELEASE_SCHEMA_HASH:schemaHash, PERFORMANCE_RELEASE_POLICY_HASH:policyHash};
    for (const prefix of ['DEPLOYMENT_', 'PERFORMANCE_RELEASE_']) {
      originalOverrides[prefix + 'BACKEND_IMAGE'] = backendImage;
      originalOverrides[prefix + 'FRONTEND_IMAGE'] = m.images.frontend.image;
      originalOverrides[prefix + 'INQUIRY_IMAGE'] = '';
    }
    const execute = (bin, args, extra = {}, input) => execFileSync(bin, args, {
      cwd:root, input, stdio:[input ? 'pipe' : 'ignore','pipe','pipe'], timeout:30000, maxBuffer:16 * 1024 ** 2,
      env:{PATH:'/usr/bin:/bin', ...extra}});
    const file = 'docker-compose.prod.yml';
    const git = (...args) => execute('/usr/bin/git', ['--no-replace-objects', ...args],
      {GIT_NO_LAZY_FETCH:'1', GIT_ALLOW_PROTOCOL:'', GIT_TERMINAL_PROMPT:'0'});
    check(git('rev-parse',sourceCommit+'^{tree}').toString().trim() === m.applicationTree);
    // The checkout may already contain the new release. Supply the archived
    // Compose bytes via stdin and preserve the original project directory.
    const originalBase = git('show',sourceCommit+':'+file);
    check(originalBase.length > 0 && originalBase.length < 1024 ** 2);
    const scripts = fileURLToPath(new URL('.', import.meta.url));
    function overlays() {
      const paths = JSON.parse(execute('/usr/bin/python3', ['-IB','-c',
        'import sys,json;sys.path.insert(0,sys.argv[1]);from native_postgres_transport import pinned_overlays;print(json.dumps(pinned_overlays()))',
        scripts]));
      check(isDeepStrictEqual(paths, ['/etc/sabalan-runtime/docker-compose.native-postgres.yml',
        '/etc/sabalan-runtime/docker-compose.host-ingress.yml']));
      return paths;
    }
    const paths = overlays();
    function guard() {
      assertLock(root);
      for (const [file,pin] of pins) readPinnedContent(file, pin, {maximum:16 * 1024 ** 2});
      readMaintenanceRecord(record, binding);
      check(git('show',sourceCommit+':'+file).equals(originalBase));
      readPinnedContent(envFile, environmentBindSha256, {maximum:1024 ** 2}).fill(0);
      check(isDeepStrictEqual(paths, overlays()));
    }
    guard();
    // Mirror run_compose and refresh_runtime_hash in the prebuilt release
    // branch. Build-only variables must not enter this runtime render.
    const compose = (...args) => execute('/usr/bin/docker', ['compose','--env-file',envFile,
      '--project-directory',root,'-f','-','-f',paths[0],'-f',paths[1],'config',...args], {...originalOverrides,
      COMPOSE_PROFILES:'', SABALAN_POSTGRES_SOCKET_GID:String(socketGid),
      DEPLOYMENT_APPLICATION_TOPOLOGY:'erp-only', DEPLOYMENT_NGINX_IMAGE:nginxImage,
      DEPLOYMENT_BROWSER_BUILD_ID:m.images.frontend.browser.id}, originalBase);
    const rendered = compose();
    const infrastructure = sha(rendered.toString('utf8').split('\n').filter(line =>
      !line.includes('PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH:') &&
      !line.includes('PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH:')).join('\n'));
    rendered.fill(0);
    originalOverrides.PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH = infrastructure;
    originalOverrides.PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH = infrastructure;
    const bytes = compose('--format','json');
    let graph;
    try { graph = JSON.parse(bytes); } finally { bytes.fill(0); }
    const [name,configHash,...extra] = compose('--hash','backend').toString().trim().split(/\s+/);
    check(name === 'backend' && digest(configHash) && !extra.length && graph.name === 'sabalanerp' &&
      graph.services.backend.image === backendImage && graph.services.frontend.image === m.images.frontend.image &&
      graph.services.nginx.image === nginxImage && !graph.services.inquiry && !graph.services.clamav);
    guard();
    return {canonicalService:graph.services.backend, originalOverrides, configHash};
  } catch { throw reject(); }
}

// The persisted Docker view is a second local observation. Only the
// independent, authenticated digest of the complete definition can admit
// these bytes to encrypted custody. Never publish or log these inputs.
export function observeWorkerInputs({id, image, currentInspect}) {
  try {
    assertLock(root);
    check(/^[0-9a-f]{64}$/.test(id) && image === currentInspect.Image && id === currentInspect.Id);
    const directory = '/var/lib/docker/containers/' + id;
    const pins = new Map();
    function read(file) {
      for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
        const s = fs.lstatSync(dir);
        check(s.isDirectory() && s.uid === 0 && !(s.mode & 0o022));
        if (dir === '/') break;
      }
      const st = fs.lstatSync(file);
      check((st.mode & 0o7777) === 0o600);
      const bytes = readPinnedContent(file, pins.get(file), {maximum:16 * 1024 ** 2});
      pins.set(file, sha(bytes));
      return bytes;
    }
    function json(name) {
      const bytes = read(directory + '/' + name);
      try { return JSON.parse(bytes); } finally { bytes.fill(0); }
    }
    const saved = json('config.v2.json');
    const expectedHostConfig = json('hostconfig.json');
    check(saved.ID === id && saved.Image === image && saved.State.Running === true &&
      saved.State.StartedAt === currentInspect.State.StartedAt &&
      isDeepStrictEqual(saved.Config, currentInspect.Config) &&
      isDeepStrictEqual(expectedHostConfig, currentInspect.HostConfig) &&
      !expectedHostConfig.Privileged && !expectedHostConfig.AutoRemove);
    const single = key => {
      const values = saved.Config.Env.filter(line => line.startsWith(key + '='));
      check(values.length === 1);
      return values[0].slice(key.length + 1);
    };
    const sourceCommit = single('APP_COMMIT'), releaseId = single('DEPLOYMENT_RELEASE_ID');
    const expectedComposeLabels = Object.fromEntries(Object.entries(saved.Config.Labels)
      .filter(([name]) => name.startsWith('com.docker.compose.')));
    const label = key => expectedComposeLabels['com.docker.compose.' + key];
    check(label('project') === 'sabalanerp' && label('service') === 'backend' &&
      label('container-number') === '1' && label('oneoff') === 'False' && label('image') === image &&
      label('project.environment_file') === envFile && label('project.working_dir') === root &&
      label('project.config_files') === [base, '/etc/sabalan-runtime/docker-compose.native-postgres.yml',
        '/etc/sabalan-runtime/docker-compose.host-ingress.yml'].join(','));
    const expectedIdentity = {containerId:id, imageId:image, startedAt:saved.State.StartedAt};
    const configSha256 = canonicalConfigurationSha256(saved.Config);
    const hostConfigSha256 = canonicalConfigurationSha256(expectedHostConfig);
    read(envFile).fill(0);
    const environmentBindSha256 = pins.get(envFile);
    const snapshotSha256 = canonicalConfigurationSha256({sourceCommit,
      releaseId, expectedIdentity, configSha256, hostConfigSha256, environmentBindSha256});
    function recheck() {
      assertLock(root);
      for (const file of pins.keys()) read(file).fill(0);
      assertLock(root);
    }
    recheck();
    return {recheck, inputs:{sourceCommit, releaseId, snapshotSha256,
      expectedIdentity, expectedComposeLabels, configSha256,
      environmentBindProof:{verified:true, expectedSha256:environmentBindSha256, actualSha256:pins.get(envFile)},
      hostConfigProof:{expectedHostConfig, expectedSha256:hostConfigSha256,
        actualSha256:canonicalConfigurationSha256(currentInspect.HostConfig), bindsPermutationVerified:true}}};
  } catch { throw reject(); }
}
