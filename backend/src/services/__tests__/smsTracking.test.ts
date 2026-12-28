import test from 'node:test';
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { isFreshSmsWork } from '../smsTracking';

test('activation excludes old and boundary work, and missing activation cannot enable sending', async () => {
  const db = (activation: Date | null) => ({
    smsTrackingActivation: { findUnique: async () => activation && { effectiveAt: activation } },
  }) as unknown as PrismaClient;
  assert.equal(await isFreshSmsWork(db(null), new Date(101)), false);
  for (const t of [0, 100, 101]) {
    assert.equal(await isFreshSmsWork(db(new Date(100)), new Date(t)), t === 101);
  }
});
