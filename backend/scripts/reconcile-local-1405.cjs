// Local review only. Never post rows from this workbook.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { Prisma, PrismaClient } = require('@prisma/client')
const XLSX = require('xlsx')
const D = Prisma.Decimal
function amount(s) {
  assert.match(s, /^(?:\d+|\d{1,3}(?:,\d{3})+)$/)
  return BigInt(s.replaceAll(',','')).toString()
}
function parseOpening(md) {
  const table = md.split(/\r?\n/).filter(s=>s.startsWith('|')).map(s=>s.split('|').map(v=>v.trim()))
    .filter(x=>!['نام در سپیدار','---'].includes(x[1]))
  const total = table.pop()
  assert.equal(total?.[1],'**جمع**')
  const rows = table.map(x=>{
    assert.equal(x.length,9)
    const [, ,code,line,id,,dr,cr] = x
    assert.match(code,/^\d+$/)
    assert.match(line,/^\d+$/)
    assert.ok(id)
    const debit = amount(dr), credit = amount(cr)
    assert.notEqual(debit==='0',credit==='0')
    return {code,line,id,debit,credit}
  })
  for (const key of ['line','code','id']) assert.equal(new Set(rows.map(r=>r[key])).size,rows.length,key)
  for (const [key,index] of [['debit',6],['credit',7]])
    assert.equal(rows.reduce((sum,r)=>sum+BigInt(r[key]),0n).toString(),amount(total[index].replaceAll('**','')))
  return rows
}
function review(original,paid,remaining) {
  const delta = new D(original).sub(paid)
  return { over:D.max(0,delta.neg()).toFixed(), mismatch:new D(paid).lt(0) || new D(remaining).lt(0) || !delta.eq(remaining) }
}
module.exports = { parseOpening, review }

async function snapshot(tx) {
  await tx.$executeRaw`SET TRANSACTION READ ONLY`
  const { projectCustomerAccountsPrisma } = require('../src/services/accountingCustomerTreasuryPrisma')
  const [{at}] = await tx.$queryRaw`SELECT now() as at`
  const profiles = await tx.accountingCustomerProfile.findMany({where:{partySourceKind:'CUSTOMER',activeFrom:{lte:at},
    OR:[{activeTo:null},{activeTo:{gt:at}}]},select:{id:true,legalEntityId:true,partySourceId:true}})
  assert.equal(new Set(profiles.map(p=>p.legalEntityId)).size,1,'Requires one local entity')
  assert.equal(new Set(profiles.map(p=>p.partySourceId)).size,profiles.length,'Ambiguous customer')
  const accounts = await projectCustomerAccountsPrisma(tx,{profileIds:profiles.map(p=>p.id),asOf:at})
  const invoices = await tx.accountingFinancialRecord.findMany({
    where:{status:'ISSUED',kind:'INVOICE_CANDIDATE'},
    select:{id:true,systemInvoiceNumber:true,currency:true,amount:true,sepidarAmount:true}
  })
  const legacy = await tx.$queryRaw`
    SELECT r."customerId" customer, c."contractNumber" contract, r."invoiceRecordId" invoice,
      r."originalAmount" original,r."paidAmount" paid,r."remainingAmount" remaining,r.currency,r.status,r.id
    FROM accounting_receivables r LEFT JOIN sales_contracts c ON c.id=r."contractId"
    WHERE r.status <> 'VOIDED' ORDER BY r."remainingAmount" DESC,r.id`
  return {at,accounts,invoices,legacy}
}
function workbook(rows,{at,accounts,invoices,legacy}) {
  const book = XLSX.utils.book_new()
  function sheet(name,headers,items) {
    const data=[headers,...items]
    const s=XLSX.utils.aoa_to_sheet(data)
    s['!cols']=headers.map((_,i)=>({wch:Math.max(...data.map(r=>Math.min(90,String(r[i]).length+5)))}))
    s['!autofilter']={ref:s['!ref']}
    XLSX.utils.book_append_sheet(book,s,name)
  }
  const byId=new Map(accounts.map(a=>[a.profile.id,a]))
  const byCustomer=new Map(accounts.map(a=>[a.profile.partySourceId,a]))
  const issued=new Map(invoices.map(f=>[f.id,f]))
  const net=a=>a ? String(a.receivableRials-a.unallocatedCreditRials) : 'نامشخص'
  const state=f=>!f?.sepidarAmount?'فاقد شاهد':f.amount.eq(f.sepidarAmount)?'برابر':'مغایرت'
  sheet('راهنما',['مبنا','توضیح'],[
    ['زمان UTC',at.toISOString()],['کاربرد','فقط بررسی، بدون مجوز ثبت یا انتقال. مبلغ‌ها به صورت متن دقیق‌اند.'],
    ['افتتاحیه','سند ۴۱ حساب ۱۱۱۲۰۱ در ابتدای ۱۴۰۵. با مانده امروز جمع نشود.'],
    ['مانده پرونده','مانده کل امروز به ریال، مثبت بدهکار و منفی بستانکار. فقط یک بار برای هر پرونده.'],
    ['سپیدار','مقایسه با مبلغ ذخیره‌شده سبلان است. برای تأیید نهایی ریز گردش هم‌تاریخ سپیدار لازم است.'],
    ['سوابق','بخش باز و اضافه پرداخت زیرمجموعه سوابق‌اند. هر ردیف با سند و دریافت متناظر بررسی شود.'],
    ['هم‌پوشانی','قراردادهای مشترک صرفاً نشانه بررسی‌اند. افتتاحیه به قرارداد تخصیص داده نشده است.'],
    ['چک‌ها','بسته چک جداست. رویدادهای وصول، واگذاری و استرداد را دریافت جدید حساب نکنید.']
  ])
  sheet('افتتاحیه',['کد طرف','ردیف سند','شناسه منبع','بدهکار ریال','بستانکار ریال','پرونده فعال','قرارداد مشترک'],rows.map(r=>{
    const a=byId.get(r.id)
    return [r.code,r.line,r.id,r.debit,r.credit,a?'یافت شد':r.id.startsWith('customer:')?'شناسه مشتری، نیازمند بررسی':'نیازمند تطبیق',
      a?legacy.filter(l=>l.customer===a.profile.partySourceId).map(l=>l.contract).join('، '):'']
  }))
  sheet('دفتر جدید',['پرونده','مانده پرونده ریال','کد افتتاحیه'],accounts.map(a=>[a.profile.id,net(a),rows.find(r=>r.id===a.profile.id)?.code||'']))
  const headers=['قرارداد','فاکتور','اصل','پرداخت','مانده','اضافه پرداخت','واحد','کنترل مانده','پرونده','شناسه دریافتنی']
  const all=legacy.map(l=>{
    const x=review(l.original,l.paid,l.remaining)
    return [l.contract,issued.get(l.invoice)?.systemInvoiceNumber||'بررسی شود',l.original.toFixed(),l.paid.toFixed(),l.remaining.toFixed(),x.over,
      l.currency,x.mismatch?'مغایرت':'برابر',byCustomer.get(l.customer)?.profile.id||'نامشخص',l.id]
  })
  sheet('باز',headers,all.filter(r=>new D(r[4]).gt(0)))
  sheet('اضافه پرداخت',headers,all.filter(r=>new D(r[5]).gt(0)))
  sheet('سوابق',headers,all)
  sheet('فاکتورهای صادرشده',['شماره','واحد','سبلان','سپیدار ذخیره‌شده','تطبیق مبلغ','شناسه'],invoices.map(f=>
    [f.systemInvoiceNumber,f.currency,f.amount.toFixed(),f.sepidarAmount?.toFixed()??'',state(f),f.id]))
  return book
}
async function run([input,output]) {
  const url=new URL(process.env.DATABASE_URL)
  assert.equal(url.host,'127.0.0.1:55432')
  assert.equal(url.pathname,'/sabalanerp')
  assert.match(output,/\.xlsx$/)
  const rows=parseOpening(fs.readFileSync(input,'utf8'))
  assert.equal(rows.length,57)
  const db=new PrismaClient()
  try {
    const data=await db.$transaction(snapshot,{isolationLevel:'RepeatableRead',timeout:60000})
    const book=workbook(rows,data)
    fs.writeFileSync(output,XLSX.write(book,{type:'buffer',bookType:'xlsx'}),{flag:'wx'})
    console.log(book.SheetNames.map(n=>[n,book.Sheets[n]['!ref']]))
  } finally { await db.$disconnect() }
}
if (require.main===module) run(process.argv.slice(2)).catch(e=>{ console.error(e.code||e.name); process.exitCode=1 })
