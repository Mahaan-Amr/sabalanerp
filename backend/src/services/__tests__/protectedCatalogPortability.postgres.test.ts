import assert from 'node:assert/strict';
import test from 'node:test';
import { PrismaClient, type Prisma } from '@prisma/client';
import { catalogProjection } from '../protectedBridgeMigrations';
import { catalogHash, legacyRestoredCatalogHash, logicalCatalogHash, physicalColumnMap, protectedDormantRoles } from '../protectedCatalogPortability';
import { applyProtectedDatabaseRoles, captureProtectedDatabaseRoles } from '../protectedDatabaseRoleRecovery';

const databaseUrl = process.env.PROTECTED_CATALOG_TEST_DATABASE_URL;
const stagedUrl = process.env.PROTECTED_CATALOG_TEST_STAGE_DATABASE_URL;

test('native PostgreSQL preserves a portable catalog across invisible dropped-column slots', { skip: !databaseUrl }, async () => {
  const url = new URL(databaseUrl!);
  assert.match(url.pathname, /^\/sabalanerp_catalog_probe_[a-f0-9]{12}$/);
  const database = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const scope = {
    tables: ['catalog_probe_child', 'catalog_probe_parent'],
    functions: ['catalog_probe_trigger'],
  };
  const rollback = new Error('rollback synthetic catalog proof');
  const observe = async (tx: Prisma.TransactionClient) => {
    const projection = await catalogProjection(tx, scope);
    const grants = await tx.$queryRaw<Array<{ grantee: string; privilege: string }>>`
      SELECT CASE WHEN acl.grantee=0 THEN '' ELSE pg_get_userbyid(acl.grantee) END AS grantee,
        acl.privilege_type AS privilege
      FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) acl
      WHERE c.oid='public.catalog_probe_child'::regclass ORDER BY grantee, privilege`;
    return { ...projection, grants };
  };
  try {
    await assert.rejects(database.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('search_path','public',true)`;
      await tx.$executeRaw`CREATE TABLE public.catalog_probe_parent(id integer PRIMARY KEY)`;
      await tx.$executeRaw`CREATE FUNCTION public.catalog_probe_trigger() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN RETURN NEW; END $$`;
      await tx.$executeRaw`CREATE TABLE public.catalog_probe_child(id integer PRIMARY KEY, retired integer, parent integer
        REFERENCES public.catalog_probe_parent(id))`;
      await tx.$executeRaw`ALTER TABLE public.catalog_probe_child DROP COLUMN retired`;
      await tx.$executeRaw`CREATE TRIGGER catalog_probe_trigger BEFORE UPDATE OF parent ON public.catalog_probe_child
        FOR EACH ROW EXECUTE FUNCTION public.catalog_probe_trigger()`;
      const source = await observe(tx);
      await tx.$executeRaw`DROP TABLE public.catalog_probe_child`;
      await tx.$executeRaw`CREATE TABLE public.catalog_probe_child(id integer PRIMARY KEY, parent integer
        REFERENCES public.catalog_probe_parent(id))`;
      await tx.$executeRaw`CREATE TRIGGER catalog_probe_trigger BEFORE UPDATE OF parent ON public.catalog_probe_child
        FOR EACH ROW EXECUTE FUNCTION public.catalog_probe_trigger()`;
      const restored = await observe(tx);
      const sourceHash = catalogHash(source), originalPositions = physicalColumnMap(source);
      assert.notEqual(catalogHash(restored), sourceHash);
      assert.equal(legacyRestoredCatalogHash(restored, originalPositions), sourceHash);
      assert.equal(logicalCatalogHash(source), logicalCatalogHash(restored));
      await tx.$executeRaw`GRANT SELECT ON public.catalog_probe_child TO PUBLIC`;
      assert.notEqual(legacyRestoredCatalogHash(await observe(tx), originalPositions), sourceHash);
      await tx.$executeRaw`REVOKE SELECT ON public.catalog_probe_child FROM PUBLIC`;
      await tx.$executeRaw`ALTER TABLE public.catalog_probe_child DISABLE TRIGGER catalog_probe_trigger`;
      assert.notEqual(legacyRestoredCatalogHash(await observe(tx), originalPositions), sourceHash);
      await tx.$executeRaw`ALTER TABLE public.catalog_probe_child ENABLE TRIGGER catalog_probe_trigger`;
      await tx.$executeRaw`ALTER TABLE public.catalog_probe_child OWNER TO pg_read_all_data`;
      assert.notEqual(legacyRestoredCatalogHash(await observe(tx), originalPositions), sourceHash);
      throw rollback;
    }, { timeout: 30000 }), (error: unknown) => error === rollback);
  } finally { await database.$disconnect(); }
});

test('a detached stage receives only validated dormant grants and keeps the login-mode boundary', { skip: !databaseUrl || !stagedUrl }, async () => {
  const sourceUrl = new URL(databaseUrl!), targetUrl = new URL(stagedUrl!);
  assert.match(sourceUrl.pathname, /^\/sabalanerp_catalog_probe_[a-f0-9]{12}$/);
  assert.match(targetUrl.pathname, /^\/sabalan_checkpoint_verify_[a-f0-9]{12}$/);
  assert.equal(sourceUrl.host, targetUrl.host);
  const source = new PrismaClient({ datasources: { db: { url: sourceUrl.toString() } } });
  const target = new PrismaClient({ datasources: { db: { url: targetUrl.toString() } } });
  const sourceDatabase = sourceUrl.pathname.slice(1);
  const projectGrant = () => target.$queryRaw<Array<{ allowed: boolean }>>`
    SELECT has_table_privilege('sabalan_application_runtime','public.catalog_acl_probe','SELECT') AS allowed`;
  try {
    await source.$executeRaw`CREATE TABLE public.catalog_acl_probe(id integer PRIMARY KEY)`;
    await source.$executeRaw`GRANT SELECT ON public.catalog_acl_probe TO sabalan_application_runtime`;
    await target.$executeRaw`CREATE TABLE public.catalog_acl_probe(id integer PRIMARY KEY)`;
    assert.equal((await projectGrant())[0].allowed, false);
    await assert.rejects(captureProtectedDatabaseRoles(sourceUrl.toString(), protectedDormantRoles, async () => {}),
      /unsupported attributes/);
    const snapshot = await captureProtectedDatabaseRoles(sourceUrl.toString(), protectedDormantRoles, async snapshotId => {
      assert.match(snapshotId, /^[A-Fa-f0-9-]+$/);
    }, 'dormant');
    await applyProtectedDatabaseRoles(targetUrl.toString(), protectedDormantRoles, snapshot, sourceDatabase, 'dormant');
    assert.equal((await projectGrant())[0].allowed, true);
    snapshot.objects.find(object => object.name === 'catalog_acl_probe')!.grants.push({
      grantee: 'pg_read_all_data', privilege: 'UPDATE', grantable: false, grantor: snapshot.control,
    });
    await assert.rejects(applyProtectedDatabaseRoles(targetUrl.toString(), protectedDormantRoles, snapshot, sourceDatabase, 'dormant'),
      /outside the protected role contract/);
    assert.equal((await projectGrant())[0].allowed, true);
  } finally {
    await source.$disconnect();
    await target.$disconnect();
  }
});
