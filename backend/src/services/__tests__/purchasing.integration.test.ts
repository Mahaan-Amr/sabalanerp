import { purchasingTaskPage } from '../purchasing/tasks';
import { listCrossWorkspaceDuties } from '../crossWorkspaceDutyInbox';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient, Prisma } from '@prisma/client';
import { executePurchasingInTransaction as run } from '../purchasing/service';
import { purchasingWorkspace, purchasingDetail, purchasingLookups, purchasingContractPage } from '../purchasing/read';
import {purchasingCatalog,quoteMatch} from '../purchasing/catalog';
import {contractPurchaseSource} from '../purchasing/contractEntry';
import {contractSource} from '../purchasing/source';
import { accessFor, redact } from '../purchasing/access';
import { asDoc, graph, document, createDocument, hash } from '../purchasing/repository';
import { quantity, PurchasingError, receiptProgress, orderProgress, exchangeProgress } from '../purchasing/domain';
import {purchasingLedgerFixture} from './support/purchasingLedgerFixture';
import {SupplyChainAccountingError} from '../accountingSupplyChain';

// Uses only the existing sabalanerp-local database; every fixture/effect is rolled back.
const target = new URL(process.env.DATABASE_URL || 'postgresql://invalid');
assert(['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '55432'
  && ['/sabalanerp', '/sabalanerp_qa_protected_430'].includes(target.pathname),
  'Purchasing QA must target the existing sabalanerp-local PostgreSQL service on port 55432.');
const database = new PrismaClient();
const rollback = new Error('PURCHASING_TEST_ROLLBACK');
let checks = 0;
async function execute() {
  try {
    await database.$transaction(async tx => {
      const token = randomUUID(), isolated = target.pathname === '/sabalanerp_qa_protected_430';
      if (isolated) {
        await tx.user.create({ data: { email: `admin-${token}@example.invalid`, username: `admin-${token}`,
          password: 'unused-qa-password', firstName: 'QA', lastName: 'Admin', role: 'ADMIN' } });
        await tx.department.create({ data: { name: `qa-${token}`, namePersian: `آزمایش ${token}` } });
        await tx.product.create({ data: {
          code: `qa-${token}`, name: 'QA stone', namePersian: 'سنگ آزمایش',
          cuttingDimensionCode: 'QA', cuttingDimensionName: 'QA', cuttingDimensionNamePersian: 'آزمایش',
          stoneTypeCode: 'QA', stoneTypeName: 'QA', stoneTypeNamePersian: 'آزمایش',
          widthCode: 'QA', widthValue: '1', widthName: 'QA', thicknessCode: 'QA', thicknessValue: '1', thicknessName: 'QA',
          mineCode: 'QA', mineName: 'QA', mineNamePersian: 'آزمایش', finishCode: 'QA', finishName: 'QA', finishNamePersian: 'آزمایش',
          colorCode: 'QA', colorName: 'QA', colorNamePersian: 'آزمایش', qualityCode: 'QA', qualityName: 'QA', qualityNamePersian: 'آزمایش',
          images: [],
        } });
      }
      const admin = await tx.user.findFirst({ where: { role: 'ADMIN', isActive: true } });
      assert(admin, 'Existing local admin required');
      const actor = { id: admin.id, role: admin.role };
      const [product, department] = await Promise.all([tx.product.findFirst(), tx.department.findFirst()]);
      assert(product && department, 'Existing local product/department required');
      const customer = await tx.crmCustomer.create({ data: { firstName: 'آزمایش خرید', lastName: token, customerType: 'Individual', createdBy: admin.id } });
      const contact = await tx.crmContact.create({ data: { customerId: customer.id, firstName: 'نماینده آزمایش', lastName: token, isActive: true } });
      const user = await tx.user.create({ data: { email: `purchase-${token}@example.invalid`, username: `purchase-${token}`, password: 'not-a-login-password', firstName: 'آزمایش', lastName: 'فروش', role: 'SALES', isActive: true } });
      const receiver = await tx.user.create({ data: { email: `receiver-${token}@example.invalid`, username: `receiver-${token}`, password: 'not-a-login-password', firstName: 'آزمایش', lastName: 'انبار', role: 'USER', isActive: true } });
      await tx.workspacePermission.createMany({ data: [{ userId: user.id, workspace: 'sales', permissionLevel: 'view', grantedBy: admin.id }, { userId: receiver.id, workspace: 'inventory', permissionLevel: 'edit', grantedBy: admin.id }] });
      const contract = await tx.salesContract.create({ data: { contractNumber: `QA-PUR-${token}`, title: 'Purchasing rollback QA', titlePersian: 'آزمایش تراکنشی خرید', content: '', status: 'APPROVED', customerId: customer.id, departmentId: department.id, createdBy: user.id, responsibleSellerId: user.id, commercialRevision: 0 } });
      const item = await tx.contractItem.create({ data: { contractId: contract.id, productId: product.id, quantity: '40', unitPrice: '100', totalPrice: '4000', description: 'سنگ آزمایش تراکنشی' } });
      const command = async (type: string, input: Record<string, unknown>, as = actor, key = randomUUID()): Promise<any> => {
        const savepoint = `qa_${randomUUID().replace(/-/g,'')}`;
        await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
        try { const result=await run(tx,as,key,type,input);await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);return result; }
        catch(error){await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);throw error;}
      };
      // Existing pre-RFQ documents remain supported. Seed their historical state
      // explicitly; never bypass the production new-request guard through an API.
      const legacyRequest = async (input: any, as = actor): Promise<any> => {
        const source=input.contractId?await contractSource(tx,await accessFor(tx,as),input.contractId,input.itemId):null;
        return createDocument(tx,as.id,'REQUEST',{reason:input.reason,stone:source?.item.description||input.stone,unit:source?.item.unit||input.unit,quantity:input.quantity,itemId:input.itemId||null,sourceQuantity:source?.item.quantity.toFixed()||null,sourceVersion:source?.sourceVersion??null,raw:false,notes:'',legacyFixture:true},{ownerId:input.ownerId,contractId:input.contractId||null,customerId:source?.contract.customerId||null});
      };
      const expect = async (promise: Promise<unknown>, code: string) => { await assert.rejects(promise, (e: unknown) => (e instanceof PurchasingError||e instanceof SupplyChainAccountingError) && e.code === code); checks++; };
      assert.equal(quantity('۱۲۳.۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۱'), '123.000000000000000000000000000001'); checks++;
      const supplier = await command('SUPPLIER', { name: 'تأمین‌کننده آزمایش', contact: token });
      const duplicateSupplier = await command('SUPPLIER', { name: 'تأمین‌کننده آزمایش', contact: token });
      assert.equal(supplier.supplier.id, duplicateSupplier.supplier.id); checks++;
      const request = await legacyRequest( { reason: 'contract', contractId: contract.id, itemId: item.id, stone: 'سنگ', unit: 'مترمربع', quantity: '40', ownerId: admin.id }, { id: user.id, role: user.role });
      const input = { requestId: request.id, stone: 'سنگ توافقی', quantity: '40', demandQuantity: '40', unit: 'مترمربع', supplierId: supplier.supplier.id, price: '500000', route: 'warehouse' };
      await expect(command('ORDER', input), 'FINANCIAL_RECORD_REQUIRED');
      const initialFinancial=await tx.accountingFinancialRecord.create({ data: { kind: 'INVOICE_CANDIDATE', sourceKind: 'SALES_CONTRACT', sourceId: contract.id, contractId: contract.id, status: 'DRAFT', sourceSnapshot: { commercialRevision: 0 }, createdBy: admin.id } });
      const key = randomUUID(), ordered = await command('ORDER', input, actor, key), replay = await command('ORDER', input, actor, key);
      assert.deepEqual(replay, ordered); checks++;
      await tx.accountingFinancialRecord.update({where:{id:initialFinancial.id},data:{status:'VOIDED',voidedAt:new Date()}});
      const invalidated=await purchasingWorkspace(actor,'',tx) as any;
      assert.equal(invalidated.orders.find((o:any)=>o.id===ordered.id).progress.financialBlocked,true);assert.equal((await document(tx,ordered.id)).status,'OPEN');checks++;
      assert.deepEqual(await command('ORDER',input,actor,key),ordered);checks++;
      await tx.accountingFinancialRecord.create({data:{kind:'INVOICE_CANDIDATE',sourceKind:'SALES_CONTRACT',sourceId:contract.id,contractId:contract.id,status:'DRAFT',sourceSnapshot:{commercialRevision:0},createdBy:admin.id}});
      await expect(command('ORDER', { ...input, price: '600000' }, actor, key), 'IDEMPOTENCY_CONFLICT');
      await expect(command('ORDER', input), 'QUANTITY_EXCEEDED');
      await expect(command('ORDER', input, { id: user.id, role: user.role }), 'PURCHASING_PERMISSION_REQUIRED');
      const received = await command('RECEIPT', { orderId: ordered.id, quantity: '40', quality: 'partial', accepted: '15' }, { id: receiver.id, role: receiver.role });
      let receipt = await document(tx, received.id); assert.equal(receiptProgress(receipt, await graph(tx, ordered.id)).pending, '25'); checks++;
      await expect(command('RECEIPT', { orderId: ordered.id, quantity: '1', quality: 'pending' }, { id: receiver.id, role: receiver.role }), 'QUANTITY_EXCEEDED');
      await expect(command('RETURN', { receiptId: receipt.id, quantity: '25', expectedVersion: receipt.version, physicalConfirmed: true }), 'NO_REMAINING_QUANTITY');
      await command('REJECT', { receiptId: receipt.id, quantity: '25', expectedVersion: receipt.version, reason: 'سورت نامناسب' }); receipt = await document(tx, receipt.id);
      assert.equal(receipt.data.accepted, '15'); assert.equal(receiptProgress(receipt, await graph(tx, ordered.id)).pending, '0'); checks++;
      await expect(command('ACCEPT', { receiptId: receipt.id, quantity: '25', expectedVersion: receipt.version }), 'NO_REMAINING_QUANTITY');
      await expect(command('RETURN', { receiptId: receipt.id, quantity: '25', expectedVersion: receipt.version }), 'PHYSICAL_RETURN_REQUIRED');
      await command('RETURN', { receiptId: receipt.id, quantity: '25', expectedVersion: receipt.version, physicalConfirmed: true }); receipt = await document(tx, receipt.id);
      await expect(command('RETURN', { receiptId: receipt.id, quantity: '25', expectedVersion: receipt.version, physicalConfirmed: true }), 'NO_REMAINING_QUANTITY');
      const exchange = await command('EXCHANGE', { receiptId: receipt.id, quantity: '25', expectedVersion: receipt.version });
      await expect(command('EXCHANGE', { receiptId: receipt.id, quantity: '1', expectedVersion: receipt.version }), 'NO_REMAINING_QUANTITY');
      await command('RECEIPT', { orderId: ordered.id, exchangeId: exchange.id, quantity: '10', quality: 'all' }, { id: receiver.id, role: receiver.role });
      const replacementResult = await command('RECEIPT', { orderId: ordered.id, exchangeId: exchange.id, quantity: '15', quality: 'pending' }, { id: receiver.id, role: receiver.role });
      const replacement = await document(tx, replacementResult.id);
      await command('ACCEPT', { receiptId: replacement.id, quantity: '15', expectedVersion: replacement.version }, { id: receiver.id, role: receiver.role });
      const docs = await graph(tx, ordered.id), final = orderProgress(await document(tx, ordered.id), docs);
      assert.equal(final.received, '40'); assert.equal(final.accepted, '40'); assert.equal(final.toReturn, '0'); checks++;
      assert.equal(exchangeProgress(await document(tx, exchange.id), docs).accepted, '25'); checks++;
      assert.equal((await document(tx, receipt.id)).data.quantity, '40'); assert.equal((await document(tx, receipt.id)).data.accepted, '15'); checks++;
      const sellerAccess = await accessFor(tx, { id: user.id, role: user.role }), receiverAccess = await accessFor(tx, { id: receiver.id, role: receiver.role });
      const priced = await document(tx, ordered.id); for (const access of [sellerAccess, receiverAccess]) assert.equal(redact(priced, access).data.price, undefined); checks++;
      assert.equal(await tx.accountingSupplierInvoice.count({ where: { sourceId: ordered.id } }), 0); checks++;
      const physical=await tx.accountingInventoryEvent.findMany({ where: { sourceId: received.id } });
      assert.equal(physical.length,1);assert.equal(physical[0].quantity.toFixed(),'15');assert.equal(physical[0].voucherId,null);checks++;
      const protectedShares=await tx.accountingInventoryReservation.findMany({where:{identityId:physical[0].identityId,status:'ACTIVE'}});
      assert.equal(protectedShares.length,1);assert.equal(protectedShares[0].quantity.toFixed(),'15');checks++;
      assert.equal(await tx.accountingInventoryValuationLayer.count({where:{identityId:physical[0].identityId}}),0);checks++;
      // Another request for the same row cannot buy a second 40 units.
      const second = await legacyRequest( { reason: 'contract', contractId: contract.id, itemId: item.id, stone: 'سنگ', unit: 'مترمربع', quantity: '40', ownerId: admin.id });
      await expect(command('ORDER', { ...input, requestId: second.id }), 'QUANTITY_EXCEEDED');
      // Direct delivery selects a current contact of the actual customer.
      const stock = await legacyRequest( { reason: 'stock', stone: 'سنگ مستقیم', unit: 'پالت', quantity: '2', ownerId: admin.id });
      await expect(command('ORDER',{requestId:stock.id,stone:'سنگ مستقیم',unit:'پالت',quantity:'2',supplierId:supplier.supplier.id,route:'direct'}),'DIRECT_CONTRACT_REQUIRED');
      const directContractRow=await tx.contractItem.create({data:{contractId:contract.id,productId:product.id,quantity:'2',unitPrice:'1',totalPrice:'2',description:'سنگ مستقیم'}});
      const directContractNeed=await legacyRequest({reason:'contract',contractId:contract.id,itemId:directContractRow.id,quantity:'2',ownerId:admin.id});
      const direct = await command('ORDER', { requestId: directContractNeed.id, stone: 'سنگ مستقیم', unit: 'مترمربع', quantity: '2', supplierId: supplier.supplier.id, route: 'direct' });
      await expect(command('RECEIPT', { orderId: direct.id, quantity: '2', quality: 'all', customerId: customer.id, recipientId: 'contact:unrelated' }), 'RECIPIENT_REQUIRED');
      const delivered = await command('RECEIPT', { orderId: direct.id, quantity: '2', quality: 'all', customerId: customer.id, recipientId: `contact:${contact.id}` });
      assert.equal((await document(tx, delivered.id)).data.recipient.name, `نماینده آزمایش ${token}`); checks++;
      const latest = await document(tx, delivered.id);
      await expect(command('RETURN_ACCEPTED', { receiptId: latest.id, quantity: '1', expectedVersion: latest.version + 1, reason: 'عیب', physicalConfirmed: true }), 'VERSION_CONFLICT');
      const sellerView = await purchasingWorkspace({ id: user.id, role: user.role }, '', tx) as any;
      assert.equal(sellerView.orders.length, 0); assert(!JSON.stringify(sellerView).includes('500000')); assert(!sellerView.requests.some((r: any) => r.id === stock.id)); checks++;
      const warehouseView = await purchasingWorkspace({ id: receiver.id, role: receiver.role }, '', tx) as any;
      assert(warehouseView.orders.length > 0); assert(!JSON.stringify(warehouseView).includes('500000')); checks++;
      const privateHistory = await purchasingDetail({ id: receiver.id, role: receiver.role }, ordered.id, tx) as any;
      assert(privateHistory.events.every((e: any) => e.data === undefined)); checks++;
      const openStock = await legacyRequest( { reason: 'stock', stone: 'کسری کارخانه', unit: 'مترمربع', quantity: '50', ownerId: admin.id });
      const shortOrder = await command('ORDER', { requestId: openStock.id, stone: 'کسری کارخانه', unit: 'مترمربع', quantity: '50', supplierId: supplier.supplier.id });
      await command('RECEIPT', { orderId: shortOrder.id, quantity: '20', quality: 'all' }, { id: receiver.id, role: receiver.role });
      const short = await document(tx, shortOrder.id);
      await expect(command('CANCEL',{documentId:short.id,expectedVersion:short.version,reason:'توافق با کارخانه'}, {id:user.id,role:user.role}),'PURCHASING_PERMISSION_REQUIRED');
      await command('CANCEL', { documentId: short.id, expectedVersion: short.version, reason:'توافق با کارخانه برای لغو مانده' });
      const shortAfter=await document(tx,short.id),shortGraph=await graph(tx,short.id);
      assert.equal(shortAfter.data.closedQuantity,'30');assert.equal(orderProgress(shortAfter,shortGraph).received,'20');assert.equal(orderProgress(shortAfter,shortGraph).accepted,'20');checks++;
      const anotherFactory = await command('ORDER', { requestId: openStock.id, stone: 'کسری کارخانه', unit: 'مترمربع', quantity: '30', supplierId: supplier.supplier.id });
      assert(anotherFactory.id); checks++;
      await expect(command('PRICE', { documentId: ordered.id, price: '1' }), 'VERSION_REQUIRED');
      await command('RETURN_ACCEPTED', { receiptId: latest.id, quantity: '1', expectedVersion: latest.version, reason: 'عیب بعد از پذیرش', physicalConfirmed: true });
      const returnedAfter = await document(tx, latest.id);
      assert.equal(returnedAfter.data.accepted, '2'); assert.equal(receiptProgress(returnedAfter, await graph(tx, direct.id)).accepted, '1'); checks++;
      assert.equal(receiptProgress(returnedAfter, await graph(tx, direct.id)).acceptedReturnable,'1');checks++;
      assert.equal(receiptProgress({...returnedAfter,data:{...returnedAfter.data,movedToWarehouse:'1'}},await graph(tx,direct.id)).acceptedReturnable,'0');checks++;
      // Two distinct requests for one unfilled contract row in the same command share its capacity.
      const pairItem = await tx.contractItem.create({ data: { contractId: contract.id, productId: product.id, quantity: '40', unitPrice: '100', totalPrice: '4000', description: 'سهم مشترک' } });
      const pairInput = { reason: 'contract', contractId: contract.id, itemId: pairItem.id, stone: 'سنگ', unit: 'مترمربع', quantity: '40', ownerId: admin.id };
      const pairA = await legacyRequest( pairInput), pairB = await legacyRequest( pairInput);
      await expect(command('ORDER', { stone: 'سنگ', unit: 'مترمربع', quantity: '60', supplierId: supplier.supplier.id, allocations: [{ requestId: pairA.id, quantity: '30' }, { requestId: pairB.id, quantity: '30' }] }), 'QUANTITY_EXCEEDED');
      await expect(command('ORDER', { requestId: pairA.id, stone: 'سنگ', unit: 'مترمربع', quantity: '30', demandQuantity: '20', supplierId: supplier.supplier.id }), 'CONVERSION_REQUIRED');
      const actorHistory = await purchasingDetail(actor, latest.id, tx) as any;
      assert(actorHistory.events.every((e: any) => e.actor?.name));
      const evidence = actorHistory.events.at(-1).data.details;
      assert.equal(evidence.before.data.acceptedReturned, '0'); assert.equal(evidence.after.data.acceptedReturned, '1'); checks++;
      const precisionRequest = await legacyRequest( { reason: 'stock', stone: 'کنترل کسری بسیار کوچک', unit: 'عدد', quantity: '1', ownerId: admin.id });
      const precisionOrder = await command('ORDER', { requestId: precisionRequest.id, stone: 'سنگ خام', unit: 'کیلوگرم', quantity: '100000000000000000000', demandQuantity: '1', conversionConfirmed: true, supplierId: supplier.supplier.id });
      await command('RECEIPT', { orderId: precisionOrder.id, quantity: '100000000000000000000', quality: 'partial', accepted: '99999999999999999999.999999999999999999999999999999' });
      const precisionView = await purchasingWorkspace(actor, '', tx) as any;
      assert.notEqual(precisionView.requests.find((r: any) => r.id === precisionRequest.id).progress.missing, '0'); checks++;
      const rowKey = `purchase-row-${token}`;
      const entryItem = await tx.contractItem.create({data:{contractId:contract.id,productId:product.id,productRowId:rowKey,quantity:'40',unitPrice:'100',totalPrice:'4000',description:'قلم ورود از فروش'}});
      await tx.contractItem.create({data:{contractId:contract.id,productId:product.id,productRowId:`other-${rowKey}`,quantity:'20',unitPrice:'100',totalPrice:'2000',description:'همان محصول با ردیف مستقل'}});
      const stableSource = await contractPurchaseSource(tx,sellerAccess,contract.id,rowKey); assert.equal(stableSource.itemId,entryItem.id);checks++;
      await expect(contractPurchaseSource(tx,sellerAccess,contract.id,product.id),'PURCHASE_ROW_IDENTITY_REQUIRED');
      const selfInquiry = await command('INQUIRY_CREATE',{contractId:contract.id,rowId:rowKey,quantity:'1',ownerId:user.id},{id:user.id,role:user.role});
      assert.equal(await tx.crossWorkspaceDuty.count({where:{sourceType:'PURCHASING_INQUIRY',sourceId:selfInquiry.id}}),0);
      const cancelInquiry = await command('INQUIRY_CREATE',{contractId:contract.id,rowId:rowKey,quantity:'1',ownerId:admin.id},{id:user.id,role:user.role});
      const cancelDoc = await document(tx,cancelInquiry.id);
      await command('CANCEL',{documentId:cancelDoc.id,expectedVersion:cancelDoc.version,reason:'آزمایش لغو'});
      assert.equal((await tx.crossWorkspaceDuty.findFirstOrThrow({where:{sourceType:'PURCHASING_INQUIRY',sourceId:cancelDoc.id}})).status,'CANCELLED');checks++;
      const invalidInquiry=await command('INQUIRY_CREATE',{contractId:contract.id,rowId:rowKey,quantity:'1',ownerId:admin.id},{id:user.id,role:user.role});
      const invalidDoc=await document(tx,invalidInquiry.id);
      await command('INQUIRY_OFFER',{documentId:invalidDoc.id,expectedVersion:invalidDoc.version,supplierId:supplier.supplier.id,price:'450',valid:false});
      assert.equal((await tx.crossWorkspaceDuty.findFirstOrThrow({where:{sourceType:'PURCHASING_INQUIRY',sourceId:invalidDoc.id}})).status,'OPEN');checks++;
      const beforeRequests = await tx.purchasingDocument.count({where:{kind:'REQUEST'}});
      const inquiry = await command('INQUIRY_CREATE',{contractId:contract.id,rowId:rowKey,quantity:'40',ownerId:admin.id},{id:user.id,role:user.role});
      assert.equal(await tx.purchasingDocument.count({where:{kind:'REQUEST'}}),beforeRequests);checks++;
      const assignedDuty = await tx.crossWorkspaceDuty.findFirstOrThrow({ where: { sourceType:'PURCHASING_INQUIRY', sourceId:inquiry.id } });
      assert.equal(assignedDuty.currentAssigneeUserId,admin.id);
      const buyerTasks = await listCrossWorkspaceDuties(tx, {actorUserId:admin.id,workspaceCode:'purchasing',view:'assigned'});
      assert(buyerTasks.some((task:any)=>task.id===assignedDuty.id && task.destinationHref?.includes(encodeURIComponent(inquiry.id))));
      const otherTasks = await listCrossWorkspaceDuties(tx, {actorUserId:receiver.id,workspaceCode:'purchasing',view:'assigned'});
      assert(!otherTasks.some((task:any)=>task.id===assignedDuty.id)); checks++;

      const otherBuyer = await tx.user.create({data:{username:`buyer-${token}`,email:`duty-buyer-${token}@example.invalid`,password:'unused',firstName:'خریدار',lastName:'دوم',role:'USER',isActive:true}});
      await tx.workspacePermission.create({data:{userId:otherBuyer.id,workspace:'purchasing',permissionLevel:'edit',grantedBy:admin.id}});
      let assignmentSource = await document(tx,inquiry.id);
      await command('ASSIGN',{documentId:inquiry.id,ownerId:otherBuyer.id,expectedVersion:assignmentSource.version});
      assert.equal((await tx.crossWorkspaceDuty.findUniqueOrThrow({where:{id:assignedDuty.id}})).currentAssigneeUserId,otherBuyer.id);
      assert((await listCrossWorkspaceDuties(tx,{actorUserId:otherBuyer.id,workspaceCode:'purchasing',view:'assigned'})).some((task:any)=>task.id===assignedDuty.id));
      assignmentSource = await document(tx,inquiry.id);
      await command('ASSIGN',{documentId:inquiry.id,ownerId:admin.id,expectedVersion:assignmentSource.version});
      assert.equal(await tx.crossWorkspaceDutyAssignmentHistory.count({where:{dutyId:assignedDuty.id}}),3); checks++;
      let iq = await document(tx,inquiry.id);
      await expect(command('INQUIRY_CONVERT',{documentId:iq.id,expectedVersion:iq.version,quantity:'10'},{id:user.id,role:user.role}),'NO_SELECTED_REMAINING');
      await expect(command('INQUIRY_OFFER',{documentId:iq.id,expectedVersion:iq.version,supplierId:supplier.supplier.id,price:'500'},{id:user.id,role:user.role}),'PURCHASING_PERMISSION_REQUIRED');
      await command('INQUIRY_OFFER',{documentId:iq.id,expectedVersion:iq.version,supplierId:supplier.supplier.id,price:'500',quantity:'30',capacity:'limited',variant:'نقدی'});iq=await document(tx,iq.id);
      assert.equal((await tx.crossWorkspaceDuty.findUniqueOrThrow({where:{id:assignedDuty.id}})).status,'COMPLETED');
      assert.equal(await tx.crossWorkspaceDutyAssignmentHistory.count({where:{dutyId:assignedDuty.id,endedAt:null}}),0); checks++;
      const sellerNotice = await tx.notificationEvent.findUnique({where:{deduplicationKey:`purchasing:${iq.id}:${iq.version}`},include:{notifications:true}});
      assert(sellerNotice?.notifications.some(n=>n.userId===user.id && n.actionUrl===`/dashboard/purchasing/inquiries?document=${encodeURIComponent(iq.id)}`)); checks++;
      const firstOffer=iq.data.offers[0];
      const vendorB = await command('SUPPLIER',{name:'کارخانه دوم ورود فروش',contact:`B-${token}`});
      await command('INQUIRY_OFFER',{documentId:iq.id,expectedVersion:iq.version,supplierId:vendorB.supplier.id,price:'520',quantity:'40',freight:'1000'});iq=await document(tx,iq.id);
      await command('INQUIRY_SELECT',{documentId:iq.id,expectedVersion:iq.version,selection:[{offerId:firstOffer.id,quantity:'15'},{offerId:iq.data.offers[1].id,quantity:'25'}]});iq=await document(tx,iq.id);
      const convertKey=randomUUID(), convertInput={documentId:iq.id,expectedVersion:iq.version,quantity:'10'};
      const converted = await command('INQUIRY_CONVERT',convertInput,{id:user.id,role:user.role},convertKey);
      assert.deepEqual(await command('INQUIRY_CONVERT',convertInput,{id:user.id,role:user.role},convertKey),converted);checks++;
      const newRequest=await document(tx,converted.id);assert.equal(newRequest.parentId,iq.id);assert.equal(newRequest.data.quantity,'10');assert.equal(newRequest.data.inquirySelection[0].supplierId,supplier.supplier.id);checks++;
      assert.equal(redact(iq,sellerAccess).data.offers[0].price,undefined);assert.equal(redact(newRequest,sellerAccess).data.inquirySelection[0].offerSnapshot,undefined);checks++;
      iq=await document(tx,iq.id);
      await expect(command('INQUIRY_CONVERT',{documentId:iq.id,expectedVersion:iq.version,quantity:'40'}),'NO_SELECTED_REMAINING');
      const convertedRest=await command('INQUIRY_CONVERT',{documentId:iq.id,expectedVersion:iq.version,quantity:'30'});checks++;
      iq=await document(tx,iq.id);
      await expect(command('INQUIRY_CONVERT',{documentId:iq.id,expectedVersion:iq.version,quantity:'1'}),'NO_SELECTED_REMAINING');
      const committed=await command('ORDER',{requestId:newRequest.id,stone:newRequest.data.stone,unit:newRequest.data.unit,quantity:'10',supplierId:supplier.supplier.id,price:'500'});assert(committed.id);checks++;
      const rest=await document(tx,convertedRest.id);
      await command('INQUIRY_OFFER',{documentId:iq.id,expectedVersion:iq.version,supplierId:supplier.supplier.id,price:'550',quantity:'30',replacesId:firstOffer.id});
      await expect(command('ORDER',{requestId:rest.id,stone:rest.data.stone,unit:rest.data.unit,quantity:'5',supplierId:supplier.supplier.id,price:'500'}),'OFFER_NO_LONGER_VALID');
      assert.equal((await document(tx,committed.id)).data.price,'500');assert.equal((await document(tx,rest.id)).data.inquirySelection[0].price,'500');checks++;
      iq=await document(tx,iq.id);
      const newRate=iq.data.offers.at(-1);
      await command('INQUIRY_SELECT',{documentId:iq.id,expectedVersion:iq.version,selection:[{offerId:newRate.id,quantity:'5'},{offerId:iq.data.offers[1].id,quantity:'25'}]});iq=await document(tx,iq.id);
      const countBeforeReselect=await tx.purchasingDocument.count({where:{kind:'REQUEST'}});
      await command('INQUIRY_CONVERT',{documentId:iq.id,expectedVersion:iq.version,existingRequestId:rest.id,expectedRequestVersion:rest.version,quantity:'30'});
      const reselected=await document(tx,rest.id);assert.equal(reselected.data.quantity,'30');assert.equal(reselected.data.inquirySelection[0].price,'550');assert.equal(await tx.purchasingDocument.count({where:{kind:'REQUEST'}}),countBeforeReselect);checks++;
      iq=await document(tx,iq.id);
      await expect(command('INQUIRY_CONVERT',{documentId:iq.id,expectedVersion:iq.version,existingRequestId:newRequest.id,expectedRequestVersion:newRequest.version,quantity:'10'}),'COMMITTED_REQUEST_CHANGE_REQUIRED');
      await command('INQUIRY_CONFIRM',{documentId:iq.id,expectedVersion:iq.version,offerId:firstOffer.id,confirmation:'کارخانه اجرای قیمت قبلی را برای سهم باقی‌مانده تأیید کرد.'});
      iq=await document(tx,iq.id);await command('INQUIRY_SELECT',{documentId:iq.id,expectedVersion:iq.version,selection:[{offerId:firstOffer.id,quantity:'15'},{offerId:iq.data.offers[1].id,quantity:'25'}]});iq=await document(tx,iq.id);await command('INQUIRY_CONVERT',{documentId:iq.id,expectedVersion:iq.version,existingRequestId:rest.id,expectedRequestVersion:reselected.version,quantity:'30'});
      const confirmedOldPrice=await command('ORDER',{requestId:rest.id,stone:rest.data.stone,unit:rest.data.unit,quantity:'5',supplierId:supplier.supplier.id,price:'500'});assert.equal((await document(tx,confirmedOldPrice.id)).data.price,'500');checks++;
      const rangeRow=`range-${token}`;
      await tx.contractItem.create({data:{contractId:contract.id,productId:product.id,productRowId:rangeRow,quantity:'20',unitPrice:'100',totalPrice:'2000',description:'قلم محدوده قیمت'}});
      const rangeInquiry=await command('INQUIRY_CREATE',{contractId:contract.id,rowId:rangeRow,quantity:'20',ownerId:admin.id});let ri=await document(tx,rangeInquiry.id);
      await command('INQUIRY_OFFER',{documentId:ri.id,expectedVersion:ri.version,supplierId:supplier.supplier.id,price:'1',quantity:'20',capacity:'limited',minimumQuantity:'10',maximumQuantity:'20'});ri=await document(tx,ri.id);
      const rangeOffer=ri.data.offers[0];await expect(command('INQUIRY_SELECT',{documentId:ri.id,expectedVersion:ri.version,selection:[{offerId:rangeOffer.id,quantity:'5'}]}),'OFFER_PRICE_RANGE');
      await command('INQUIRY_SELECT',{documentId:ri.id,expectedVersion:ri.version,selection:[{offerId:rangeOffer.id,quantity:'10'}]});ri=await document(tx,ri.id);
      const smallA=await command('INQUIRY_CONVERT',{documentId:ri.id,expectedVersion:ri.version,quantity:'5'});ri=await document(tx,ri.id);
      const smallB=await command('INQUIRY_CONVERT',{documentId:ri.id,expectedVersion:ri.version,quantity:'5'});const smallDoc=await document(tx,smallA.id);
      await expect(command('ORDER',{requestId:smallA.id,stone:smallDoc.data.stone,unit:smallDoc.data.unit,quantity:'5',supplierId:supplier.supplier.id,price:'1'}),'OFFER_PRICE_RANGE');
      const combinedOrder=await command('ORDER',{stone:smallDoc.data.stone,unit:smallDoc.data.unit,quantity:'10',supplierId:supplier.supplier.id,price:'1',allocations:[{requestId:smallA.id,quantity:'5'},{requestId:smallB.id,quantity:'5'}]});assert(combinedOrder.id);checks++;
      const reuseCustomer=await tx.crmCustomer.create({data:{firstName:'مشتری دوم استعلام',lastName:token,customerType:'Individual',createdBy:admin.id}});
      const reuseContract=await tx.salesContract.create({data:{contractNumber:`QA-REUSE-${token}`,title:'Reusable supplier quote',titlePersian:'استفاده مجدد قیمت معتبر',content:'',status:'APPROVED',customerId:reuseCustomer.id,departmentId:department.id,createdBy:user.id,responsibleSellerId:user.id,commercialRevision:0}});
      const reuseRow=`reuse-${token}`;await tx.contractItem.create({data:{contractId:reuseContract.id,productId:product.id,productRowId:reuseRow,quantity:'20',unitPrice:'100',totalPrice:'2000',description:'قلم محدوده قیمت'}});
      const reuse=await command('INQUIRY_CREATE',{contractId:reuseContract.id,rowId:reuseRow,quantity:'20',ownerId:admin.id});let reuseDoc=await document(tx,reuse.id);
      const reuseSelection={documentId:reuseDoc.id,expectedVersion:reuseDoc.version,selection:[{inquiryId:ri.id,offerId:rangeOffer.id,quantity:'10'}]};
      await expect(command('INQUIRY_SELECT',reuseSelection),'DESTINATION_REVIEW_REQUIRED');
      await expect(command('INQUIRY_SELECT',{...reuseSelection,destinationReviewed:true,selection:[{inquiryId:ri.id,offerId:rangeOffer.id,quantity:'11'}]}),'OFFER_CAPACITY_EXCEEDED');
      await command('INQUIRY_SELECT',{...reuseSelection,destinationReviewed:true});reuseDoc=await document(tx,reuse.id);
      const reuseRequest=await command('INQUIRY_CONVERT',{documentId:reuseDoc.id,expectedVersion:reuseDoc.version,quantity:'10'});const reused=await document(tx,reuseRequest.id);
      await expect(command('ORDER',{requestId:reused.id,stone:reused.data.stone,unit:reused.data.unit,quantity:'10',supplierId:supplier.supplier.id,price:'1'}),'FINANCIAL_RECORD_REQUIRED');
      await tx.accountingFinancialRecord.create({data:{kind:'INVOICE_CANDIDATE',sourceKind:'SALES_CONTRACT',sourceId:reuseContract.id,contractId:reuseContract.id,status:'DRAFT',sourceSnapshot:{commercialRevision:0},createdBy:admin.id}});
      await command('ORDER',{requestId:reused.id,stone:reused.data.stone,unit:reused.data.unit,quantity:'10',supplierId:supplier.supplier.id,price:'1'});checks++;
      ri=await document(tx,ri.id);await expect(command('INQUIRY_SELECT',{documentId:ri.id,expectedVersion:ri.version,selection:[{offerId:rangeOffer.id,quantity:'20'}]}),'OFFER_CAPACITY_EXCEEDED');
      // Fresh read-only reproduction against the screenshot's real canonical graph: raw piece count is not m² demand.
      if (!isolated) {
      const realContract=await tx.salesContract.findUniqueOrThrow({where:{contractNumber:'100312'},select:{id:true,contractData:true,items:{where:{retiredAt:null},select:{id:true,productRowId:true,quantity:true}}}});
      const realRows=(realContract.contractData as any).products;
      const zeroCountItem=realContract.items.find(i=>i.quantity.eq(0) && realRows.some((r:any)=>r.rowId===i.productRowId && r.squareMeters>0))!;
      assert(zeroCountItem?.productRowId);
      const areaSource=await contractPurchaseSource(tx,await accessFor(tx,actor),realContract.id,zeroCountItem.productRowId);
      assert.equal(areaSource.unit,'مترمربع');assert.equal(areaSource.quantity,String(realRows.find((r:any)=>r.rowId===zeroCountItem.productRowId).squareMeters));assert.notEqual(areaSource.quantity,'0');checks++;
      const manualItem=realContract.items.find(i=>i.quantity.gt(0))!;
      const manualSource=await contractPurchaseSource(tx,await accessFor(tx,actor),realContract.id,manualItem.productRowId!);
      assert.equal(manualSource.quantity,String(realRows.find((r:any)=>r.rowId===manualItem.productRowId).squareMeters));checks++;
      const cutRow=realRows.find((r:any)=>r.squareMeters && r.smartCutPlan?.consumedAreaSqm && String(r.squareMeters)!==String(r.smartCutPlan.consumedAreaSqm));
      assert(cutRow);const cutSource=await contractPurchaseSource(tx,await accessFor(tx,actor),realContract.id,cutRow.rowId);assert.equal(cutSource.quantity,String(cutRow.squareMeters));assert.notEqual(cutSource.quantity,String(cutRow.smartCutPlan.consumedAreaSqm));checks++;
      }
      await expect(command('REQUEST',{reason:'stock',stone:'درخواست بدون استعلام',unit:'مترمربع',quantity:'1',ownerId:admin.id}),'INQUIRY_REQUIRED');
      // Multi-line cases are atomic and ready lines need not wait for other lines.
      const batchContract=await tx.salesContract.create({data:{contractNumber:`QA-BATCH-${token}`,title:'Batch',titlePersian:'چندقلمی',content:'',customerId:customer.id,departmentId:department.id,createdBy:user.id,responsibleSellerId:user.id}});
      const batchRows=await Promise.all(['8','12'].map(amount=>tx.contractItem.create({data:{contractId:batchContract.id,productId:product.id,description:'سنگ هم‌نام چندقلمی',quantity:amount,unitPrice:'1',totalPrice:amount}})));
      const batchInput={reason:'contract',contractId:batchContract.id,ownerId:admin.id,lines:batchRows.map(row=>({rowId:row.id,quantity:row.quantity.toFixed()}))};
      const batchKey=randomUUID(),batch=await command('INQUIRY_START',batchInput,{id:user.id,role:user.role},batchKey);
      assert.equal((await command('INQUIRY_START',batchInput,{id:user.id,role:user.role},batchKey)).id,batch.id);checks++;
      const batchDetail=await purchasingDetail({id:user.id,role:user.role},batch.id,tx) as any;assert.equal(batchDetail.lines.length,2);assert.notEqual(batchDetail.lines[0].data.itemId,batchDetail.lines[1].data.itemId);checks++;
      let firstLine=await document(tx,batchDetail.lines[0].id);
      await command('INQUIRY_OFFER',{documentId:firstLine.id,expectedVersion:firstLine.version,supplierId:supplier.supplier.id,price:'4',quantity:'8'});firstLine=await document(tx,firstLine.id);
      await command('INQUIRY_SELECT',{documentId:firstLine.id,expectedVersion:firstLine.version,selection:[{offerId:firstLine.data.offers[0].id,quantity:'8'}]});firstLine=await document(tx,firstLine.id);
      const readyRequest=await command('INQUIRY_CONVERT',{documentId:firstLine.id,expectedVersion:firstLine.version,quantity:'8'},{id:user.id,role:user.role});assert.equal((await document(tx,readyRequest.id)).contractId,batchContract.id);assert.equal((await document(tx,batchDetail.lines[1].id)).data.offers.length,0);checks++;
      const beforeForeign=await tx.purchasingDocument.count();await expect(command('INQUIRY_START',batchInput,{id:receiver.id,role:receiver.role}),'PURCHASING_PERMISSION_REQUIRED');assert.equal(await tx.purchasingDocument.count(),beforeForeign);checks++;
      // An independent stock need uses the same prior-quote/selection gates and allows unknown prices.
      const stockCase=await command('INQUIRY_START',{reason:'stock',ownerId:admin.id,lines:[{stone:'نیاز انبار مستقل',unit:'بسته',quantity:'20'},{stone:'مقدار اولیه نامشخص',unit:'تن'}]},{id:receiver.id,role:receiver.role});
      const cancellationCase=await command('INQUIRY_START',{reason:'stock',ownerId:admin.id,lines:[{stone:'سنگ لغو آزمایشی',unit:'مترمربع',quantity:'5'}]});
      const cancellationParent=await document(tx,cancellationCase.id),cancellationChild=await document(tx,cancellationParent.data.lineIds[0]);
      await command('INQUIRY_OFFER',{documentId:cancellationChild.id,expectedVersion:cancellationChild.version,supplierId:supplier.supplier.id,price:'4'});
      await command('CANCEL',{documentId:cancellationParent.id,expectedVersion:cancellationParent.version,reason:'لغو آزمایشی'});
      const cancelledChild=await document(tx,cancellationChild.id);
      assert.equal((await document(tx,cancellationParent.id)).status,'CANCELLED');assert.equal(cancelledChild.status,'CANCELLED');assert.equal(cancelledChild.data.offers.length,1);checks++;
      await expect(command('INQUIRY_OFFER',{documentId:cancelledChild.id,expectedVersion:cancelledChild.version,supplierId:supplier.supplier.id,price:'5'}),'INQUIRY_CLOSED');
      const stockCaseDoc=await document(tx,stockCase.id);let stockLine=await document(tx,stockCaseDoc.data.lineIds[0]);assert.equal((await document(tx,stockCaseDoc.data.lineIds[1])).data.quantity,null);checks++;
      await command('INQUIRY_OFFER',{documentId:stockLine.id,expectedVersion:stockLine.version,supplierId:supplier.supplier.id,quantity:'20',capacity:'limited',readyLeadDays:'3',arrivalLeadDays:'5',dayKind:'working',leadBasis:'ORDER_CONFIRMATION',terms:'QA net payment'});stockLine=await document(tx,stockLine.id);
      await command('INQUIRY_SELECT',{documentId:stockLine.id,expectedVersion:stockLine.version,selection:[{offerId:stockLine.data.offers[0].id,quantity:'10'}]});stockLine=await document(tx,stockLine.id);
      const stockSelected=await command('INQUIRY_CONVERT',{documentId:stockLine.id,expectedVersion:stockLine.version,quantity:'5'});const stockRequest=await document(tx,stockSelected.id);
      const stockOrdered=await command('ORDER',{requestId:stockRequest.id,stone:stockRequest.data.stone,unit:'بسته',quantity:'5',supplierId:supplier.supplier.id});assert.equal((await document(tx,stockOrdered.id)).data.price,null);checks++;
      const stockTerms=(await document(tx,stockOrdered.id)).data.quoteTerms[0];assert.equal(stockTerms.readyLeadDays,'3');assert.equal(stockTerms.arrivalLeadDays,'5');assert.equal(stockTerms.dayKind,'working');assert.equal(stockTerms.leadBasis,'ORDER_CONFIRMATION');assert.equal((await document(tx,stockOrdered.id)).data.paymentTerms,'5 \u0628\u0633\u062a\u0647: QA net payment');checks++;
      await command('RECEIPT',{orderId:stockOrdered.id,quantity:'5',quality:'all'},{id:receiver.id,role:receiver.role});checks++;
      stockLine=await document(tx,stockLine.id);
      const partialNeed=await command('INQUIRY_CONVERT',{documentId:stockLine.id,expectedVersion:stockLine.version,quantity:'5'});
      const partialOld=await command('ORDER',{requestId:partialNeed.id,stone:stockRequest.data.stone,unit:'بسته',quantity:'2',supplierId:supplier.supplier.id});
      stockLine=await document(tx,stockLine.id);
      await command('INQUIRY_OFFER',{documentId:stockLine.id,expectedVersion:stockLine.version,supplierId:supplier.supplier.id,price:'7',quantity:'3',replacesId:stockLine.data.offers[0].id});stockLine=await document(tx,stockLine.id);
      const changedOffer=stockLine.data.offers.at(-1);
      await command('INQUIRY_SELECT',{documentId:stockLine.id,expectedVersion:stockLine.version,selection:[{offerId:changedOffer.id,quantity:'3'}]});stockLine=await document(tx,stockLine.id);
      await command('INQUIRY_REPLAN',{documentId:stockLine.id,expectedVersion:stockLine.version,requestId:partialNeed.id,expectedRequestVersion:(await document(tx,partialNeed.id)).version,quantity:'3'});
      const replanned=await document(tx,partialNeed.id);assert.equal(replanned.data.quantity,'5');assert.equal(replanned.data.inquirySelection.length,2);assert.equal((await document(tx,partialOld.id)).data.price,null);checks++;
      await command('ORDER',{requestId:partialNeed.id,stone:stockRequest.data.stone,unit:'بسته',quantity:'3',supplierId:supplier.supplier.id,price:'7'});checks++;
      // A pre-contract inquiry cannot fabricate a customer request before actual source binding.
      const prospect=await command('INQUIRY_CREATE',{reason:'prospect',stone:'نیاز پیش از قرارداد',unit:'مترمربع',quantity:'2',ownerId:admin.id});let prospectDoc=await document(tx,prospect.id);
      await command('INQUIRY_OFFER',{documentId:prospectDoc.id,expectedVersion:prospectDoc.version,supplierId:supplier.supplier.id,price:'1'});prospectDoc=await document(tx,prospectDoc.id);
      await command('INQUIRY_SELECT',{documentId:prospectDoc.id,expectedVersion:prospectDoc.version,selection:[{offerId:prospectDoc.data.offers[0].id,quantity:'2'}]});prospectDoc=await document(tx,prospectDoc.id);
      await expect(command('INQUIRY_CONVERT',{documentId:prospectDoc.id,expectedVersion:prospectDoc.version,quantity:'2'}),'ACTUAL_CONTRACT_REQUIRED');
      await expect(command('INQUIRY_BIND',{documentId:prospectDoc.id,expectedVersion:prospectDoc.version,contractId:batchContract.id,rowId:batchRows[1].id}),'TECHNICAL_REVIEW_REQUIRED');
      await command('INQUIRY_BIND',{documentId:prospectDoc.id,expectedVersion:prospectDoc.version,contractId:batchContract.id,rowId:batchRows[1].id,technicalReviewed:true});prospectDoc=await document(tx,prospectDoc.id);
      const bound=await command('INQUIRY_CONVERT',{documentId:prospectDoc.id,expectedVersion:prospectDoc.version,quantity:'2'});assert.equal((await document(tx,bound.id)).data.itemId,batchRows[1].id);checks++;

      // Three raw units yield one final unit. Partial conversions must preserve
      // the exact total, and accepting input is not declaring the final product ready.
      const rawItem=await tx.contractItem.create({data:{contractId:batchContract.id,productId:product.id,description:'Final raw mapping QA',quantity:'1',unitPrice:'1',totalPrice:'1'}});
      const rawInquiry=await command('INQUIRY_CREATE',{contractId:batchContract.id,rowId:rawItem.id,quantity:'1',ownerId:admin.id,raw:true,purchaseStone:'Raw input QA',purchaseUnit:'piece',purchaseQuantity:'3'});let rawDoc=await document(tx,rawInquiry.id);
      await command('INQUIRY_OFFER',{documentId:rawDoc.id,expectedVersion:rawDoc.version,supplierId:supplier.supplier.id,price:'10',quantity:'3',capacity:'limited'});rawDoc=await document(tx,rawDoc.id);
      await command('INQUIRY_SELECT',{documentId:rawDoc.id,expectedVersion:rawDoc.version,selection:[{offerId:rawDoc.data.offers[0].id,quantity:'3'}]});rawDoc=await document(tx,rawDoc.id);
      await expect(command('INQUIRY_CONVERT',{documentId:rawDoc.id,expectedVersion:rawDoc.version,quantity:'1'}),'CONVERSION_REQUIRED');
      const rawFirst=await command('INQUIRY_CONVERT',{documentId:rawDoc.id,expectedVersion:rawDoc.version,quantity:'1',conversionConfirmed:true});rawDoc=await document(tx,rawDoc.id);
      const rawSecond=await command('INQUIRY_CONVERT',{documentId:rawDoc.id,expectedVersion:rawDoc.version,quantity:'2'});
      const rawA=await document(tx,rawFirst.id),rawB=await document(tx,rawSecond.id);
      assert.equal(new Prisma.Decimal(rawA.data.quantity).plus(rawB.data.quantity).toFixed(),'1');assert.equal(rawA.data.purchaseUnit,'piece');assert.equal(rawA.data.stone,'Final raw mapping QA');checks++;
      const rawOrderInput={requestId:rawA.id,stone:'Raw input QA',unit:'piece',quantity:'1',demandQuantity:rawA.data.quantity,supplierId:supplier.supplier.id,price:'10',conversionConfirmed:true};
      await expect(command('ORDER',rawOrderInput),'FINANCIAL_RECORD_REQUIRED');
      await tx.accountingFinancialRecord.create({data:{kind:'INVOICE_CANDIDATE',sourceKind:'SALES_CONTRACT',sourceId:batchContract.id,contractId:batchContract.id,status:'DRAFT',sourceSnapshot:{commercialRevision:0},createdBy:admin.id}});
      await expect(command('ORDER',{...rawOrderInput,conversionConfirmed:false}),'CONVERSION_REQUIRED');
      const rawOrderA=await command('ORDER',rawOrderInput),rawOrderB=await command('ORDER',{...rawOrderInput,requestId:rawB.id,quantity:'2',demandQuantity:rawB.data.quantity});
      await command('RECEIPT',{orderId:rawOrderA.id,quantity:'1',quality:'all'});await command('RECEIPT',{orderId:rawOrderB.id,quantity:'2',quality:'all'});
      const rawView=await purchasingWorkspace(actor,'',tx) as any;assert.equal(rawView.requests.find((r:any)=>r.id===rawA.id).progress.missing,'0');assert.equal(rawView.requests.find((r:any)=>r.id===rawB.id).progress.missing,'0');checks++;
      await tx.contractItem.update({where:{id:item.id},data:{quantity:'35'}});await tx.salesContract.update({where:{id:contract.id},data:{commercialRevision:1}});
      const surplusView=await purchasingWorkspace(actor,'',tx) as any;
      assert.equal(surplusView.requests.find((r:any)=>r.id===request.id).progress.stockSurplus,'5');checks++;
      const surplusRequest=await document(tx,request.id);
      await command('STOCK_SURPLUS',{documentId:request.id,expectedVersion:surplusRequest.version,quantity:'5'});
      const afterSurplus=await purchasingWorkspace(actor,'',tx) as any;assert.equal(afterSurplus.requests.find((r:any)=>r.id===request.id).progress.stockSurplus,'0');checks++;
      const directItem=await tx.contractItem.create({data:{contractId:contract.id,productId:product.id,quantity:'2',unitPrice:'1',totalPrice:'2',description:'QA direct surplus'}});
      await tx.accountingFinancialRecord.create({data:{kind:'INVOICE_CANDIDATE',sourceKind:'SALES_CONTRACT',sourceId:contract.id,contractId:contract.id,status:'DRAFT',sourceSnapshot:{commercialRevision:1},createdBy:admin.id}});
      const directNeed=await legacyRequest({reason:'contract',contractId:contract.id,itemId:directItem.id,quantity:'2',ownerId:admin.id});
      const directSurplusOrder=await command('ORDER',{requestId:directNeed.id,stone:'QA direct surplus',unit:'مترمربع',quantity:'2',supplierId:supplier.supplier.id,route:'direct'});
      const directSurplusReceipt=await command('RECEIPT',{orderId:directSurplusOrder.id,quantity:'2',quality:'all',customerId:customer.id,recipientId:`contact:${contact.id}`});
      assert.equal(await tx.accountingInventoryEvent.count({where:{sourceId:directSurplusReceipt.id}}),0);checks++;
      await tx.contractItem.update({where:{id:directItem.id},data:{quantity:'1'}});
      const transferInput={documentId:directNeed.id,expectedVersion:directNeed.version,quantity:'1'};
      await expect(command('STOCK_SURPLUS',transferInput),'WAREHOUSE_ARRIVAL_REQUIRED');
      await command('STOCK_SURPLUS',{...transferInput,physicalConfirmed:true});
      const transfer=await tx.purchasingDocument.findFirstOrThrow({where:{kind:'WAREHOUSE_TRANSFER',parentId:directSurplusReceipt.id}});
      assert.equal(await tx.accountingInventoryEvent.count({where:{sourceId:transfer.id,eventType:'RECEIPT'}}),1);assert.equal((transfer.data as any).quantity,'1');checks++;
      const beforeHistorical=await tx.purchasingDocument.count({where:{kind:'REQUEST'}});
      const historical=await command('HISTORICAL_PURCHASE',{supplierId:supplier.supplier.id,stone:'QA real prior purchase',unit:'piece',quantity:'2',occurredAt:'2026-01-01',contractId:contract.id,itemId:item.id});
      const captured=await document(tx,historical.id);assert.equal(captured.data.captureOnly,true);assert.equal(captured.data.priorSystemRequest,false);assert.equal(captured.data.exception,'FINANCIAL_RECORD_MISSING_AT_CAPTURE');checks++;
      assert.equal(await tx.purchasingDocument.count({where:{kind:'REQUEST'}}),beforeHistorical);assert.equal(await tx.purchasingLink.count({where:{sourceId:historical.id}}),0);checks++;
      await expect(command('HISTORICAL_PURCHASE',{supplierId:supplier.supplier.id,stone:'QA',unit:'piece',quantity:'2',occurredAt:'2099-01-01'}),'FUTURE_HISTORICAL_DATE');
      await expect(command('ATTACHMENT_UPLOAD',{documentId:request.id,bytes:{type:'Buffer',data:[1]}}),'MULTIPART_UPLOAD_REQUIRED');
      const attachmentRequest=await document(tx,request.id),specFile=Buffer.from('%PDF-1.4\nQA specification\n');
      const attachmentActor = { id: user.id, role: user.role };
      const attachmentType = 'ATTACHMENT_UPLOAD';
      const attachmentInput = {
        documentId: request.id, expectedVersion: attachmentRequest.version, visibility: 'SPECIFICATION',
        originalName: 'مشخصات سنگ.pdf', mimeType: 'application/pdf',
        sha256: createHash('sha256').update(specFile).digest('hex'), bytes: specFile,
      };
      const uploaded = await command(attachmentType, attachmentInput, attachmentActor);
      const legacyKey = randomUUID();
      await tx.purchasingCommand.create({
        data: {
          actorId: user.id, key: legacyKey, result: uploaded,
          hash: hash({ type: attachmentType, input: { ...attachmentInput, bytes: undefined, scanStatus: 'CLEAN' } }),
        },
      });
      assert.deepEqual(await command(attachmentType, attachmentInput, attachmentActor, legacyKey), uploaded);
      checks++;
      const attachmentCurrent=await document(tx,request.id),privateFile=Buffer.from('%PDF-1.4\nQA commercial confidential\n');
      await command('ATTACHMENT_UPLOAD',{documentId:request.id,expectedVersion:attachmentCurrent.version,bytes:privateFile,mimeType:'application/pdf',originalName:'قیمت خصوصی.pdf',visibility:'COMMERCIAL'});
      const sellerAttachments=await purchasingDetail({id:user.id,role:user.role},request.id,tx) as any;
      assert.equal(sellerAttachments.attachments.length,1);assert(!JSON.stringify(sellerAttachments).includes('قیمت خصوصی'));checks++;
      assert.equal((await purchasingDetail(actor,request.id,tx) as any).attachments.length,2);checks++;
      await expect(command('ATTACHMENT_UPLOAD',{documentId:request.id,expectedVersion:(await document(tx,request.id)).version,bytes:Buffer.from('not an image'),mimeType:'image/png',originalName:'false.png'}),'INVALID_ATTACHMENT');
      const ledger=await purchasingLedgerFixture(tx,actor.id);
      await command('ACCOUNTING_SUPPLIER_LINK',{supplierId:supplier.supplier.id,accountingPartyId:ledger.partyId});
      const cancelledHandoff=await command('ACCOUNTING_HANDOFF',{receiptId:received.id,quantity:'1'});
      await command('ACCOUNTING_HANDOFF_CANCEL',{documentId:cancelledHandoff.id,expectedVersion:cancelledHandoff.version});
      await expect(command('ACCOUNTING_RECOGNIZE',{documentId:cancelledHandoff.id,expectedVersion:(await document(tx,cancelledHandoff.id)).version}),'DOCUMENT_CLOSED');
      const handoff=await command('ACCOUNTING_HANDOFF',{receiptId:received.id,quantity:'15',price:'500001',invoiceNumber:`QA-${token}`});
      let financeDoc=await document(tx,handoff.id);
      await expect(purchasingDetail({id:receiver.id,role:receiver.role},handoff.id,tx),'PURCHASING_PERMISSION_REQUIRED');
      await expect(command('ACCOUNTING_RECOGNIZE',{documentId:handoff.id,expectedVersion:financeDoc.version,price:'500000'}, {id:receiver.id,role:receiver.role}),'PURCHASING_PERMISSION_REQUIRED');
      await command('ACCOUNTING_RECOGNIZE',{documentId:handoff.id,expectedVersion:financeDoc.version,price:'500001',invoiceNumber:`QA-${token}`});
      financeDoc=await document(tx,handoff.id);assert.equal(financeDoc.data.paymentStatus,'PRICE_MISMATCH');assert(!financeDoc.data.invoiceId);checks++;
      const physicalCount=await tx.accountingInventoryEvent.count({where:{sourceId:received.id}});
      const recognizeInput={documentId:handoff.id,expectedVersion:financeDoc.version,price:'500000',invoiceNumber:`QA-${token}`,bookId:ledger.bookId,periodId:ledger.periodId,documentDate:'2026-11-01',dueDate:'2026-12-01',invoiceTotal:'7500000'};
      await expect(command('ACCOUNTING_RECOGNIZE',{...recognizeInput,invoiceTotal:'7500001'}),'INVOICE_TOTAL_MISMATCH');
      const costMismatch=await command('ACCOUNTING_RECOGNIZE',{...recognizeInput,freight:'1',invoiceTotal:'7500001'});
      assert.equal(costMismatch.messageType,'warning');financeDoc=await document(tx,handoff.id);assert.equal(financeDoc.data.paymentStatus,'COST_MISMATCH');assert(!financeDoc.data.invoiceId);checks++;
      recognizeInput.expectedVersion=financeDoc.version;
      const recognizeKey=randomUUID(),posted=await command('ACCOUNTING_RECOGNIZE',recognizeInput,actor,recognizeKey);
      assert.deepEqual(await command('ACCOUNTING_RECOGNIZE',recognizeInput,actor,recognizeKey),posted);checks++;
      financeDoc=await document(tx,handoff.id);assert(financeDoc.data.invoiceId);assert.equal(financeDoc.data.paymentStatus,'POSTED_UNSETTLED');checks++;
      assert.equal(await tx.accountingInventoryEvent.count({where:{sourceId:received.id}}),physicalCount);checks++;
      assert.equal(await tx.accountingInventoryValuationLayer.count({where:{identityId:physical[0].identityId}}),1);checks++;
      const currentReceipt=await document(tx,received.id);
      await expect(command('RETURN_ACCEPTED',{receiptId:received.id,expectedVersion:currentReceipt.version,quantity:'1',reason:'QA valued return',physicalConfirmed:true}),'ACCOUNTING_RETURN_REQUIRED');
      const multiInquiry=await command('INQUIRY_CREATE',{reason:'stock',stone:'QA one invoice three receipts',unit:'مترمربع',quantity:'6',ownerId:actor.id});let multi=await document(tx,multiInquiry.id);
      await command('INQUIRY_OFFER',{documentId:multi.id,expectedVersion:multi.version,supplierId:supplier.supplier.id,price:'10',quantity:'6'});multi=await document(tx,multi.id);
      await command('INQUIRY_SELECT',{documentId:multi.id,expectedVersion:multi.version,selection:[{offerId:multi.data.offers[0].id,quantity:'6'}]});multi=await document(tx,multi.id);
      const multiNeed=await command('INQUIRY_CONVERT',{documentId:multi.id,expectedVersion:multi.version,quantity:'6'});
      const multiOrder=await command('ORDER',{requestId:multiNeed.id,stone:multi.data.stone,unit:'مترمربع',quantity:'6',supplierId:supplier.supplier.id,price:'10'});
      const multiReceipts:Array<{id:string}>=[];for(const q of ['1','2','3'])multiReceipts.push(await command('RECEIPT',{orderId:multiOrder.id,quantity:q,quality:'all'}));
      const combinedHandoff=await command('ACCOUNTING_HANDOFF',{orderId:multiOrder.id,quantity:'6'});let combined=await document(tx,combinedHandoff.id);
      assert.equal(combined.data.receiptSlices.length,3);checks++;
      await command('ACCOUNTING_RECOGNIZE',{documentId:combined.id,expectedVersion:combined.version,price:'10',invoiceNumber:`QA-MULTI-${token}`,invoiceTotal:'60',documentDate:'2026-11-01',dueDate:'2026-12-01',bookId:ledger.bookId,periodId:ledger.periodId});combined=await document(tx,combined.id);
      const invoice=await tx.accountingSupplierInvoice.findUniqueOrThrow({where:{id:combined.data.invoiceId},include:{lines:true}});assert.equal(invoice.lines.length,3);assert.equal(invoice.netPayableRials.toFixed(),'600');checks++;
      assert.equal(await tx.accountingInventoryEvent.count({where:{sourceId:{in:multiReceipts.map(r=>r.id)},eventType:'RECEIPT'}}),3);checks++;
      // Catalog RFQs are observations, not fabricated needs or commitments.
      const sku=await tx.product.findFirstOrThrow({where:{isActive:true,deletedAt:null}});
      const market=await command('INQUIRY_START',{reason:'market',ownerId:admin.id,lines:[{productId:sku.id,quoteScope:'general',unit:'مترمربع'}]}, {id:user.id,role:user.role});
      const marketCase=await document(tx,market.id), marketLineId=marketCase.data.lineIds[0];
      let marketLine=await document(tx,marketLineId);
      assert.equal(marketLine.data.reason,'market');assert.equal(marketLine.contractId,null);checks++;
      await command('INQUIRY_OFFER',{documentId:marketLine.id,expectedVersion:marketLine.version,supplierId:supplier.supplier.id,price:'777',capacity:'estimate'});marketLine=await document(tx,marketLine.id);
      const offerId=marketLine.data.offers[0].id;
      const caseRead=await purchasingDetail(actor,market.id,tx) as any;
      assert(caseRead.document.displayTitle.includes(sku.namePersian||sku.name));assert(caseRead.document.displayTitle.includes('استعلام مستقل'));checks++;
      const customTitle=`عنوان اختصاصی آزمایش ${token}`;
      const namedCase=await command('INQUIRY_START',{reason:'market',title:customTitle,ownerId:admin.id,lines:[{productId:sku.id,unit:'مترمربع'}]},{id:user.id,role:user.role});
      const namedRead=await purchasingDetail(actor,namedCase.id,tx) as any;assert.equal(namedRead.document.displayTitle,customTitle);checks++;
      const titleSearch=await purchasingWorkspace(actor,customTitle,tx) as any;assert(titleSearch.inquiries.some((row:any)=>row.id===namedCase.id&&row.displayTitle===customTitle));assert(!titleSearch.inquiries.some((row:any)=>row.id===market.id));checks++;
      const marketView=await purchasingWorkspace(actor,'',tx) as any;const marketSummary=marketView.inquiries.find((row:any)=>row.id===market.id);assert.equal(marketSummary.progress.offerCount,'1');assert.equal(marketSummary.progress.quotedLines,'1');assert.equal(marketSummary.progress.validLines,'1');checks++;
      const families=['longitudinal','stair','slab','prepared'];
      for(const family of families){const page=await purchasingCatalog(actor,'','',tx,family) as any;assert.equal(page.types.length,4);assert(page.items.length<=60);checks++;}
      const sellerCatalog=await purchasingCatalog({id:user.id,role:user.role},sku.code,'',tx) as any;
      const buyerCatalog=await purchasingCatalog(actor,sku.code,'',tx) as any;
      assert.equal(sellerCatalog.items.find((p:any)=>p.id===sku.id).latest,undefined);
      assert.equal(sellerCatalog.items.find((p:any)=>p.id===sku.id).basePrice,undefined);
      assert.equal(buyerCatalog.items.find((p:any)=>p.id===sku.id).latest.price,'777');checks++;
      const personalCase=await command('INQUIRY_START',{reason:'market',ownerId:user.id,lines:[{productId:sku.id,unit:'مترمربع'}]},{id:user.id,role:user.role});
      const personalParent=await document(tx,personalCase.id),personalLine=await document(tx,personalParent.data.lineIds[0]);
      await command('INQUIRY_OFFER',{documentId:personalLine.id,expectedVersion:personalLine.version,supplierId:supplier.supplier.id,price:'1234567'},{id:user.id,role:user.role});
      const personalView=await purchasingDetail({id:user.id,role:user.role},personalLine.id,tx) as any;
      assert.equal(personalView.document.data.offers[0].price,'1234567');
      assert((await purchasingLookups({id:user.id,role:user.role},'','suppliers',personalLine.id,tx) as any[]).some(s=>s.id===supplier.supplier.id));checks++;
      await expect(command('INQUIRY_CONTINUE',{documentId:personalLine.id,expectedVersion:(await document(tx,personalLine.id)).version},{id:user.id,role:user.role}),'PURCHASING_PERMISSION_REQUIRED');
      const otherView=await purchasingDetail({id:user.id,role:user.role},marketLine.id,tx) as any;
      assert.equal(otherView.document.data.offers[0].price,undefined);checks++;
      await expect(command('INQUIRY_CONTINUE',{documentId:marketLine.id,expectedVersion:marketLine.version,quantity:'4',selection:[{offerId,quantity:'4'}]}),'ACTUAL_NEED_REQUIRED');
      await expect(command('INQUIRY_CONVERT',{documentId:marketLine.id,expectedVersion:marketLine.version,quantity:'4'}),'ACTUAL_NEED_REQUIRED');
      assert.equal(await tx.purchasingDocument.count({where:{parentId:marketLine.id,kind:'REQUEST'}}),0);checks++;
      const catalogNeed=await command('INQUIRY_CREATE',{reason:'stock',ownerId:admin.id,productId:sku.id,quoteScope:'specific',dimensions:'ابعاد خاص آزمون',unit:'مترمربع',quantity:'4'});
      const needDoc=await document(tx,catalogNeed.id), selection=[{inquiryId:marketLine.id,offerId,quantity:'4'}];
      assert.equal(quoteMatch(marketLine.data,needDoc.data),'general');
      assert.equal(quoteMatch({...marketLine.data,productId:'other'},needDoc.data),null);checks++;
      const continueInput={documentId:needDoc.id,expectedVersion:needDoc.version,quantity:'4',selection,destinationReviewed:true};
      await expect(command('INQUIRY_CONTINUE',continueInput),'GENERAL_QUOTE_REVIEW_REQUIRED');
      assert.equal((await document(tx,needDoc.id)).version,needDoc.version); // Failed compound command rolls back selection too.
      assert.equal(await tx.purchasingDocument.count({where:{parentId:needDoc.id,kind:'REQUEST'}}),0);checks++;
      const continueKey=randomUUID(), confirmedInput={...continueInput,technicalConfirmed:true,technicalConfirmation:'کارخانه اجرای همین قیمت برای ابعاد این نیاز را تأیید کرد'};
      const preserved=await command('INQUIRY_CONTINUE',confirmedInput,actor,continueKey);
      const preservedDoc=await document(tx,preserved.id);assert.equal(preserved.kind,'REQUEST');assert.equal(preservedDoc.data.inquirySelection[0].specReview.sourceSpecKey,marketLine.data.specKey);
      assert.deepEqual(await command('INQUIRY_CONTINUE',confirmedInput,actor,continueKey),preserved);
      assert.equal(await tx.purchasingDocument.count({where:{parentId:needDoc.id,kind:'REQUEST'}}),1);checks++;
      assert.equal(await tx.purchasingEvent.count({where:{documentId:needDoc.id,action:'INQUIRY_SELECT'}}),1);
      assert.equal(await tx.purchasingEvent.count({where:{documentId:needDoc.id,action:'INQUIRY_CONVERT'}}),1);checks++;
      assert.equal(await tx.purchasingLink.count({where:{targetId:preserved.id,purpose:'ALLOCATION'}}),0);checks++;
      const continuedOrder=await command('ORDER',{requestId:preserved.id,stone:preservedDoc.data.stone,unit:preservedDoc.data.unit,quantity:'4',demandQuantity:'4',supplierId:supplier.supplier.id,price:'777',route:'warehouse'});
      assert.equal((await document(tx,continuedOrder.id)).data.price,'777');checks++;
      // Contract picker search is scoped on the server, including foreign-number searches.
      const pickerPrefix=`QA-PICK-${token}`;
      const buyerUser=await tx.user.create({data:{username:`qa-buyer-${token}`,email:`buyer-${token}@example.invalid`,password:'unused',role:'USER',firstName:'آزمایش',lastName:'مسئول خرید'}});
      const managerUser=await tx.user.create({data:{username:`qa-manager-${token}`,email:`manager-${token}@example.invalid`,password:'unused',role:'MANAGER',firstName:'آزمایش',lastName:'مدیریت'}});
      const foreignSeller=await tx.user.create({data:{username:`qa-other-seller-${token}`,email:`other-seller-${token}@example.invalid`,password:'unused',role:'SALES',firstName:'آزمایش',lastName:'فروشنده دیگر'}});
      await tx.workspacePermission.create({data:{userId:buyerUser.id,workspace:'purchasing',permissionLevel:'edit',grantedBy:admin.id}});
      const pickerContracts:Array<{id:string;contractNumber:string}>=[];
      for(const [index,sellerId] of [user.id,foreignSeller.id].entries())pickerContracts.push(await tx.salesContract.create({data:{contractNumber:`${pickerPrefix}-${index}`,title:'Picker role QA',titlePersian:'آزمایش دسترسی انتخاب قرارداد',content:'',status:'APPROVED',customerId:customer.id,departmentId:department.id,createdBy:sellerId,responsibleSellerId:sellerId}}));
      const salesRows=await purchasingLookups({id:user.id,role:user.role},pickerPrefix,'contracts','',tx) as any[];
      assert.deepEqual(salesRows.map(r=>r.id),[pickerContracts[0].id]);checks++;
      assert.equal((await purchasingLookups({id:user.id,role:user.role},pickerContracts[1].contractNumber,'contracts','',tx)).length,0);checks++;
      for(const reader of [actor,{id:managerUser.id,role:managerUser.role},{id:buyerUser.id,role:buyerUser.role}]){
        const rows=await purchasingLookups(reader,pickerPrefix,'contracts','',tx) as any[];
        assert.deepEqual(new Set(rows.map(r=>r.id)),new Set(pickerContracts.map(c=>c.id)));checks++;
      }
      for(let index=2;index<23;index++) await tx.salesContract.create({data:{contractNumber:`${pickerPrefix}-${index}`,title:'Page QA',titlePersian:'آزمایش صفحه‌بندی',content:'',status:'APPROVED',customerId:customer.id,departmentId:department.id,createdBy:user.id,responsibleSellerId:user.id}});
      await tx.salesContract.update({where:{id:pickerContracts[0].id},data:{updatedAt:new Date('2099-01-01T00:00:00Z')}});
      const sellerReader={id:user.id,role:user.role};
      const contractFirstPage=await purchasingContractPage(sellerReader,pickerPrefix,1,tx),contractSecondPage=await purchasingContractPage(sellerReader,pickerPrefix,2,tx);
      assert.equal(contractFirstPage.total,22);assert.equal(contractFirstPage.items.length,20);assert.equal(contractSecondPage.items.length,2);
      assert.equal(contractFirstPage.items[0].id,pickerContracts[0].id);
      assert.equal(new Set([...contractFirstPage.items,...contractSecondPage.items].map(item=>item.id)).size,22);
      assert.equal([...contractFirstPage.items,...contractSecondPage.items].some(item=>item.id===pickerContracts[1].id),false);checks++;
      assert.equal((await purchasingContractPage(actor,pickerPrefix,1,tx)).total,23);checks++;
      const taskTag=`وظیفه آزمایش ${token}`;
      await tx.purchasingDocument.createMany({data:Array.from({length:501},(_,index)=>({kind:'INQUIRY',ownerId:admin.id,creatorId:admin.id,createdAt:new Date('2000-01-01T00:00:00Z'),updatedAt:new Date(Date.UTC(2000,0,1,0,0,index)),data:{stone:taskTag,reason:'stock',unit:'مترمربع',offers:[]}}))});
      const firstTasks=await purchasingTaskPage(actor,taskTag,1,tx),lastTasks=await purchasingTaskPage(actor,taskTag,26,tx);
      assert.equal(firstTasks.total,501);assert.equal(firstTasks.items.length,20);assert.equal(lastTasks.items.length,1);
      assert.equal((await purchasingTaskPage(sellerReader,taskTag,1,tx)).total,0);
      assert(new Date(firstTasks.items[0].document.updatedAt)>new Date(lastTasks.items[0].document.updatedAt));checks++;
      // All rows, events, policies, notifications and outbox work stay invisible and roll back.
      throw rollback;
    }, { timeout: 90000, maxWait: 10000 });
  } catch (error) { if (error !== rollback) throw error; }
  console.log(`Purchasing integration: ${checks} checks passed; transaction rolled back.`);
}
async function freshInquiryWithBusyAllocationGraph() {
  let release!: () => void;
  const finished = new Promise<void>(resolve => { release = resolve; });
  let acquired!: () => void;
  const locked = new Promise<void>(resolve => { acquired = resolve; });
  const allocationTransaction = database.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sabalan-purchasing-v1'))`;
    acquired();
    await finished;
  }, { timeout: 20_000 });
  try {
    await Promise.race([locked, allocationTransaction]);
    await assert.rejects(database.$transaction(async tx => {
      const creator = await tx.user.findFirstOrThrow({ where: { role: 'ADMIN', isActive: true } });
      const token = randomUUID();
      const owner = await tx.user.create({ data: {
        username: `qa-inquiry-owner-${token}`, email: `qa-inquiry-owner-${token}@example.invalid`,
        firstName: 'آزمایش', lastName: 'خرید', password: 'unused', role: 'MANAGER',
      } });
      const input = {
        reason: 'stock',
        ownerId: owner.id,
        lines: Array.from({ length: 100 }, (_, index) => ({ stone: `سنگ ${index}`, unit: 'تن', quantity: '1' })),
      };
      const receipt = await run(tx, creator, token, 'INQUIRY_START', input) as { id: string };
      assert.deepEqual(await run(tx, creator, token, 'INQUIRY_START', input), receipt);
      const group = await document(tx, receipt.id);
      const lines = await tx.purchasingDocument.findMany({ where: { parentId: group.id }, orderBy: { number: 'asc' } });
      assert.equal(lines.length, 100);
      assert.equal(new Set(lines.map(line => line.number)).size, 100);
      assert.deepEqual(group.data.lineIds, lines.map(line => line.id));
      const ids = lines.map(line => line.id);
      assert.equal(await tx.purchasingEvent.count({ where: { documentId: { in: ids }, previousHash: null, action: 'CREATED' } }), 100);
      const duties = await tx.crossWorkspaceDuty.findMany({
        where: { sourceType: 'PURCHASING_INQUIRY', sourceId: { in: ids }, currentAssigneeUserId: owner.id },
        select: { id: true },
      });
      const dutyIds = duties.map(duty => duty.id);
      assert.equal(dutyIds.length, 100);
      assert.equal(await tx.crossWorkspaceDutyAssignmentHistory.count({ where: { dutyId: { in: dutyIds }, sequence: 1, assignedUserId: owner.id } }), 100);
      assert.equal(await tx.crossWorkspaceDutyAuditVersion.count({ where: { dutyId: { in: dutyIds }, version: 1, eventCode: 'ASSIGNED' } }), 100);
      throw rollback;
    }, { timeout: 15_000 }), error => error === rollback);
  } finally {
    release();
    await allocationTransaction;
  }
}

void execute().then(freshInquiryWithBusyAllocationGraph)
  .catch(error => { console.error(error); process.exitCode = 1; }).finally(() => database.$disconnect());
