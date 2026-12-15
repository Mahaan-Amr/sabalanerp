import { reportResources, startManagedLocal } from './lib/local-resources.mjs';
import { assertStandardLocalStartup, localCompose, startStandardLocal } from './lib/standard-local-docker.mjs';

const args = process.argv.slice(2);
const compose = args[0] === '--acceptance'
  ? [...localCompose, '-f', 'docker-compose.performance-acceptance.yml']
  : localCompose;
if (compose !== localCompose) args.shift();

try {
  if (args[0] === '--resources') {
    reportResources(args.includes('--databases'));
  } else if (args[0] === '--managed') {
    process.exitCode = startManagedLocal(compose, args.slice(1));
  } else if (args.length === 1 && args[0] === '--check') {
    assertStandardLocalStartup(compose);
  } else {
    process.exitCode = startStandardLocal(compose, args);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
