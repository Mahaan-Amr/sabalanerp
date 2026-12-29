import assert from 'node:assert/strict';
import {
  notificationEventDefinition,
  materializeNotificationEvent,
  registeredNotificationEventTypes,
  renderNotificationPolicy,
  privacySafeWebPushPayload,
  validateNotificationPolicyDraft,
} from '../notificationPolicy';
import { publishNotificationEvent } from '../notificationService';

const newBrowser = notificationEventDefinition('NEW_BROWSER_LOGIN');
assert.equal(newBrowser.mandatory, true);
assert.deepEqual(newBrowser.allowedRecipientResolvers, ['DIRECT_USER']);

const purchasingUpdated = notificationEventDefinition('PURCHASING_UPDATED');
assert.deepEqual(purchasingUpdated.allowedChannels, ['IN_APP']);
assert.deepEqual(purchasingUpdated.allowedRecipientResolvers, ['DIRECT_USER']);
assert.deepEqual(purchasingUpdated.allowedVariables, []);

const correctionEdited = notificationEventDefinition('ACCOUNTING_CONTRACT_CORRECTION_EDITED');
assert.equal(correctionEdited.titleTemplate, 'اصلاح قرارداد ثبت شد');
assert.equal(correctionEdited.messageTemplate, 'اصلاح قرارداد {{contractNumber}} ثبت و برای بررسی حسابداری آماده شد.');
assert.deepEqual(correctionEdited.allowedRecipientResolvers, ['DIRECT_USER']);

const rendered = renderNotificationPolicy({
  definition: newBrowser,
  payload: {
    browser: 'Chrome',
    operatingSystem: 'Windows',
    ipAddress: '192.0.2.10',
  },
});
assert.equal(rendered.title, 'ورود از مرورگر جدید');
assert.equal(rendered.message, 'Chrome · Windows · 192.0.2.10');
assert.equal(rendered.priority, 'URGENT');

const declinedOffer = renderNotificationPolicy({
  definition: notificationEventDefinition('HIRING_OFFER_DECLINED'),
  payload: {
    candidateName: 'متقاضی نمونه', positionTitle: 'کارشناس مالی',
    declineCategory: 'حقوق و مزایا', decisionNote: 'مبلغ پیشنهادی مناسب نیست.',
  },
});
assert.match(declinedOffer.message, /حقوق و مزایا/);
assert.match(declinedOffer.message, /مبلغ پیشنهادی مناسب نیست/);

assert.deepEqual(
  validateNotificationPolicyDraft(newBrowser, {
    enabled: false,
    titleTemplate: 'ورود جدید',
    messageTemplate: '{{browser}}',
    priority: 'NORMAL',
    channels: ['IN_APP'],
    recipientResolvers: ['DIRECT_USER'],
  }),
  {
    valid: false,
    errors: ['اعلان الزامی را نمی‌توان غیرفعال کرد.'],
  },
);

const unsafeVariable = validateNotificationPolicyDraft(newBrowser, {
  enabled: true,
  titleTemplate: 'ورود {{sessionToken}}',
  messageTemplate: '{{browser}}',
  priority: 'URGENT',
  channels: ['IN_APP', 'REALTIME'],
  recipientResolvers: ['DIRECT_USER'],
});
assert.equal(unsafeVariable.valid, false);
assert.deepEqual(unsafeVariable.errors, ['متغیر «sessionToken» برای این رویداد مجاز نیست.']);

const materialized = materializeNotificationEvent({
  definition: newBrowser,
  actorId: 'user-actor',
  recipientIds: ['user-actor', 'user-owner', 'user-owner'],
  payload: {
    browser: 'Firefox',
    operatingSystem: 'Android',
    ipAddress: '198.51.100.8',
  },
  actionUrl: '/dashboard/personal',
});
assert.deepEqual(materialized.recipientIds, ['user-owner']);
assert.equal(materialized.title, 'ورود از مرورگر جدید');
assert.equal(materialized.actionUrl, '/dashboard/personal');
assert.throws(
  () => materializeNotificationEvent({
    definition: newBrowser,
    recipientIds: ['user-owner'],
    payload: { browser: 'Firefox', operatingSystem: 'Android', ipAddress: '198.51.100.8' },
    actionUrl: 'https://attacker.example/ticket',
  }),
  /پیوند اعلان باید داخلی باشد/,
);

assert.deepEqual(privacySafeWebPushPayload('/dashboard/support/tickets/ticket-1'), {
  title: 'سبلان ERP',
  body: 'یک اعلان جدید در سبلان دارید.',
  url: '/dashboard/support/tickets/ticket-1',
});
assert.equal(JSON.stringify(privacySafeWebPushPayload('/dashboard')).includes('ticket-1'), false);

const assertConcurrentDefaultPolicyCreation = async () => {
  let storedDefaultPolicy: Record<string, unknown> | null = null;
  const concurrentPolicyDatabase = {
    notificationPolicyVersion: {
      findFirst: async () => {
        await new Promise((resolve) => setImmediate(resolve));
        return storedDefaultPolicy;
      },
      upsert: async ({ create }: { create: Record<string, unknown> }) => {
        storedDefaultPolicy ??= { id: 'policy-1', ...create };
        return storedDefaultPolicy;
      },
    },
  } as any;

  await Promise.all(Array.from({ length: 3 }, (_, index) => publishNotificationEvent(
    concurrentPolicyDatabase,
    {
      type: 'ACCOUNTING_CONTRACT_CORRECTION_EDITED',
      deduplicationKey: `correction-edited-${index}`,
      recipientIds: [],
      payload: { contractNumber: '100333' },
    },
  )));
  const persistedPolicy = storedDefaultPolicy as Record<string, unknown> | null;
  assert.equal(persistedPolicy?.eventType, 'ACCOUNTING_CONTRACT_CORRECTION_EDITED');
  assert.equal(persistedPolicy?.version, 1);
};

assert.deepEqual(registeredNotificationEventTypes(), [
  'ACCOUNTING_CONTRACT_CORRECTION_EDITED',
  'ACCOUNTING_CORRECTION_REQUIRED',
  'ACCOUNTING_RECORD_SUBMITTED',
  'CONTRACT_MANAGER_DISPATCH_DECIDED',
  'CONTRACT_MANAGER_DISPATCH_REQUESTED',
  'CONTRACT_PAYMENT_PROMISE_DUE',
  'DEPLOYMENT_COMPLETED',
  'DEPLOYMENT_FAILED',
  'FAILED_LOGIN_ALERT',
  'HIRING_CHECKLIST_OVERDUE',
  'HIRING_INVITATION_SMS_FAILED',
  'HIRING_OFFER_ACCEPTED',
  'HIRING_OFFER_DECLINED',
  'HIRING_SHARED_WORK_AVAILABLE',
  'HR_DUTY_ASSIGNED',
  'HR_DUTY_MANAGER_ESCALATION',
  'HR_DUTY_NEAR_DUE',
  'HR_DUTY_OVERDUE',
  'HR_DUTY_REASSIGNED',
  'HR_DUTY_RESULT',
  'HR_DUTY_UNASSIGNED_TRIAGE',
  'NEW_BROWSER_LOGIN',
  'PARTNER_CUSTOMER_TRANSFER_DECIDED',
  'PARTNER_CUSTOMER_TRANSFER_REQUESTED',
  'PARTNER_INQUIRY_CANCELLED',
  'PARTNER_INQUIRY_EXPIRED',
  'PARTNER_INQUIRY_EXPIRING',
  'PARTNER_INQUIRY_PARTIAL_RESPONSE',
  'PARTNER_INQUIRY_REASSIGNED',
  'PARTNER_INQUIRY_SUBMITTED',
  'PERFORMANCE_CONSEQUENCE_REVIEW_REQUIRED',
  'PERFORMANCE_LEGAL_HOLD_NOTICE',
  'PERFORMANCE_LEGAL_HOLD_REVIEW_OVERDUE',
  'PERFORMANCE_OPERATIONAL_ALERT',
  'PERFORMANCE_PRIVACY_DEADLINE',
  'PERFORMANCE_PRIVACY_NOTICE',
  'PERFORMANCE_REMINDER',
  'PERFORMANCE_REVIEW_READY',
  'PERFORMANCE_SUBMISSION_DECIDED',
  'PERFORMANCE_SUMMARY_UPDATED',
  'PERFORMANCE_SUPERVISOR_TASK',
  'PURCHASING_UPDATED',
  'RECOVERY_BACKUP_STALE',
  'SALES_CONTRACT_READY_FOR_ACCOUNTING',
  'SMS_FAILURE',
  'SUPPORT_TICKET_ASSIGNED',
  'SUPPORT_TICKET_CREATED',
  'SUPPORT_TICKET_REPORTER_REMINDER',
  'SUPPORT_TICKET_RESPONSE',
  'SUPPORT_TICKET_SLA_BREACHED',
  'SUPPORT_TICKET_SLA_WARNING',
  'SYSTEM_RECOVERY_COMPLETED',
  'SYSTEM_RECOVERY_STARTED',
]);

void assertConcurrentDefaultPolicyCreation()
  .then(() => console.log('notification policy tests passed'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
