import { contractPurchaseSources, inquiryOwner, prepareInquiryLine } from './contractEntry';
import { assertCapability, canReadDocument, type Access, type Actor } from './access';
import { createDocument, createDocuments, updateDocument, type Tx } from './repository';
import { PurchasingError, required, text, type JsonObject } from './domain';

/** One visible RFQ case, independently actionable stable lines. The owning
 * command transaction makes creation/replay atomic without blocking ready lines. */
export async function startInquiryCase(tx: Tx, actor: Actor, access: Access, input: JsonObject) {
  assertCapability(access.requester);
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 100) {
    throw new PurchasingError('INQUIRY_LINES_REQUIRED', 'یک یا چند قلم موردنیاز را انتخاب کنید.', 400, 'lines');
  }
  const reason = input.reason === 'stock' ? 'stock' : input.reason === 'prospect' ? 'prospect' : input.reason==='market'?'market':'contract';
  const contractId = reason === 'contract' ? required(input.contractId, 'contractId', 'قرارداد') : null;
  const ownerId = required(input.ownerId, 'ownerId', 'مسئول پیگیری خرید');
  const owner = await inquiryOwner(tx, actor, access, ownerId);
  const rowIds = contractId ? input.lines.map(line => required(line.rowId, 'rowId', 'ردیف قرارداد')) : [];
  if (new Set(rowIds).size !== rowIds.length) {
    throw new PurchasingError('DUPLICATE_ROW', 'هر ردیف قرارداد را فقط یک بار انتخاب کنید.');
  }
  const sources = contractId ? await contractPurchaseSources(tx, access, contractId, rowIds) : null;
  if (sources && new Set(sources.map(source => source.itemId)).size !== sources.length) {
    throw new PurchasingError('DUPLICATE_ROW', 'هر ردیف قرارداد را فقط یک بار انتخاب کنید.');
  }
  const group = await createDocument(tx, actor.id, 'INQUIRY_CASE', {
    reason, titleIsCustom:Boolean(text(input.title)), title: text(input.title) || (reason === 'contract' ? 'تأمین اقلام قرارداد' : reason === 'stock' ? 'تأمین نیاز انبار' : reason==='market'?'استعلام مستقل قیمت':'استعلام پیش از قرارداد'),
    lineIds: [], notes: text(input.notes),
  }, { ownerId, contractId });
  assertCapability(await canReadDocument(tx, access, group));
  const prepared: Awaited<ReturnType<typeof prepareInquiryLine>>[] = [];
  let contractNumber: string | null = null, customerId: string | null = null;
  for (const [index, line] of input.lines.entries()) {
    const child = await prepareInquiryLine(tx, actor, access, {
      ...line, reason, contractId, ownerId, groupId: group.id,
    }, { owner, group, source: sources?.[index] });
    prepared.push(child);
    contractNumber = child.data.contractNumber || contractNumber;
    customerId = child.refs.customerId || customerId;
  }
  const lines = await createDocuments(tx, actor.id, 'INQUIRY', prepared);
  const doc = await updateDocument(tx, actor.id, group, 'INQUIRY_LINES_CREATED',
    { ...group.data, contractNumber, lineIds: lines.map(line => line.id) }, group.version, { customerId });
  return { doc, lines };
}
