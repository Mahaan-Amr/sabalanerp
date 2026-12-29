import assert from 'node:assert/strict';

// Only for the native api-readiness owner after recheckReview(fresh).
// This projection cannot authenticate externally supplied JSON. Keep it in
// the locked owner and never merge it into the public readiness report.
export function _smsLiveFleet({
  publication, carriers, backend, frontend, manifest, pin, reviewedWorker, report
}) {
  const commit = /^[a-f0-9]{40}$/;
  const digest = /^[a-f0-9]{64}$/;
  const { registry, publicationSha256 } = publication;
  const active = registry.current.erp;
  const candidate = manifest.commit;
  const worker = backend.Config.Labels['io.sabalan.performance.source-commit'];
  const browser = frontend.Config.Labels['io.sabalan.performance.source-commit'];
  const previousBackendImage = backend.Image;
  assert.ok(manifest.format === 'sabalan-qualified-erp-artifacts/v1' &&
    report.format === 'sabalan-api-readiness/v1' && report.releaseAdmission === false &&
    report.productionAdmission === false && report.onlineMutation === false);
  for (const hash of [pin, publicationSha256, reviewedWorker]) assert.match(hash, digest);
  for (const id of [worker, browser, candidate]) assert.match(id, commit);
  assert.match(previousBackendImage, /^sha256:[a-f0-9]{64}$/);
  assert.ok(report.artifactManifestSha256 === pin && report.candidate === candidate &&
    report.publicationSha256 === publicationSha256 && report.workerSha256 === reviewedWorker &&
    report.worker === worker && report.images.worker === previousBackendImage &&
    report.browser === browser && report.images.blue === frontend.Image &&
    frontend.Config.Labels['io.sabalan.browser.build-id'] === active);

  // The registry identifies the current build. Equal commits on different
  // builds are separate retained readers, including the standalone backend.
  assert.ok(carriers instanceof Map && carriers.size > 0 && carriers.size <= 256 &&
    registry.builds.length === carriers.size && registry.apiBindings.length === carriers.size &&
    report.readers.length === carriers.size);
  const builds = new Set();
  for (const [index, build] of registry.builds.entries()) {
    assert.ok(typeof build.id === 'string' && build.id && build.id !== manifest.browserId &&
      !builds.has(build.id) && carriers.has(build.id));
    builds.add(build.id);
    const reader = report.readers[index];
    assert.ok(reader.buildId === build.id && reader.api === carriers.get(build.id).commit);
    if (build.id === active) assert.ok(build.image === frontend.Image);
  }

  const retainedApis = [];
  let api;
  for (const binding of registry.apiBindings) {
    assert.ok(builds.delete(binding.buildId));
    const row = carriers.get(binding.buildId);
    assert.match(row.commit, commit);
    assert.ok(row.paired === (binding.slotId !== 'backend_single'));
    if (!row.paired) assert.ok(row.commit === worker && binding.image === previousBackendImage);
    if (binding.buildId === active) {
      assert.ok(row.paired && row.commit === browser);
      api = row.commit;
    } else {
      retainedApis.push(row.commit);
    }
  }
  assert.ok(builds.size === 0 && api !== undefined);
  const fleet = Object.freeze({ api, worker, retainedApis: Object.freeze(retainedApis), candidate });
  return Object.freeze({ fleet, previousBackendImage, publicationSha256, workerSha256: reviewedWorker });
}
