import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const directory = new URL('../docs/adr/', import.meta.url);
const index = new URL('README.md', directory);
const decisions = readdirSync(directory).filter(name => name.endsWith('.md') && name !== 'README.md').sort();
const current = [];
const historical = [];
const counts = new Map();
// Earlier records share numbers. Preserve their existing links without accepting new collisions.
const shared = new Set('0029 0033 0036 0037 0038 0041 0044 0045 0046 0054 0057 0059 0060 0061 0062 0099 0100 0111 0112 0123 0124 0127 0128 0131 0145 0146 0154'.split(' '));

for (const name of decisions) {
  if (!/^\d{4}-[a-z0-9-]+\.md$/.test(name)) throw new Error('Invalid ADR filename: ' + name);
  const number = name.slice(0, 4);
  const count = (counts.get(number) ?? 0) + 1;
  // Both accounting records predate ADR-0159. Only this historical pair may share 0147.
  const existingAccountingPair = name === '0147-review-customer-receipt-cancellation.md'
    && decisions.includes('0147-allocate-project-returns-by-healthy-receipt-quantity.md');
  const limit = number === '0146' ? 3 : shared.has(number) || existingAccountingPair ? 2 : 1;
  if (count > limit) throw new Error('Duplicate ADR number: ' + number);
  counts.set(number, count);
  const body = readFileSync(new URL(name, directory), 'utf8');
  const retired = /^(?:status:\s*)?superseded by ADR-\d{4}/im.test(body);
  const title = body.match(/^# (.+)/m)?.[1].trim() || name.slice(5, -3);
  (retired ? historical : current).push('- [' + number + ' · ' + title + '](' + name + ')');
}

const content = [
  '# Decision index', '',
  'Start with the [topic guides](../domain/README.md) for current behavior. A later decision can amend only part of an earlier one. Use the complete filename when citing a decision, since historical numbers overlap. Retired entries stay at their original URLs for audit history.', '',
  'For a new decision use the next unused four-digit number above the current maximum. Mark fully replaced records with a standalone `Status: superseded by ADR-NNNN` line and link the exact replacement in the text. Run `node scripts/decision-index.mjs --write` after adding or retiring a record.', '',
  '## Current decisions and partial amendments', '', ...current, '',
  '## Historical decisions', '', ...historical, '',
].join('\n');
if (process.argv.includes('--write')) writeFileSync(index, content);
else if (readFileSync(index, 'utf8').replaceAll('\r\n', '\n') !== content) {
  throw new Error('Stale ADR index. Run node scripts/decision-index.mjs --write');
}
console.log(current.length + ' current records, ' + historical.length + ' historical records');
