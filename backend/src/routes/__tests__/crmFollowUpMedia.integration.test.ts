import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import express from 'express';
import { createAuthoritativeSession, SESSION_COOKIE } from '../../services/identitySessionService';

test('ordinary CRM quick follow-ups bind private evidence and enforce the report boundary on every read', async () => {
  const url = new URL(process.env.CONTRACT_RECOVERY_TEST_DATABASE_URL || '');
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '55432'
    && url.pathname === '/sabalanerp' && /^(?:crm_media|qa_crm)_[a-z0-9_]+$/.test(url.searchParams.get('schema') || ''),
  'An isolated CRM schema in the existing local Docker database is required');
  process.env.DATABASE_URL = url.toString();
  process.env.JWT_SECRET ||= 'crm-follow-up-media-test-only';
  const storage = await mkdtemp(path.join(tmpdir(), 'crm-follow-up-media-'));
  process.env.SUPPORT_TICKET_STORAGE_DIR = storage;
  const { default: router } = await import('../crm');
  const { disconnectDatabase } = await import('../../lib/prisma');
  const db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const app = express();
  app.use('/api/crm', express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/api/crm`;
  const createActor = async (role: 'ADMIN' | 'USER' = 'USER') => {
    const id = randomUUID();
    await db.user.create({ data: {
      id, username: id, email: `${id}@example.invalid`, password: 'fixture',
      firstName: 'CRM', lastName: 'Fixture', role,
    } });
    await db.workspacePermission.create({ data: { userId: id, workspace: 'crm', permissionLevel: 'edit' } });
    await db.featurePermission.createMany({ data: [
      { userId: id, workspace: 'crm', feature: 'crm_customers_create', permissionLevel: 'edit' },
      { userId: id, workspace: 'crm', feature: 'crm_follow_ups_view', permissionLevel: 'view' },
      { userId: id, workspace: 'crm', feature: 'crm_follow_ups_create', permissionLevel: 'edit' },
      { userId: id, workspace: 'crm', feature: 'crm_potential_projects_view', permissionLevel: 'view' },
    ] });
    const { token } = await createAuthoritativeSession(db, id, {});
    return { id, cookie: `${SESSION_COOKIE}=${token}` };
  };
  const send = (resource: string, method: string, cookie: string, body: unknown) =>
    fetch(base + resource, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII=', 'base64');
  const stage = (cookie: string, bytes: Uint8Array = png) => {
    const body = new FormData();
    body.append('file', new Blob([Uint8Array.from(bytes)], { type: 'image/png' }), 'project.png');
    return fetch(base + '/follow-ups/attachments/stage', { method: 'POST', headers: { cookie }, body });
  };
  const read = (resource: string, cookie?: string, range?: string) =>
    fetch(base + resource, { headers: { ...(cookie ? { cookie } : {}), ...(range ? { range } : {}) } });

  try {
    const author = await createActor();
    const outsider = await createActor();
    const admin = await createActor('ADMIN');
    const createContact = async (cookie: string, name: string) => {
      const phone = `09${String(randomInt(0, 1_000_000_000)).padStart(9, '0')}`;
      const response = await send('/prospective-contacts', 'POST', cookie, { name, phone });
      assert.equal(response.status, 201);
      const { data: { id } } = await response.json() as { data: { id: string } };
      // Prisma-generated isolated schemas have no customer-card trigger.
      if (!await db.crmCustomerCard.findUnique({ where: { customerId: id } })) {
        await db.crmCustomerCard.create({ data: { customerId: id } });
      }
      return id;
    };
    const contactId = await createContact(author.cookie, 'آوا رضایی');
    const otherContactId = await createContact(outsider.cookie, 'سارا رضایی');
    const quick = {
      mode: 'quick', customerId: contactId, communicationType: 'تماس تلفنی',
      summary: 'بازدید چهارشنبه هماهنگ شد.', hasNextAction: false,
    };
    const started = Date.now();
    const baseReport = await send('/follow-ups', 'POST', author.cookie, quick);
    assert.equal(baseReport.status, 201);
    const { data: general } = await baseReport.json() as { data: { workType: string | null; happenedAt: string } };
    assert.equal(general.workType, null);
    assert.ok(Date.parse(general.happenedAt) >= started);
    const fullReport = await send('/follow-ups', 'POST', author.cookie, {
      customerId: contactId, communicationType: 'تماس تلفنی', summary: 'گفت‌وگو با مشتری',
      workType: 'فروش همکاری', outcome: 'پیشنهاد ارسال شد', happenedAt: '2026-12-01T10:00:00.000Z', hasNextAction: false,
    });
    assert.equal(fullReport.status, 201);
    assert.equal((await send('/follow-ups', 'POST', author.cookie, { ...quick, summary: '  ' })).status, 400);
    assert.equal((await send('/follow-ups', 'POST', author.cookie, {
      ...quick, hasNextAction: true, nextAction: { instructions: 'تماس بگیرم', dueAt: 'invalid' },
    })).status, 400);

    assert.equal((await stage(author.cookie, new TextEncoder().encode('<html>wrong format</html>'))).status, 400);
    const maxAttachmentBytes = 50 * 1024 * 1024;
    const paddedPng = Buffer.alloc(maxAttachmentBytes + 1);
    png.copy(paddedPng);
    assert.equal((await stage(author.cookie, paddedPng)).status, 413);
    const maximumStage = await stage(author.cookie, paddedPng.subarray(0, maxAttachmentBytes));
    assert.equal(maximumStage.status, 201);
    const { data: { token: maximumToken } } = await maximumStage.json() as { data: { token: string } };
    const maximumReport = await send('/follow-ups', 'POST', author.cookie, { ...quick, attachmentTokens: [maximumToken] });
    assert.equal(maximumReport.status, 201);
    const { data: maximumResult } = await maximumReport.json() as { data: { attachments: Array<{ size: number }> } };
    assert.equal(maximumResult.attachments[0].size, maxAttachmentBytes);

    const discardedStage = await stage(author.cookie);
    assert.equal(discardedStage.status, 201);
    const { data: { token: discardedToken } } = await discardedStage.json() as { data: { token: string } };
    const discard = (cookie: string) => send('/follow-ups/attachments/discard', 'POST', cookie, { token: discardedToken });
    assert.equal((await discard(outsider.cookie)).status, 400);
    assert.equal((await discard(author.cookie)).status, 204);
    assert.equal((await send('/follow-ups', 'POST', author.cookie, { ...quick, attachmentTokens: [discardedToken] })).status, 400);
    const staging = await stage(author.cookie);
    assert.equal(staging.status, 201);
    const { data: { token } } = await staging.json() as { data: { token: string } };
    assert.equal((await send('/follow-ups', 'POST', outsider.cookie, {
      ...quick, customerId: otherContactId, attachmentTokens: [token],
    })).status, 400);

    const project = await db.crmPotentialProject.create({ data: {
      customerId: contactId, responsibleSellerId: author.id, title: 'پروژه آزمایشی', workType: 'استعلام قیمت',
    } });
    const created = await send('/follow-ups', 'POST', author.cookie, {
      ...quick, potentialProjectId: project.id, workType: 'فروش همکاری', attachmentTokens: [token],
      hasNextAction: true, nextAction: { instructions: 'ارسال اندازه‌ها', dueAt: '2027-01-02T03:04:00.000Z' },
    });
    assert.equal(created.status, 201);
    const { data: report } = await created.json() as { data: {
      id: string; workType: string; nextAction: { title: string; dueAt: string }; attachments: Array<{ id: string }>;
    } };
    assert.equal(report.workType, 'استعلام قیمت');
    assert.equal(report.nextAction.title, 'ارسال اندازه‌ها');
    assert.equal(report.nextAction.dueAt, '2027-01-02T03:04:00.000Z');
    assert.deepEqual(report.attachments, [{ id: report.attachments[0].id, name: 'project.png', mimeType: 'image/png',
      size: png.length, kind: 'IMAGE', withdrawnAt: null }]);
    await assert.rejects(db.crmFollowUpAttachment.update({
      where: { id: report.attachments[0].id }, data: { name: 'replaced.png' },
    }), /CRM follow-up attachments can only be withdrawn once/);
    const listing = await read(`/follow-ups?customerId=${contactId}`, author.cookie);
    assert.equal(listing.status, 200);
    const { data: history } = await listing.json() as { data: typeof report[] };
    assert.deepEqual(history.find(item => item.id === report.id)?.attachments, report.attachments);
    assert.equal((await send('/follow-ups', 'POST', author.cookie, { ...quick, attachmentTokens: [token] })).status, 400);

    const media = `/follow-ups/${report.id}/attachments/${report.attachments[0].id}`;
    assert.equal((await read(media)).status, 401);
    assert.equal((await read(media, outsider.cookie)).status, 404);
    const partial = await read(media, author.cookie, 'bytes=0-7');
    assert.equal(partial.status, 206);
    assert.match(partial.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), png.subarray(0, 8));
    const reassign = (sellerId: string) => send(`/potential-projects/${project.id}/reassign`, 'PUT', admin.cookie, {
      responsibleSellerId: sellerId, reason: 'پیگیری پروژه',
    });
    assert.equal((await reassign(outsider.id)).status, 200);
    assert.equal((await read(media, author.cookie)).status, 404);
    const assigned = await read(media, outsider.cookie);
    assert.equal(assigned.status, 200);
    assert.deepEqual(Buffer.from(await assigned.arrayBuffer()), png);
    assert.equal((await reassign(author.id)).status, 200);

    assert.equal((await send(media + '/withdraw', 'POST', author.cookie, { reason: 'فایل اشتباه' })).status, 403);
    assert.equal((await send(media + '/withdraw', 'POST', admin.cookie, { reason: ' ' })).status, 400);
    assert.equal((await send(media + '/withdraw', 'POST', admin.cookie, { reason: 'فایل اشتباه' })).status, 200);
    await assert.rejects(db.crmFollowUpAttachment.update({
      where: { id: report.attachments[0].id }, data: { withdrawalReason: 'تغییر دلیل ثبت‌شده' },
    }), /CRM follow-up attachments can only be withdrawn once/);
    assert.equal((await read(media, admin.cookie, 'bytes=0-7')).status, 404);
    const after = await read(`/follow-ups?customerId=${contactId}`, author.cookie);
    const { data } = await after.json() as { data: Array<{ id: string; attachments: Array<{ withdrawnAt: string | null }> }> };
    assert.ok(data.find(item => item.id === report.id)?.attachments[0].withdrawnAt);
    const projectHistory = await read(`/potential-projects/${project.id}`, author.cookie);
    assert.equal(projectHistory.status, 200);
    const { data: { timeline } } = await projectHistory.json() as { data: { timeline: Array<{
      eventType: string; actor: { id: string }; description: string;
    }> } };
    const audit = timeline.filter(event => event.eventType === 'follow_up_attachment_withdrawn');
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actor.id, admin.id);
    assert.equal(audit[0].description, 'فایل اشتباه');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    try { await Promise.all([db.$disconnect(), disconnectDatabase()]); }
    finally { await rm(storage, { recursive: true, force: true }); }
  }
});
