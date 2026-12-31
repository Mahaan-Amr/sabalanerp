import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { digest } from './biometric-registry-state.mjs';

const failure = () => new Error('ERP_LEGACY_ENGINE_RESPONSE_HOLD');
function check(ok) { if (!ok) throw failure(); }

// Accept exactly the two Engine fields in either order. Match the wire
// spelling before any JSON decoding can collapse duplicate or escaped keys.
const space = String.raw`[ \t\r\n]*`;
const idField = '"Id"' + space + ':' + space + '"([0-9a-f]{64})"';
const warnings = '"Warnings"' + space + ':' + space + '(?:null|\\[' + space + '\\])';
const separator = space + ',' + space;
const response = new RegExp('^' + space + '\\{' + space + '(?:' +
  idField + separator + warnings + '|' + warnings + separator + idField +
  ')' + space + '\\}' + space + '$');

// The owner associates the single outstanding request with its service.
// createdIds contains only earlier Engine results from this same borrow.
// Consume an owned body buffer, never a shared request or transport slab.
export function legacyEngineResponse({plan, inventory, createdIds, service, status, body}) {
  try {
    check(status === 201 && Buffer.isBuffer(body) && body.length > 0 && body.length <= 4096 &&
      Object.isFrozen(plan) && Object.isFrozen(plan.readers) && [1, 2].includes(plan.readers.length) &&
      digest(plan.decision) && digest(plan.reference) && inventory.carriers.length === 2 &&
      createHash('sha256').update(JSON.stringify(inventory)).digest('hex') === plan.inventorySha256 &&
      types.isMap(createdIds) && Object.getPrototypeOf(createdIds) === Map.prototype &&
      Reflect.ownKeys(createdIds).length === 0 && createdIds.size < plan.readers.length);

    const excluded = new Set();
    const remaining = new Map();
    for (const old of inventory.carriers) {
      check(digest(old.id) && !excluded.has(old.id) && !remaining.has(old.service));
      excluded.add(old.id);
      remaining.set(old.service, old);
    }
    const targets = new Set();
    for (const item of plan.readers) {
      const old = remaining.get(item.service);
      check(Object.isFrozen(item) && remaining.delete(item.service) && old.id === item.previousId &&
        old.image === item.image && old.mountsSha256 === item.mountsSha256 && digest(item.configHash));
      if (['created','drained'].includes(item.state)) {
        check(digest(item.observedId) && !excluded.has(item.observedId));
        excluded.add(item.observedId);
      } else check(item.state === 'census-gap' && item.observedId === null);
      targets.add(item.service);
    }
    for (const [name, id] of createdIds) {
      check(targets.delete(name) && digest(id) && !excluded.has(id));
      excluded.add(id);
    }
    check(targets.has(service));
    const match = response.exec(body.toString('latin1'));
    check(match);
    const id = match[1] ?? match[2];
    check(!excluded.has(id));
    return id;
  } catch {
    throw failure();
  } finally {
    if (Buffer.isBuffer(body)) body.fill(0);
  }
}
