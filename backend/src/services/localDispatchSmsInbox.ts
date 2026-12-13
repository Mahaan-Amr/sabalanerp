import { randomUUID } from 'node:crypto';

const messages = new Map<string, {
  id: string;
  kind: 'DRIVER' | 'BUYER' | 'DELIVERY_RECEIPT';
  reference: string;
  recipient: string;
  code: string;
  buyerPath?: string;
  receivedAt: number;
  expiresAt: number;
}>();

export function localDispatchSmsInboxEnabled(env = process.env) {
  return env.NODE_ENV === 'development' && env.COMPOSE_PROJECT_NAME === 'sabalanerp-local' &&
    env.SMS_IR_ENVIRONMENT === 'sandbox' && env.LOCAL_DISPATCH_SMS_INBOX === '1';
}

function prune(now: number) {
  for (const [key, message] of messages) {
    if (message.expiresAt <= now) messages.delete(key);
  }
}

export function captureLocalDispatchSms(input: {
  kind: 'DRIVER' | 'BUYER' | 'DELIVERY_RECEIPT';
  reference: string;
  phoneNumber: string;
  code: string;
  token?: string;
  expiresAt?: Date;
}) {
  if (!localDispatchSmsInboxEnabled()) return false;
  const receivedAt = Date.now();
  prune(receivedAt);
  const key = JSON.stringify([input.kind, input.token ?? input.reference]);
  const expiresAt = input.expiresAt?.getTime() ?? receivedAt + 10 * 60_000;
  messages.delete(key);
  if (expiresAt <= receivedAt) return true;
  messages.set(key, {
    id: randomUUID(), kind: input.kind, reference: input.reference,
    recipient: `${input.phoneNumber.slice(0, 4)}••••${input.phoneNumber.slice(-2)}`,
    code: input.code, buyerPath: input.token ? `/f/${encodeURIComponent(input.token)}` : undefined,
    receivedAt, expiresAt,
  });
  const oldestKey = messages.keys().next().value;
  if (messages.size > 100 && oldestKey !== undefined) messages.delete(oldestKey);
  return true;
}

export function listLocalDispatchSms() {
  if (!localDispatchSmsInboxEnabled()) return [];
  prune(Date.now());
  return [...messages.values()].reverse();
}
