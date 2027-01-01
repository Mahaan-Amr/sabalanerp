import { test, expect, type Route } from '@playwright/test';
import { installAccountingSessionFixture } from '../accounting-ledger-e2e/support/accountingSessionFixture';

const reply = (route: Route, data: unknown) => route.fulfill({ json: { success: true, data } });

test('both refresh buttons and a remote allocation refresh the open balances report', async ({page}) => {
  await installAccountingSessionFixture(page);
  let amount = '1000', reads = 0;
  await page.route('**/api/accounting/ledger/customer-accounts/**', route => {
    reads++;
    return reply(route, {
      customerId:'c', profile:{id:'p'}, displayName:'آزمون', capabilities:{}, contracts:[], financialRecords:[],
      receipts:[], refunds:[], treasuryChecks:[], receivables:[], payments:[], openItems:[], activityItems:[],
      netBalanceRials:'1000', receivableRials:'1000', unallocatedCreditRials:'0',
      advanceMovements:[{id:'advance',kind:'CONSUME',originId:'designation',deltaRials:'-'+amount,reservedDeltaRials:'-'+amount,occurredAt:'2026-11-01'}], dispatchTrips:[],
    });
  });
  await page.route('**/api/accounting/ledger/customer-balances*', route => reply(route, {
    page:1, totalPages:1, issues:[], rows:[{id:'one',kind:'invoice',invoiceId:'sale',customerId:'p',
      label:'فاکتور ۱',original:'1000',allocated:String(1000-Number(amount)),remaining:amount,details:[]}],
  }));
  await page.goto('/dashboard/accounting/customer-accounts/p?view=balances');
  const card = page.getByRole('button',{name:/^فاکتورهای تسویه/});
  await expect(card).toHaveAccessibleName(/۱٬۰۰۰ ریال/);
  const refresh = page.getByRole('button',{name:'به‌روزرسانی',exact:true});
  amount='900';
  await refresh.first().click();
  await expect(card).toHaveAccessibleName(/۹۰۰ ریال/);
  const previous=reads;
  amount='800';
  await refresh.last().click();
  await expect(card).toHaveAccessibleName(/۸۰۰ ریال/);
  expect(reads).toBeGreaterThan(previous);
  amount='700';
  await expect(card).toHaveAccessibleName(/۷۰۰ ریال/,{timeout:18000});
});

test('trip reservation shows rial amounts and human labels instead of database keys',async ({page})=>{
  await installAccountingSessionFixture(page);
  await page.route(/\/api\/accounting\/dispatch-candidates(?:\?.*)?$/,route=>reply(route,[{
    id:'case',loadingId:'load',queueTurnId:'turn',status:'ACCEPTED',canManage:true,
    summary:{loadingNumber:'5',driverName:'راننده نمونه'},currentSalesInvoice:{id:'sale',number:'11'},
    waybills:[{id:'bill',number:'12',status:'ISSUED',hasWaybillArtifact:true}],
  }]));
  await page.route('**/api/dispatch-confirmation/capabilities',route=>reply(route,{canManageAccountingCandidates:true}));
  await page.route('**/sales-invoices*',route=>reply(route,{ready:true,documentsComplete:true,
    invoices:[{id:'sale',number:'11',status:'ISSUED',queueTurnId:'turn'}]}));
  const at='2026-11-01', originId='technical-key', actorId='technical-actor';
  const plan={contractId:'c',amountRials:'2000000',order:[originId],shares:['2000000']};
  await page.route('**/sale/reservation',route=>reply(route,{
    editable:true,version:'v',actorNames:{[actorId]:'حسابدار نمونه'},defaults:[plan],
    portions:[{contractId:'c',contractNumber:'101',amountRials:'3000000'}],
    sources:[{originId,at,receiptId:'technical-receipt',currentRials:'2000000',availableRials:'2000000'}],
    movements:[{actorId,originId,id:'m',at,contractId:'c',reference:'technical-ref',deltaRials:'2000000',reason:'رزرو'}],
    history:[{eventHash:'e',actorId,recordedAt:at,payload:{reason:'رزرو',plan:[plan]}}],
  }));
  await page.goto('/dashboard/accounting/dispatch');
  await page.getByRole('button',{name:'جزئیات اقلام و اسناد بارگیری'}).first().click();
  await page.getByRole('button',{name:'رزرو پیش‌دریافت'}).click();
  const dialog=page.getByRole('dialog',{name:/رزرو فاکتور/});
  await expect(dialog).toContainText('حسابدار نمونه');
  await expect(dialog).toContainText('۲٬۰۰۰٬۰۰۰ ریال');
  await expect(dialog).not.toContainText(/technical-|تومان/);
  await expect(dialog.getByRole('textbox',{name:/مبلغ رزرو/})).toHaveValue('۲٬۰۰۰٬۰۰۰');
});

