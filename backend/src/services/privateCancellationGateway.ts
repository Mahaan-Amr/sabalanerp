import http from 'node:http';
import { assertPrivateRuntimeOwner } from './privateRuntimeOwner';
import type { Gateway } from './contractCancellationNotice';

// The isolated listener emits one canonical JSON receipt. Reject ambiguous
// encodings (including duplicate keys) and never follow a redirect or retry.
async function readReceipt(response: http.IncomingMessage) {
  let raw = '';
  for await (const chunk of response) {
    if (raw.length + chunk.length > 1024) throw Error('PRIVATE_RECEIPT_TOO_LARGE');
    raw += chunk.toString('latin1');
  }
  const match = /^\{"status":1,"data":\{"messageId":([1-9][0-9]{8})\}\}$/.exec(raw);
  if (!response.complete || response.statusCode !== 200 || response.headers['content-type'] !== 'application/json' || !match) {
    throw Error('PRIVATE_RECEIPT_UNPROVEN');
  }
  return Number(match[1]);
}

export const privateCancellationGateway: Gateway = {
  async sendContractCancellationMessage({ phoneNumber, contractNumber }) {
    assertPrivateRuntimeOwner('jobs');
    if (phoneNumber !== '09000000002' || typeof contractNumber !== 'string' || !/^[1-9][0-9]{5,15}$/.test(contractNumber)) {
      throw Error('PRIVATE_CANCELLATION_FIXTURE_REQUIRED');
    }
    const body = JSON.stringify({ mobile: phoneNumber, templateId: 774074,
      parameters: [{ name: 'ContractNumber', value: contractNumber }] });
    // The delivery transaction records any rejection as UNKNOWN.
    let deadline: NodeJS.Timeout | undefined;
    const messageId = await new Promise<number>((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1', port: 9, path: '/send/verify', method: 'POST',
        agent: false, maxHeaderSize: 4096,
        headers: { 'content-type': 'application/json', 'x-api-key': 'qa-private-local-only' },
      }, response => readReceipt(response).then(resolve, reject));
      request.once('error', reject);
      deadline = setTimeout(() => {
        reject(Error('PRIVATE_RECEIPT_TIMEOUT'));
        request.destroy();
      }, 3000);
      request.end(body);
    }).finally(() => clearTimeout(deadline));
    return { success: true, messageId };
  },
};
