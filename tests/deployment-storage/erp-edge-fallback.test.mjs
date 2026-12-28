import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {BrowserOperationJournal} from '../../deploy/scripts/browser-operation-journal.mjs';
import {assertFallbackJournalsIdle} from '../../deploy/scripts/erp-edge-fallback.mjs';

test('protected ERP fallback refuses an open socket poll until the original edge records completion', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'erp-fallback-journals-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  for (const kind of ['ui','api','socket']) {
    await fs.mkdir(path.join(root,'journals',kind),{recursive:true,mode:0o700});
  }
  const directory = path.join(root,'journals','socket');
  const edge = new BrowserOperationJournal({directory,instanceId:'1'.repeat(64)});
  await edge.initialize();
  const id = await edge.begin({registryIdentity:'a'.repeat(64),generation:1,buildId:'erp_current',
    slotId:'backend_single',image:'sha256:'+'b'.repeat(64),manifestSha256:'c'.repeat(64),method:'GET'});
  const evidence = await edge.originalPendingEvidence();
  await assert.rejects(assertFallbackJournalsIdle(root),/ERP_EDGE_PROTECTED_FALLBACK_PENDING_WORK/);
  assert.deepEqual(await edge.originalPendingEvidence(),evidence);
  await edge.complete(id,'UPSTREAM_ENDED');
  await assertFallbackJournalsIdle(root);
  await fs.rmdir(path.join(root,'journals','api'));
  await assert.rejects(assertFallbackJournalsIdle(root),{code:'ENOENT'});
  await fs.mkdir(path.join(root,'journals','api'),{mode:0o700});
  await fs.writeFile(path.join(directory,id+'.complete.json'),'{');
  await assert.rejects(assertFallbackJournalsIdle(root),/BROWSER_JOURNAL_RECORD_INVALID/);
});
