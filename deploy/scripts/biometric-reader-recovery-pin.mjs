import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';

const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function check(ok) { if (!ok) throw new Error('ERP_READER_RECOVERY_PIN_UNPROVEN'); }

// The gate hashes parsed terminal JSON. The native owner hashes the sorted
// ASCII file including its final LF. Neither digest authorizes a restart.
export function verifyApiReturn(terminal,terminalPin,active,worker) {
  check(digest(worker) && digest(terminalPin) && sha(JSON.stringify(terminal)) === terminalPin &&
    terminal.phase === 'QUIESCENT' && terminal.nativeReaped === true && terminal.nativeStatus === 0 &&
    terminal.databaseQuiet === true && terminal.role === 'erp-api' && terminal.workerSha256 === worker &&
    terminal.format === 'sabalan-runtime-native/v1' && active.phase === 'ACTIVE');
  for (const field of ['format','role','workerSha256','buildId','commit','commandSha256','edgeAddress',
    'clusterIdentifier','connection','initialDatabase']) {
    check(Object.hasOwn(terminal,field) && same(terminal[field],active[field]));
  }
  for (const claim of [terminal,active]) {
    check(typeof claim.instanceId === 'string' && /^[a-f0-9]{48}$/.test(claim.instanceId) &&
      claim.namespace === 'sabalan-rt-'+claim.instanceId);
  }
  check(active.namespace !== terminal.namespace && active.previousSha256 === sha(nativeReaderBytes(terminal)));
}

export function nativeReaderBytes(claim) {
  const text = JSON.stringify(claim, (_,value) => {
    if (typeof value === 'number') check(Number.isSafeInteger(value));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]));
  });
  return text.replace(/[\u007f-\uffff]/g,unit=>'\\u'+unit.charCodeAt(0).toString(16).padStart(4,'0'))+'\n';
}

// Only these two values depend on the inventory heartbeat. The template is
// separately installed under root custody after verifying both readers.
export function bindReaderRecovery(template, inventorySha256, workerDefinitionSha256) {
  check(template.format === 'sabalan-biometric-reader-recovery/v1' &&
    [template.restoreSha256,template.readbackSha256,template.rollbackInventory,
      template.executorSha256,template.maintenanceSha256,inventorySha256,workerDefinitionSha256].every(digest) &&
    template.restoreSha256 !== template.readbackSha256 &&
    template.inventorySha256 === null && template.workerDefinitionSha256 === null);
  return Object.freeze({...template,inventorySha256,workerDefinitionSha256});
}

// This is an identity lookup only. A past decision cannot authorize a stop,
// installation, new signature or return. Missing and ambiguous history fail.
export function archivedReaderRecovery(template, names, read, verifier) {
  const matches = [];
  for (const name of names) {
    if (!/^[a-f0-9]{64}-installation-gate[.]json$/.test(name)) continue;
    const raw = read(name);
    const {format,operationId,kind,...binding} = JSON.parse(raw);
    if (binding.deploymentId !== template.deploymentId || binding.command !== 'installation-drain-check') continue;
    check(format === 'sabalan-biometric-review/v1' && kind === 'installation-gate' &&
      operationId === name.slice(0,64) && binding.phase === 'TRAFFIC_BLOCKED' &&
      ['releaseId','targetCommit','maintenanceSha256','rollbackReleaseSetSha256'].every(k=>binding[k] === template[k]));
    const signed = verifier.verify(JSON.parse(read(operationId+'-installation-gate.signed')));
    const p = signed.proof;
    check(signed.format === 'sabalan-biometric-independent/v1' && signed.approved === true &&
      signed.kind === kind && signed.requestSha256 === sha(raw) && p.operationId === operationId &&
      p.format === 'sabalan-biometric-installation-gate/v1' && p.target === 'production' &&
      p.independentAdmission === binding.approvalSha256 && digest(p.independentAdmission) &&
      same(p.binding,binding) && p.unknownCount === 0 && !Object.hasOwn(p,'drainIntentSha256'));
    const evidence = bindReaderRecovery(template,p.inventorySha256,p.readerRecovery.workerDefinitionSha256);
    check(same(evidence,p.readerRecovery) && sha(JSON.stringify(evidence)) === p.recoveryReadySha256);
    matches.push(evidence);
  }
  check(matches.length === 1);
  verifier.current();
  return matches[0];
}
