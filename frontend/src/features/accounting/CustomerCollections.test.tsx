import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import assert from 'node:assert/strict';
import CustomerCollections from './CustomerCollections';
import type { CustomerAccount } from './customerAccountModel';

test('a viewer sees Tehran due dates, overdue debts, unpaid bounced amounts and the current reminder', () => {
  const account = { profile: { id: 'profile' }, capabilities: { canManageAccount: false },
    openItems: [
      { id: 'one', kind: 'RECEIVABLE', description: 'Today', dueAt: '2026-12-14T21:00:00Z', remainingRials: '51' },
      { id: 'two', kind: 'RECEIVABLE', description: 'Past', dueAt: '2026-12-14', remainingRials: '45' },
      { id: 'three', kind: 'CREDIT', description: 'Credit', dueAt: '2026-12-14', remainingRials: '80' },
    ], treasuryChecks: [
      { id: 'partial', serialNumber: 'B52', direction: 'INBOUND', status: 'PARTIAL_SETTLED', unpaidRials: '20', clearedRials: '30', amountRials: '50', dueAt: '2026-12-12' },
      { id: 'legacy', serialNumber: 'C80', direction: 'INBOUND', status: 'BOUNCED', unpaidRials: '0', amountRials: '90', dueAt: '2026-12-12' },
      { id: 'check', serialNumber: 'A47', direction: 'RECEIVABLE', status: 'BOUNCED', unpaidRials: '37', amountRials: '75', dueAt: '2026-12-12' },
    ], collections: [{ id: 'event', createdAt: '2026-12-12', ownerName: 'Owner', note: 'Called', promiseDate: '2026-12-14', amountRials: '42', reminderDate: '2026-12-15' }],
  } as unknown as CustomerAccount;
  const html = renderToStaticMarkup(<CustomerCollections account={account} today="2026-12-15" save={async () => {}} />);
  for (const label of ['۱۴۰۵/۰۹/۲۱', 'Today', 'سررسید امروز', 'Past', 'معوق', 'A47', '۳٫۷ تومان', 'B52', '۲ تومان', 'C80', '۹ تومان', 'Owner', 'Called', 'موعد وعده گذشته', '۴٫۲ تومان', 'یادآوری امروز']) assert.ok(html.includes(label), label);
  assert.doesNotMatch(html, /Credit|۷٫۵ تومان|>۵ تومان|ریال|ثبت پیگیری/);
});
test('an editor can schedule the next action after closure without reactivating old reminders', () => {
  const account = { profile: { id: 'profile' }, capabilities: { canManageAccount: true }, openItems: [], treasuryChecks: [],
    collections: [{ id: 'closed', createdAt: '2026-12-13', note: 'Closed', reminderDate: null },
      { id: 'event', createdAt: '2026-12-12', ownerName: 'Owner', note: 'Called', promiseDate: '2026-12-14', amountRials: '42', reminderDate: '2026-12-15' }],
  } as unknown as CustomerAccount;
  const html = renderToStaticMarkup(<CustomerCollections account={account} today="2026-12-15" save={async () => {}} />);
  assert.match(html, /ثبت پیگیری/);
  assert.match(html, /پیگیری پایان یافته/);
  assert.doesNotMatch(html, /موعد وعده گذشته|یادآوری امروز/);
});
