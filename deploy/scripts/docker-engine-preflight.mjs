import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const previous = '29.2.1-1~ubuntu.24.04~noble';
const target = '29.10.2-1~ubuntu.24.04~noble';
// Docker stable Noble amd64 package index, including the complete reverse set.
const packages = [
  ['docker-ce', previous, 22479000, 'a685583d52f2cec2c821e422c15afba787a6e2b96664d5d3c422fe8ff1edaaea'],
  ['docker-ce-cli', previous, 16307556, '2662dd7e2aa36ad4ee655b70c74920b370e38c229409bf0a012c3615312fdf99'],
  ['docker-ce-rootless-extras', previous, 6386692, '2d4ea53f25647196abee7081afb0a909283ae6cadda406ea25d1cada2f24f53d'],
  ['docker-ce', target, 25002864, 'bb6a19b365f9ee2dd41f1498ae097c89b81bbaab32c0823567b9bd4e7ea15ace'],
  ['docker-ce-cli', target, 8623580, '343ce3454629bf143d9a5f7adf0ada035e0cedfd77fd27c84fa0365fcfac4ff8'],
  ['docker-ce-rootless-extras', target, 10815172, 'dfd22c736a758f7191c8e5928d0623a9a7a34e66f3f2a3d1d2c77ea63ffe3410'],
];

export function verifyPackages(directory) {
  let totalBytes = 0;
  for (const [name, version, size, sha] of packages) {
    const filename = `${name}_${version}_amd64.deb`;
    const path = resolve(directory, filename);
    const stat = lstatSync(path, {throwIfNoEntry:false});
    if (!stat?.isFile() || stat.size !== size || createHash('sha256').update(readFileSync(path)).digest('hex') !== sha) {
      throw Error(`PACKAGE_INVALID:${filename}`);
    }
    totalBytes += size;
  }
  return {packageCount: packages.length, totalBytes, mutationAllowed:false};
}

export function reviewSimulation(output) {
  const expected = new Set();
  for (const [name, version] of packages) {
    if (version === target) {
      expected.add(`Inst ${name} [5:${previous}] (5:${target}`);
      expected.add(`Conf ${name} (5:${target}`);
    }
  }
  for (const line of output.split('\n')) {
    if (!/^(Inst|Conf|Remv|Purg)\b/.test(line)) continue;
    const prefix = line.split(' ').slice(0, line.startsWith('Inst ') ? 4 : 3).join(' ');
    if (!expected.delete(prefix) || !line.endsWith('[amd64])')) throw Error('ENGINE_TRANSACTION_UNEXPECTED');
  }
  if (expected.size) throw Error('ENGINE_TRANSACTION_INCOMPLETE');
  return {simulation:'exact-upgrade', mutationAllowed:false};
}

export function reviewHost({release, architecture, inventory}, directory, execute) {
  if (!/^ID=ubuntu$/m.test(release) || !/^VERSION_CODENAME=noble$/m.test(release) || architecture !== 'amd64') {
    throw Error('ENGINE_HOST_PLATFORM');
  }
  const lines = inventory.trimEnd().split('\n');
  const files = [];
  for (const [name, version] of packages) {
    if (version !== target) continue;
    if (!lines.includes(`${name}\tamd64\tinstall ok installed\t5:${previous}`)) {
      throw Error(`ENGINE_HOST_BASELINE:${name}`);
    }
    files.push(resolve(directory, `${name}_${target}_amd64.deb`));
  }
  const containerd = lines.find(line => line.startsWith('containerd.io\tamd64\tinstall ok installed\t'))?.split('\t')[3];
  if (!containerd || lines.length !== 4) throw Error('ENGINE_HOST_INVENTORY');
  try {
    execute('/usr/bin/dpkg', ['--compare-versions', containerd, 'ge', '2.1.5']);
  } catch {
    throw Error('ENGINE_HOST_CONTAINERD_REQUIRES_2.1.5');
  }
  const simulation = execute('/usr/bin/apt-get', [
    '--simulate', '--no-download', '--no-remove', '--no-install-recommends', 'install', ...files,
  ]);
  return {containerd, ...reviewSimulation(simulation)};
}

function run(command, args) {
  return execFileSync(command, args, {
    env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL:'C'}, encoding:'utf8', timeout:60000,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, directory] = process.argv.slice(2);
  if (!['packages', 'host'].includes(mode) || !directory || process.argv.length !== 4) {
    throw Error('Expected packages|host <directory>');
  }
  const report = verifyPackages(directory);
  if (mode === 'host') {
    const host = {
      release:readFileSync('/etc/os-release', 'utf8'),
      architecture:run('/usr/bin/dpkg', ['--print-architecture']).trim(),
      inventory:run('/usr/bin/dpkg-query', ['-W', '-f=${Package}\\t${Architecture}\\t${Status}\\t${Version}\\n',
        'docker-ce', 'docker-ce-cli', 'docker-ce-rootless-extras', 'containerd.io']),
    };
    Object.assign(report, reviewHost(host, directory, run));
  }
  console.log(JSON.stringify(report));
}
