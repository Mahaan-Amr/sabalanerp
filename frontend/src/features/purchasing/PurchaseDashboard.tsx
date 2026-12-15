'use client';
import {purchaseText,purchaseTitle} from './presentation';
import {purchaseMetrics} from './purchaseMetrics';
import {useEffect,useState} from 'react';
import {FaClipboardList,FaTruck,FaBoxOpen,FaPlus,FaHistory,FaUsers,FaCalculator} from 'react-icons/fa';
import {ErpButton,ErpSegmentedControl,ErpCard,ErpEmptyState,ErpField,ErpInput,ErpInlineState,ErpLoading,ErpWorkspaceLanding,ErpWorkspaceLandingHeader,ErpWorkspaceLandingGroups,ErpShortcutGroup,ErpMetricGrid,ErpPagination,ErpSection} from '@/components/erp';
import {purchasingAPI,purchaseError,type ContractOption,type PurchaseDocument,type PurchaseWorkspace} from './api';
const fa=(v:unknown)=>String(v??'—').replace(/[0-9]/g,d=>'۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
export function PurchaseDashboard({workspace,onStart,onStartContract,onContinue}:{workspace:PurchaseWorkspace;onStart:()=>void;onStartContract:(contract:ContractOption)=>void;onContinue:(doc:PurchaseDocument,action:string)=>void}) {
  const [contracts,setContracts]=useState<ContractOption[]>([]),[search,setSearch]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(true);
  const [panel,setPanel]=useState<'tasks'|'contracts'>('tasks');
  const [taskSearch,setTaskSearch]=useState(''),[taskPage,setTaskPage]=useState(1),[tasks,setTasks]=useState<{document:PurchaseDocument;status:string;action:string}[]>([]),[taskTotal,setTaskTotal]=useState(0),[taskError,setTaskError]=useState(''),[taskLoading,setTaskLoading]=useState(true);
  const [contractPage,setContractPage]=useState(1),[contractTotal,setContractTotal]=useState(0);
  const access=workspace.access;
  const taskPages=Math.max(1,Math.ceil(taskTotal/20)),currentTaskPage=Math.min(taskPage,taskPages);
  useEffect(()=>{let active=true;setTaskLoading(true);const timer=setTimeout(()=>{void purchasingAPI.taskPage(taskSearch,taskPage).then(r=>{if(active){setTasks(r.data.data.items);setTaskTotal(r.data.data.total);setTaskPage(r.data.data.page);setTaskError('');}}).catch(e=>{if(active)setTaskError(purchaseError(e));}).finally(()=>{if(active)setTaskLoading(false);});},200);return()=>{active=false;clearTimeout(timer);};},[taskSearch,taskPage,workspace]);
  useEffect(()=>{if(!access.requester){setLoading(false);return;}let active=true;const timer=setTimeout(()=>{setLoading(true);void purchasingAPI.contractPage(search,contractPage).then(r=>{if(active){setContracts(r.data.data.items);setContractTotal(r.data.data.total);setContractPage(r.data.data.page);setError('');}}).catch(e=>{if(active)setError(purchaseError(e));}).finally(()=>{if(active)setLoading(false);});},200);return()=>{active=false;clearTimeout(timer);};},[search,contractPage,access.requester]);
  const inquiryRegister = { label: 'استعلام‌های ثبت‌شده', href: '/dashboard/purchasing/inquiries', icon: FaClipboardList };
  const shortcut = (section: string, label: string, icon: typeof FaPlus) => ({
    href: `/dashboard/purchasing/${section}`, label, icon,
  });
  return <ErpWorkspaceLanding fill>
    <ErpWorkspaceLandingHeader title="داشبورد خرید"
      primaryAction={access.requester ? { label: 'استعلام جدید', icon: FaPlus, onClick: onStart } : inquiryRegister}
      secondaryActions={access.requester ? [inquiryRegister] : []} />
    <ErpWorkspaceLandingGroups>
      <ErpShortcutGroup title="پیگیری خرید" items={[
        shortcut('requests', 'درخواست‌های خرید', FaClipboardList),
        ...(access.all ? [shortcut('orders', 'سفارش‌های خرید', FaBoxOpen), shortcut('receipts', 'دریافت بار', FaTruck)] : []),
        shortcut('changes', 'تغییر و لغو', FaHistory),
      ]} />
      {(access.all || access.prices) && <ErpShortcutGroup title="سوابق خرید" items={[
        ...(access.all ? [shortcut('suppliers', 'تأمین‌کنندگان', FaUsers), shortcut('inventory', 'بارهای پذیرفته‌شده', FaBoxOpen), shortcut('exchanges', 'تعویض‌ها', FaTruck)] : []),
        ...(access.prices ? [shortcut('finance', 'پیگیری حسابداری', FaCalculator)] : []),
      ]} />}
      <div className="min-w-0 space-y-4 sm:col-span-2">
        <ErpMetricGrid items={purchaseMetrics(workspace)} density="compact" />
        <ErpSegmentedControl appearance="toolbar" value={panel} onChange={setPanel} options={[{value:'tasks',label:'کارهای باز'},...(access.requester?[{value:'contracts' as const,label:access.buyer?'قراردادهای فروش':'قراردادهای من'}]:[])]}/>
    {panel==='tasks'&&<ErpSection title="کارهای باز"><div className="space-y-3"><ErpField label="جست‌وجوی کارهای باز"><ErpInput value={taskSearch} onChange={e=>{setTaskSearch(e.target.value);setTaskPage(1);}} placeholder="سنگ، شماره سند، قرارداد یا مشتری"/></ErpField>{taskError&&<ErpInlineState kind="error" title={taskError}/>} {taskLoading&&<ErpLoading/>} {!taskLoading&&tasks.map(task=><ErpCard key={task.document.id} className="flex flex-wrap items-center justify-between gap-4 p-4"><div className="min-w-0 space-y-1"><h3 className="font-semibold">{purchaseTitle(task.document)}</h3><p className="text-sm text-[var(--sds-text-secondary)]">{fa(task.status)}</p>{task.document.source&&<p className="text-sm text-[var(--sds-text-secondary)]">قرارداد {fa(task.document.source.number)} · {purchaseText(task.document.source.customer)}</p>}</div><ErpButton label={`ادامه ${task.document.number}`} variant="outline" onClick={()=>onContinue(task.document,task.action)}/></ErpCard>)}{!taskLoading&&!taskError&&!tasks.length&&<ErpEmptyState title={taskSearch?'کاری مطابق جست‌وجو پیدا نشد':'کار منتظر اقدام ندارید'}/>}<ErpPagination currentPage={currentTaskPage} totalPages={taskPages} totalItems={taskTotal} itemsPerPage={20} onPageChange={setTaskPage} itemLabel="کار"/></div></ErpSection>}
    {panel==='contracts'&&access.requester&&<ErpSection title={access.buyer?'قراردادهای فروش':'قراردادهای من'}>
      <ErpField label="جست‌وجوی قرارداد"><ErpInput value={search} onChange={e=>{setSearch(e.target.value);setContractPage(1);}} placeholder="شماره قرارداد یا نام مشتری"/></ErpField>
      {error&&<ErpInlineState kind="error" title={error}/>}
      {loading?<ErpLoading/>:contracts.length?<div className="mt-4 space-y-3">{contracts.map(c=><ErpCard key={c.id} className="flex flex-wrap items-center justify-between gap-4 p-4"><div className="min-w-0 space-y-1"><h3 className="font-semibold">قرارداد {fa(c.number)}{c.partner?' · همکار':''}</h3><p>{c.customer}</p><p className="text-sm text-[var(--sds-text-secondary)]">{fa(c.items.length)} قلم</p>{c.sourceError&&<ErpInlineState kind="error" title={c.sourceError}/>}</div><ErpButton label={`انتخاب اقلام قرارداد ${fa(c.number)}`} variant="outline" disabled={Boolean(c.sourceError)||!c.items.length} onClick={()=>onStartContract(c)}/></ErpCard>)}<ErpPagination currentPage={contractPage} totalPages={Math.max(1,Math.ceil(contractTotal/20))} totalItems={contractTotal} itemsPerPage={20} onPageChange={setContractPage} itemLabel="قرارداد"/></div>:<ErpEmptyState title="قراردادی مطابق جست‌وجو پیدا نشد" description="برای نیاز انبار یا استعلام پیش از قرارداد، از «استعلام جدید» استفاده کنید."/>}
    </ErpSection>}
  </div></ErpWorkspaceLandingGroups></ErpWorkspaceLanding>;
}
