/** One-time inputs for the protected synthetic cutover witness. Never reuse a restored database. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';
import {erpQaActor,erpQaCustomer,erpQaDatabase,erpQaPhone,observeQaErpRuntime,observeQaSeedPrefix,qaPrivateFile} from './erp-edge-qa-runtime.mjs';

// Exact C-ordered name:checksum lines for the frozen 439-file predecessor.
const prefixDigest = '6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60';
const prefixCheck = `
  LOCK TABLE public._prisma_migrations IN SHARE MODE;
  DO $$ BEGIN
    IF (SELECT count(*)=439 AND count(DISTINCT migration_name)=439 AND count(checksum)=439
      AND bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL)
      AND encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
        ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')='${prefixDigest}'
      FROM public._prisma_migrations) IS NOT TRUE
    THEN RAISE EXCEPTION 'ERP_EDGE_QA_PREFIX_REQUIRED'; END IF;
  END $$;`;

function seed(prefix,repository,envFile,fixtureFile,fixtureSha,passwordFile,system) {
  assert.equal(process.argv.length,prefix?9:8);
  assert.equal(repository,'/opt/sabalanerp');
  assert.match(system,/^[1-9][0-9]+$/);
  assert.match(fixtureSha,/^[a-f0-9]{64}$/);
  assertProtectedLock(repository);
  const qa = prefix ? observeQaSeedPrefix(repository,envFile) : observeQaErpRuntime(repository,envFile);
  assert.equal(qa.identity.systemIdentifier,system);
  if (!prefix) {
    assert.ok(!['f0957f6366df809c5e1ef52571d3385f98a383c9','c7cc8358d2a742f1d1623508d14060eabdbc0585'].includes(qa.plan.applicationCommit),'ERP_EDGE_QA_PREFIX_REQUIRED');
    assert.equal(qa.backend.Config.Labels['io.sabalan.performance.source-commit'],qa.plan.applicationCommit);
  }
  assert.equal(qa.identity.syntheticActor,null);
  assert.equal(qa.identity.syntheticCustomer,null);
  const dirs = [...fs.readFileSync(envFile,'utf8').matchAll(/^DEPLOYMENT_REPORT_DIR_HOST=(\/srv\/sabalanerp-qa\/[a-zA-Z0-9._/-]+)\r?$/gm)];
  assert.equal(dirs.length,1);
  assert.equal(fs.realpathSync(dirs[0][1]),dirs[0][1]);
  for (const file of [path.join(repository,'.deploy-state/erp-blue-green'),path.join(dirs[0][1],'active-deployment-session.json')]) {
    assert.equal(fs.lstatSync(file,{throwIfNoEntry:false}),undefined);
  }
  let passwordPin;
  if (prefix) {
    const root = dirs[0][1];
    const {SABALAN_QA_PREFIX_REVIEW:file,SABALAN_QA_PREFIX_REVIEW_SHA256:reviewPin,
      SABALAN_QA_PREFIX_STARTED_SHA256:startedPin,SABALAN_QA_PREFIX_ACL_SHA256:aclPin} = process.env;
    for (const pin of [reviewPin,startedPin,aclPin]) assert.match(pin,/^[a-f0-9]{64}$/);
    const review = JSON.parse(qaPrivateFile(file,reviewPin,65536));
    const started = JSON.parse(qaPrivateFile(path.join(root,'prefix-started.json'),startedPin,65536));
    const acl = JSON.parse(qaPrivateFile(path.join(root,'prefix-acl.json'),aclPin,16*1024**2));
    assert.equal(review.format,'sabalan-qa-prefix-review/v1');
    assert.equal(started.reviewSha256,reviewPin);
    assert.equal(started.qaPlanSha256,qa.target.qaPlanSha256);
    assert.equal(started.postgresId,qa.postgres.Id);
    assert.equal(started.system,system);
    assert.equal(acl.format,'sabalan-qa-prefix-acl/v1');
    assert.equal(acl.system,system);
    assert.equal(acl.oid,started.oid);
    assert.equal(acl.prefix,prefixDigest);
    assert.deepEqual([envFile,fixtureFile,fixtureSha,passwordFile],
      [review.envFile,review.fixtureFile,review.fixtureSha256,review.passwordFile]);
    passwordPin = review.passwordSha256;
    assert.match(passwordPin,/^[a-f0-9]{64}$/);
  }
  const fixture = JSON.parse(qaPrivateFile(fixtureFile,fixtureSha,128*1024));
  assert.equal(fixture.title,'Synthetic Green ERP contract');
  assert.equal(fixture.customerId,erpQaCustomer);
  assert.equal(fixture.departmentId,'erp_road_fixture_department');
  assert.equal(fixture.contractData.projectId,'erp_road_fixture_project');
  assert.equal(fixture.totalAmount,23071875);
  const products = new Set(fixture.contractData.products.map(row=>row.productId));
  assert.ok(products.size>0 && products.size<=100);
  for (let i=0;i<products.size;i++) assert.ok(products.has('erp_road_fixture_product_'+i));
  const password = qaPrivateFile(passwordFile,passwordPin,4096).toString().trim();
  assert.ok(/^[A-Za-z0-9_-]{32,72}$/.test(password));
  const bcrypt = prefix ? ['run','--rm','-i','--network','none','--pull','never','--read-only',
    '--cap-drop','ALL','--security-opt','no-new-privileges','--entrypoint','node',qa.backendImage]
    : ['exec','-i',qa.backend.Id,'node'];
  const hash = qa.docker([...bcrypt,'-e',
    "process.stdout.write(require('bcryptjs').hashSync(require('node:fs').readFileSync(0,'utf8'),12))"],password);
  assert.ok(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(hash));
  assertProtectedLock(repository);
  // Only constants, the checked cluster identifier, a bounded count and a bcrypt
  // digest enter SQL. No caller-supplied fixture text or credential enters argv.
  qa.sql(`BEGIN;
    SET LOCAL search_path=pg_catalog,public;
    SET LOCAL lock_timeout='2s';
    ${prefix ? prefixCheck : ''}
    LOCK TABLE users,departments,crm_customers,phone_numbers,project_addresses,products,
      sales_contracts,deployment_operations IN SHARE ROW EXCLUSIVE MODE;
    DO $$ BEGIN
      IF current_database()<>'${erpQaDatabase}' OR pg_is_in_recovery()
         OR (pg_control_system()).system_identifier::text<>'${system}'
         OR EXISTS(SELECT FROM users) OR EXISTS(SELECT FROM departments)
         OR EXISTS(SELECT FROM crm_customers) OR EXISTS(SELECT FROM products)
         OR EXISTS(SELECT FROM phone_numbers) OR EXISTS(SELECT FROM project_addresses)
         OR EXISTS(SELECT FROM sales_contracts) OR EXISTS(SELECT FROM deployment_operations)
      THEN RAISE EXCEPTION 'ERP_EDGE_EMPTY_SYNTHETIC_DATABASE_REQUIRED'; END IF;
    END $$;
    INSERT INTO departments(id,name,"namePersian","updatedAt")
      VALUES ('erp_road_fixture_department','Road QA','فروش آزمون',now());
    INSERT INTO users(id,email,username,password,"firstName","lastName",role,"departmentId","updatedAt")
      VALUES ('${erpQaActor}','road-native@qa.invalid','road-native','${hash}','Road','QA','ADMIN','erp_road_fixture_department',now());
    INSERT INTO crm_customers(id,"firstName","lastName","updatedAt","ownerUserId","createdBy","updatedBy")
      VALUES ('${erpQaCustomer}','Road','QA Customer',now(),'${erpQaActor}','${erpQaActor}','${erpQaActor}');
    INSERT INTO phone_numbers(id,"customerId",number,type,"isPrimary","updatedAt")
      VALUES ('erp_road_fixture_phone','${erpQaCustomer}','${erpQaPhone}','mobile',true,now());
    INSERT INTO project_addresses(id,"customerId",address,"updatedAt")
      VALUES ('erp_road_fixture_project','${erpQaCustomer}','نشانی آزمون',now());
    INSERT INTO products(id,code,name,"namePersian","cuttingDimensionCode","cuttingDimensionName",
      "cuttingDimensionNamePersian","stoneTypeCode","stoneTypeName","stoneTypeNamePersian","widthCode",
      "widthValue","widthName","thicknessCode","thicknessValue","thicknessName","mineCode","mineName",
      "mineNamePersian","finishCode","finishName","finishNamePersian","colorCode","colorName","colorNamePersian",
      "qualityCode","qualityName","qualityNamePersian",images,"updatedAt")
      SELECT 'erp_road_fixture_product_'||i,'road-qa-'||i,'Road QA','سنگ آزمون','qa','qa','آزمون',
        'qa','qa','آزمون','qa',40,'qa','qa',2,'qa','qa','qa','آزمون','qa','qa','آزمون',
        'qa','qa','آزمون','qa','qa','آزمون',ARRAY[]::text[],now()
      FROM generate_series(0,${products.size-1}) AS i;
    COMMIT;`);
  assertProtectedLock(repository);
  const after = prefix ? observeQaSeedPrefix(repository,envFile,true)
    : observeQaErpRuntime(repository,envFile,{syntheticFixture:true});
  assert.equal(after.postgres.Id,qa.postgres.Id);
  if (prefix) assert.equal(after.backendImage,qa.backendImage);
  else assert.equal(after.backend.Id,qa.backend.Id);
  assert.equal(after.identity.systemIdentifier,system);
  console.log('ERP_EDGE_SYNTHETIC_INPUTS_READY');
}

try {
  const prefix = process.argv[2]==='--before-protected-migrations';
  seed(prefix,...process.argv.slice(prefix?3:2));
}
catch { console.error('ERP_EDGE_SYNTHETIC_INPUTS_UNPROVEN'); process.exitCode=1; }
