import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {inspectBlueGreenCandidate, inspectVersionedCandidate, inspectPairedUiCandidate} from '../../deploy/scripts/erp-blue-green-candidate.mjs';

test('classifies the exact source pair, including removed paths and retired predecessor graphs', async () => {
  const repository = await fs.mkdtemp(path.join(os.tmpdir(), 'erp-release-pair-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    {cwd: repository, encoding: 'utf8'}).trim();
  async function commit(file, content) {
    await fs.mkdir(path.dirname(path.join(repository, file)), {recursive:true});
    await fs.writeFile(path.join(repository, file), content);
    git('add', '--', file);
    git('commit', '--quiet', '-m', 'fixture change');
    return git('rev-parse', 'HEAD');
  }
  try {
    git('init', '--quiet');
    const base = await commit('backend/src/index.ts', 'stable\n');
    const paired = await commit('deploy/scripts/edge.mjs','unchanged operator');
    const ui = await commit('frontend/src/app/page.tsx','document\n');
    assert.equal(inspectBlueGreenCandidate(repository, paired, ui).route, 'blue-green-qualification');
    const retained = inspectPairedUiCandidate(repository,paired,ui);
    assert.equal(retained.route,'paired-ui-qualification');
    assert.equal(retained.backendTree,git('rev-parse',paired+':backend'));
    const first = inspectVersionedCandidate(repository,paired,ui,paired);
    assert.equal(first.route,'versioned-api-qualification');
    assert.equal(first.productionAdmission,false);
    assert.equal(first.workerOwner,paired);
    assert.equal(first.backendTree,retained.backendTree);
    assert.equal(first.operationsTree,retained.operationsTree);
    assert.equal(first.rollback.effects,'retain-current');
    assert.equal(inspectVersionedCandidate(repository,paired,ui,base).route,'protected-maintenance');
    assert.equal(inspectPairedUiCandidate(repository,base,ui).route,'protected-maintenance');
    await commit('frontend/src/lib/helper.ts','export const value = 1');
    const action = await commit('frontend/src/lib/save.ts',
      "'use server'; import {value} from './helper'; export async function save() { return value; }");
    const helper = await commit('frontend/src/lib/helper.ts','export const value = 2');
    assert.equal(inspectVersionedCandidate(repository,action,helper,action).route,'protected-maintenance');
    git('rm','--quiet','frontend/src/lib/save.ts');
    git('commit','--quiet','-m','remove action before testing independent handlers');
    // These run on the Next server even when the backend tree stays identical.
    for (const [file, source] of [
      ...['sitemap.ts','robots.js','manifest.ts','shop/icon2.tsx','apple-icon.tsx',
        'shop/opengraph-image.tsx','twitter-image1.jsx'].map(name =>
        ['frontend/src/app/' + name, 'export default function metadata() {}']),
      ['frontend/src/instrumentation.ts', 'export function register() {}'],
      ['frontend/src/pages/api.ts', 'export default function handle() {}'],
      ['frontend/src/lib/actions.ts', '"use server"; export async function save() {}'],
    ]) {
      const current = git('rev-parse','HEAD');
      const changed = await commit(file,source);
      assert.equal(inspectVersionedCandidate(repository,current,changed,current).route,'protected-maintenance',file);
      git('rm','--quiet',file);
      git('commit','--quiet','-m','remove server entry');
      assert.equal(inspectBlueGreenCandidate(repository,changed,git('rev-parse','HEAD')).route,'protected-maintenance',file);
    }
    const schema = await commit('backend/prisma/schema.prisma', 'changed\n');
    assert.equal(inspectVersionedCandidate(repository,ui,schema,ui).route,'protected-maintenance');
    assert.equal(inspectVersionedCandidate(repository, ui, schema, base).route, 'protected-maintenance');
    assert.throws(() => inspectVersionedCandidate(repository, ui, schema, 'HEAD'));
    assert.equal(inspectBlueGreenCandidate(repository, ui, schema).route, 'protected-maintenance');
    assert.equal(inspectBlueGreenCandidate(repository, schema, ui).route, 'protected-maintenance');
    git('rm', '--quiet', 'backend/prisma/schema.prisma');
    git('commit', '--quiet', '-m', 'fixture removal');
    assert.equal(inspectBlueGreenCandidate(repository, schema, git('rev-parse','HEAD')).route, 'protected-maintenance');
    const beforeLegacy = git('rev-parse','HEAD');
    git('update-index','--add','--cacheinfo', '160000,' + ui + ',apps/sabalan-inquiry');
    git('commit','--quiet','-m','legacy graph');
    const old = git('rev-parse','HEAD');
    const oldUi = await commit('frontend/src/app/page.tsx','doc v2\n');
    assert.equal(inspectBlueGreenCandidate(repository, old, oldUi).route, 'protected-maintenance');
    assert.equal(inspectBlueGreenCandidate(repository, beforeLegacy, old).route, 'protected-maintenance');
    assert.throws(() => inspectBlueGreenCandidate(repository, 'HEAD~1', oldUi));
  } finally {await fs.rm(repository, {recursive:true, force:true});}
});
