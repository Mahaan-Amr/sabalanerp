import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesRestoredQaCatalog } from '../restoredQaCatalog';

const original = {
  receiptHash: 'd4e35647f17d6aed42460b550dc0d8a55c53231bd2f4a11e2e5e01d9d1ac87eb',
  source: { name: 'sabalanerp', systemIdentifier: '7609810350852628513', oid: '3604226' },
  target: { name: 'sabalanerp', systemIdentifier: '7725397776998772781', oid: '119501' },
  bootHash: '45ded020859b08228db16b47bee1f1256c1cc2c79efd81837d053f5e7636e9dd',
  reportHash: '315b6bbcdaaa794486800fcb16b152dc32030f7a6cf3610df791a670cda163ab',
  backup: 'qa', role: 'control', transport: 'native-postgres-v1', selector: 'a'.repeat(64),
};
test('only the measured source and restored QA cluster on its original boot qualify', () => {
  assert.equal(matchesRestoredQaCatalog(original), true);
  for (const key of ['receiptHash','bootHash','reportHash','backup','role','transport','selector']) {
    assert.equal(matchesRestoredQaCatalog({...original,[key]:''}),false);
  }
  for(const [key, value] of [['backup','production'],['role','standalone'],['role','erp-api']]) {
    assert.equal(matchesRestoredQaCatalog({...original,[key]:value}),false);
  }
  for (const key of ['target','source'] as const) {
    for (const field of ['name','oid','systemIdentifier']) {
      assert.equal(matchesRestoredQaCatalog({...original,[key]:{...original[key],[field]:'other'}}),false);
    }
  }
  assert.equal(matchesRestoredQaCatalog({...original,target:original.source}),false);
});