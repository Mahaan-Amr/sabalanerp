import assert from 'node:assert/strict';
import {publishProtectedErpRouting} from './erp-protected-routing-owner.mjs';

const [operation,repository,envFile,qualificationFile,qualificationSha256,expectedPublicationSha256,artifactManifestFile,artifactManifestSha256] = process.argv.slice(2);

try {
  assert.ok(operation === 'promote' && process.argv.length === 10 || operation === 'rollback' && process.argv.length === 8,
    'ERP_ROUTING_SWITCH_ARGUMENTS_REQUIRED');
  assert.match(expectedPublicationSha256,/^[a-f0-9]{64}$/);
  const record = await publishProtectedErpRouting({operation,repository,envFile,qualificationFile,qualificationSha256,
    expectedPublicationSha256,artifactManifestFile,artifactManifestSha256});
  console.log(JSON.stringify({operation,publicationSha256:record.publicationSha256,generation:record.generation}));
} catch (error) {
  const code = error.message.split('\n')[0];
  console.error(/^ERP_(?:EDGE|ROUTING)_[A-Z_]+(?::[A-Za-z0-9_-]+)*$/.test(code) ? code : 'ERP_ROUTING_SWITCH_REFUSED');
  process.exitCode = 1;
}
