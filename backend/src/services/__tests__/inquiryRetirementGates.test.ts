import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeReleaseDeploymentGateReport, mandatoryReleaseDeploymentGateNames } from '../deploymentGates';

test('protected publication requires the archived SQLite and retired ingress gates for an ERP-only release', () => {
  const historical = mandatoryReleaseDeploymentGateNames.map(name => ({ name, passed: true }));
  const common = { format: 'sabalan-deployment-report', mode: 'RELEASE' };
  const erpGates = historical.map(gate => gate.name === 'inquiry-sqlite-integrity'
    ? { ...gate, name: 'retired-inquiry-archive' } : gate.name === 'inquiry-health'
      ? { ...gate, name: 'retired-inquiry-ingress' } : gate);
  const erp = { ...common, version: 2, applicationTopology: 'erp-only', gates: erpGates };
  assert.equal(completeReleaseDeploymentGateReport({ ...common, version: 1, gates: historical }), true);
  assert.equal(completeReleaseDeploymentGateReport(erp), true);
  assert.equal(completeReleaseDeploymentGateReport({ ...erp, gates: historical }), false);
  assert.equal(completeReleaseDeploymentGateReport({ ...erp, gates: erpGates.filter(g => g.name !== 'retired-inquiry-archive') }), false);
  assert.equal(completeReleaseDeploymentGateReport({ ...erp, version: 1 }), false);
});

