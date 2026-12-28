'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FaBoxOpen, FaClipboardCheck, FaMapMarkerAlt, FaTimes, FaTruck } from 'react-icons/fa';
import {
  ErpButton, ErpCheckbox, ErpEmptyState, ErpField, ErpInlineState, ErpGlassWorkflowProgress,
  ErpSearchableSelect, ErpSection, ErpSheet, ErpSkeleton, ErpSummaryGrid,
} from '@/components/erp';
import { userFacingError } from '@/features/dispatch/userFacingError';
import { LogisticsPage } from '@/features/logistics/LogisticsWorkspace';
import { projectReturnDriverLabel, projectReturnVisitApi, type ProjectReturnVisit } from './projectReturnVisitApi';
import { findProjectReturnProduct, projectReturnReceiptApi, projectReturnReceiptHref, type ProjectReturnProduct, type ProjectReturnReceiptDetails } from './projectReturnReceiptApi';
import { StoneReturnLookup } from './StoneReturnLookup';
import { ProjectReturnMeasurement, ProjectReturnWidth } from './ProjectReturnMeasurement';
import { damagedProjectReturnAreaLabel, healthyProjectReturnAreaLabel, projectReturnQuantityFacts } from './projectReturnAreaFacts';
import { emptyProjectReturnQuantity, projectReturnMeasurements, resolveProjectReturnArea, projectReturnQuantityDraft, type ProjectReturnQuantityDraft } from './projectReturnQuantity';
import { displayStoneReturnQuantity, stoneReturnUnitLabels, type StoneReturnOption } from './stoneReturnApi';

const listHref = '/dashboard/logistics/returns';
const steps = [
  { id: 1, label: 'راننده و خودرو', icon: FaTruck },
  { id: 2, label: 'مشتری و پروژه', icon: FaMapMarkerAlt },
  { id: 3, label: 'محصول و مقدار', icon: FaBoxOpen },
  { id: 4, label: 'بازبینی و نهایی‌سازی', icon: FaClipboardCheck },
];

type ProductOption = StoneReturnOption & ProjectReturnProduct;
type Condition = 'healthy' | 'damaged';
type SelectionChange = { kind: 'customer'; customer: StoneReturnOption | null } | { kind: 'project'; id: string };
type Item = { product: ProductOption; healthy: ProjectReturnQuantityDraft; damaged: ProjectReturnQuantityDraft; hasDamage: boolean; manualWidth: string };

const productOption = (product: ProjectReturnProduct): ProductOption => ({
  ...product, id: JSON.stringify([product.productId, product.unit, product.configurationKey]), label: product.productName,
  description: [
    product.productCode, stoneReturnUnitLabels[product.unit] ?? product.unit,
    product.suggestedWidthMeters && `عرض مادر ${product.suggestedWidthMeters} متر`,
    ...(product.productDetails?.tools ?? []), ...(product.productDetails?.finishings ?? []),
  ].filter(Boolean).join(' · '),
});

export function ProjectReturnIntake({ visitId, revision, onRevised, onClose }: {
  visitId?: string;
  revision?: ProjectReturnReceiptDetails;
  onRevised?: (receipt: ProjectReturnReceiptDetails) => void;
  onClose?: () => void;
}) {
  const router = useRouter();
  const firstStep = revision || visitId ? 2 : 1;
  const [step, setStep] = useState(firstStep);
  const [visits, setVisits] = useState<ProjectReturnVisit[] | undefined>(revision?.visit ? [revision.visit] : undefined);
  const [visit, setVisit] = useState<ProjectReturnVisit | null>(revision?.visit ?? null);
  const [customer, setCustomer] = useState<StoneReturnOption | null>(revision ? { id: revision.customerId, label: revision.customerName } : null);
  const [projects, setProjects] = useState<StoneReturnOption[]>(revision?.version.projects.map(project => ({ id: project.projectId, label: project.projectName })) ?? []);
  const [items, setItems] = useState<Item[]>(revision?.version.items.map(item => ({
    product: productOption({ ...item, suggestedWidthMeters: item.productDetails?.motherWidthMeters }),
    healthy: projectReturnQuantityDraft(item.unit, item.healthyQuantity, item.healthyCalculation),
    damaged: projectReturnQuantityDraft(item.unit, item.damagedQuantity, item.damagedCalculation),
    hasDamage: Number(item.damagedQuantity) > 0,
    manualWidth: item.configurationKey ? item.effectiveWidthMeters ?? '' : '',
  })) ?? []);
  const [selectionChange, setSelectionChange] = useState<SelectionChange>();
  const [loadingError, setLoadingError] = useState('');
  const [error, setError] = useState('');
  const [validationError, setValidationError] = useState('');
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const busy = useRef(false);
  const onProjects = useCallback(async () => {
    if (!customer) return [];
    return projectReturnReceiptApi.projects(customer.id);
  }, [customer]);
  const onProducts = useCallback(async (search: string): Promise<ProductOption[]> => {
    if (!customer || !projects.length) return [];
    return (await projectReturnReceiptApi.products(customer.id, projects.map(project => project.id), search)).map(productOption);
  }, [customer, projects]);

  const resolvedItems = items.map(item => ({
    product: item.product,
    ...projectReturnMeasurements(item.product, item.manualWidth, item.healthy,
      item.hasDamage ? item.damaged : emptyProjectReturnQuantity()),
  }));

  useEffect(() => {
    if (revision) return;
    let current = true;
    setLoadingError('');
    void projectReturnVisitApi.list().then(response => {
      if (!current) return;
      if (!response.capabilities.canCancel) {
        setLoadingError('مجوز ثبت مرجوعی لازم است.');
        return;
      }
      const rows = response.data.filter(row => row.projectReturnStatus === 'AWAITING_RECEIPT');
      setVisits(rows);
      setVisit(rows.find(row => row.id === visitId) ?? null);
    }).catch(reason => {
      if (current) setLoadingError(userFacingError(reason, 'دریافت ورودهای مرجوعی ناموفق بود.'));
    });
    return () => { current = false; };
  }, [visitId, retry, revision]);

  function selectCustomer(next: StoneReturnOption | null) {
    if (customer?.id === next?.id) return;
    const change: SelectionChange = { kind: 'customer', customer: next };
    if (projects.length || items.length) setSelectionChange(change);
    else applySelectionChange(change);
  }

  function addProject(project: StoneReturnOption | null) {
    if (!project || projects.some(row => row.id === project.id)) return;
    setItems(rows => rows.map(row => ({ ...row, manualWidth: '' })));
    setProjects(rows => rows.some(row => row.id === project.id) ? rows : [...rows, project]);
  }

  function removeProject(id: string) {
    const change: SelectionChange = { kind: 'project', id };
    if (items.length) setSelectionChange(change);
    else applySelectionChange(change);
  }

  function applySelectionChange(change: SelectionChange) {
    if (change.kind === 'customer') {
      setCustomer(change.customer);
      setProjects([]);
    } else {
      setProjects(rows => rows.filter(row => row.id !== change.id));
    }
    setItems([]);
    setValidationError('');
    setSelectionChange(undefined);
  }

  function addProduct(product: ProductOption | null) {
    if (!product) return;
    setItems(rows => rows.some(row => row.product.id === product.id)
      ? rows.map(row => row.product.id === product.id ? { ...row, product, manualWidth: '' } : row)
      : [...rows, { product, healthy: emptyProjectReturnQuantity(), damaged: emptyProjectReturnQuantity(), hasDamage: false, manualWidth: '' }]);
    setValidationError('');
  }

  function updateQuantity(id: string, condition: Condition, draft: ProjectReturnQuantityDraft) {
    setItems(rows => rows.map(row => row.product.id === id ? { ...row, [condition]: draft } : row));
  }

  async function advance() {
    setValidationError('');
    setError('');
    if (step >= 3) {
      if (items.some(item => !item.product.configurationKey)) {
        setValidationError('مشخصات سنگ هر قلم را از فهرست محصولات انتخاب کنید.');
        return;
      }
      const invalidWidth = resolvedItems.find(item => item.requiresWidth && item.widthMeters === null);
      if (invalidWidth) {
        setValidationError(`عرض مادر «${invalidWidth.product.productName}» باید بزرگ‌تر از صفر باشد.`);
        return;
      }
      const incomplete = resolvedItems.find(item => !item.healthy || !item.damaged
        || (item.healthy.value === '0' && item.damaged.value === '0'));
      if (incomplete) {
        setValidationError(`برای «${incomplete.product.productName}» مقدار سالم یا آسیب‌دیدهٔ معتبر وارد کنید.`);
        return;
      }
      const invalidArea = resolvedItems.find(({ product, widthMeters, healthy, damaged }) =>
        product.unit === 'meter' && widthMeters !== null && [healthy, damaged].some(quantity =>
          quantity && resolveProjectReturnArea(quantity.value, product.unit, widthMeters) === null));
      if (invalidArea) {
        setValidationError(`مساحت «${invalidArea.product.productName}» از محدودهٔ قابل ثبت بیشتر است.`);
        return;
      }
    }
    if (step === 2 && customer && items.length) {
      if (busy.current) return;
      busy.current = true;
      setPending(true);
      try {
        const projectIds = projects.map(project => project.id);
        const refreshed = await Promise.all(items.map(async item => {
          // A receipt predating configuration choices is presented for explicit reselection.
          if (!item.product.configurationKey) return item;
          const product = await findProjectReturnProduct(customer.id, projectIds, item.product);
          // Older area receipts predate mother-width configurations. Keep the
          // entered quantities and require explicit reselection if the key changed.
          if (!product && item.product.unit === 'squareMeter') {
            return { ...item, product: productOption({ ...item.product, configurationKey: undefined,
              productDetails: undefined, suggestedWidthMeters: null }), manualWidth: '' };
          }
          return product ? {
            ...item, product: productOption(product),
            manualWidth: product.suggestedWidthMeters ? '' : item.manualWidth,
          } : null;
        }));
        if (refreshed.some(item => !item)) {
          setValidationError('محصول قبلی در پروژه‌ها و قرارداد انتخاب‌شده پیدا نشد. پروژه یا محصول را دوباره انتخاب کنید.');
        }
        setItems(refreshed.filter((item): item is Item => item !== null));
        setStep(3);
      } catch (reason) {
        setError(userFacingError(reason, 'دریافت اطلاعات محصول ناموفق بود. دوباره تلاش کنید.'));
      } finally {
        busy.current = false;
        setPending(false);
      }
      return;
    }
    if (step < 4) {
      setStep(step + 1);
      return;
    }
    if (busy.current || !visit || !customer || !projects.length || !items.length) return;
    busy.current = true;
    setPending(true);
    try {
      const input: Parameters<typeof projectReturnReceiptApi.submit>[0] = {
        visitId: visit.id, customerId: customer.id, projectIds: projects.map(project => project.id),
        items: resolvedItems.flatMap(({ product, widthMeters, healthy, damaged }) => healthy && damaged ? [{
          productId: product.productId, unit: product.unit,
          ...(widthMeters && { effectiveWidthMeters: widthMeters }),
          configurationKey: product.configurationKey,
          ...(healthy.calculation ? { healthyCalculation: healthy.calculation } : { healthyQuantity: healthy.value }),
          ...(damaged.calculation ? { damagedCalculation: damaged.calculation } : { damagedQuantity: damaged.value }),
        }] : []),
      };
      if (revision) {
        const changed = await projectReturnReceiptApi.edit(revision.id, revision.version.id, input);
        onRevised?.(changed);
      } else {
        const receipt = await projectReturnReceiptApi.submit(input);
        router.replace(projectReturnReceiptHref(receipt.id));
      }
      return;
    } catch (reason) {
      const status = (reason as { response?: { status?: number } }).response?.status;
      setUncertain(!status || status >= 500);
      setError(userFacingError(reason, 'ثبت رسید ناموفق بود. دوباره تلاش کنید.'));
      busy.current = false;
      setPending(false);
    }
  }

  const nextDisabled = step === 1 ? !visit : step === 2 ? !projects.length : step === 3 ? !items.length : false;
  const contents = loadingError ? <ErpInlineState kind="error" title={loadingError}
      action={{ label: 'تلاش دوباره', onClick: () => setRetry(value => value + 1) }} />
      : !visits ? <ErpSkeleton label="دریافت ورودهای مرجوعی" />
      : visitId && !visit ? <ErpInlineState kind="stale" title="این مراجعه دیگر در انتظار دریافت مرجوعی نیست."
        action={{ label: 'بازگشت به صف مرجوعی', href: listHref }} />
      : !visits.length ? <ErpEmptyState title="ورود در انتظار تحویل مرجوعی وجود ندارد" />
      : <div className="space-y-4">
        <ErpGlassWorkflowProgress disabled={pending || uncertain}
          onStepClick={target => {
            if (pending || uncertain || target >= step) return;
            setStep(target);
            setValidationError('');
            setError('');
          }}
          steps={steps.slice(firstStep - 1).map(item => ({ ...item, disabled: item.id > step,
            disabledReason: item.id > step ? 'ابتدا مرحلهٔ جاری را تکمیل کنید.' : undefined }))} currentStep={step} ariaLabel="مراحل دریافت مرجوعی پروژه" />
        <ErpSection>
          {step === 1 && <ErpField label="راننده و خودرو" required>
            <ErpSearchableSelect value={visit?.id ?? ''} required
              onChange={event => setVisit(visits.find(row => row.id === event.target.value) ?? null)}>
              <option value="">انتخاب راننده و خودرو</option>
              {visits.map(row => <option key={row.id} value={row.id}>{projectReturnDriverLabel(row)}</option>)}
            </ErpSearchableSelect>
          </ErpField>}
          {step === 2 && <div className="space-y-3">
            {visitId && visit && <p className="break-words text-sm sds-text-secondary">{projectReturnDriverLabel(visit)}</p>}
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <StoneReturnLookup label="مشتری" placeholder="انتخاب مشتری" selected={customer}
                onChange={selectCustomer} fetchOptions={projectReturnReceiptApi.customers} required disabled={pending} />
              <StoneReturnLookup key={customer?.id} label="پروژه‌ها" placeholder="انتخاب پروژه" selected={null}
                onChange={addProject} fetchOptions={onProjects} excludedIds={projects.map(project => project.id)}
                enabled={Boolean(customer)} disabled={pending || projects.length >= 50} />
            </div>
            {projects.length > 0 && <ul className="flex flex-wrap gap-2" aria-label="پروژه‌های انتخاب‌شده">
              {projects.map(project => <li key={project.id} className="min-w-0">
                <ErpButton label={`حذف ${project.label}`} icon={FaTimes} variant="soft" disabled={pending}
                  onClick={() => removeProject(project.id)} />
              </li>)}
            </ul>}
          </div>}
          {step === 3 && <div className="space-y-4">
            <StoneReturnLookup label="محصول" placeholder="جست‌وجوی محصول پروژه" selected={null} onChange={addProduct}
              fetchOptions={onProducts} excludedIds={items.map(item => item.product.id)} disabled={items.length >= 100} />
            {items.map((item, index) => {
              const { product } = item;
              const { widthMeters, requiresWidth } = resolvedItems[index];
              return <ErpSection key={product.id} title={product.productName} description={product.description}
                actions={[{ label: 'حذف محصول', tone: 'danger', onClick: () => {
                  setItems(rows => rows.filter(row => row.product.id !== product.id));
                  setValidationError('');
                } }]}>
                <ProjectReturnWidth recorded={product.suggestedWidthMeters}
                  requested={product.productDetails?.requestedWidthMeters} requiresWidth={requiresWidth}
                  manual={item.manualWidth} validate={Boolean(validationError)} onChange={manualWidth =>
                    setItems(rows => rows.map(row => row.product.id === product.id ? { ...row, manualWidth } : row))} />
                {!product.configurationKey && <StoneReturnLookup<ProductOption> label="مشخصات سنگ" placeholder="انتخاب مشخصات سنگ"
                  selected={null} disabled={pending} excludedIds={items.map(row => row.product.id)}
                  fetchOptions={async search => (await onProducts(search || product.productCode))
                    .filter(option => option.productId === product.productId && option.unit === product.unit)}
                  onChange={option => option && setItems(rows => rows.map(row => row.product.id === product.id
                    ? { ...row, product: option } : row))} />}
                <div className="mt-3 grid min-w-0 gap-4 sm:grid-cols-2">
                  <ProjectReturnMeasurement label="مقدار سالم" productName={product.productName} unit={product.unit}
                    draft={item.healthy} widthMeters={widthMeters} areaLabel={healthyProjectReturnAreaLabel} onChange={draft => updateQuantity(product.id, 'healthy', draft)} validate={Boolean(validationError)} />
                  <div className="space-y-2">
                    <ErpCheckbox label="آسیب‌دیده دارد" checked={item.hasDamage}
                      onChange={event => setItems(rows => rows.map(row => row.product.id === product.id
                        ? { ...row, hasDamage: event.target.checked } : row))} />
                    {item.hasDamage && <ProjectReturnMeasurement label="مقدار آسیب‌دیده" productName={product.productName} unit={product.unit}
                      draft={item.damaged} widthMeters={widthMeters} areaLabel={damagedProjectReturnAreaLabel}
                      onChange={draft => updateQuantity(product.id, 'damaged', draft)} validate={Boolean(validationError)} />}
                  </div>
                </div>
              </ErpSection>;
            })}
            {validationError && <ErpInlineState kind="error" title={validationError} />}
          </div>}
          {step === 4 && visit && customer && <div className="space-y-4">
            <ErpSummaryGrid columns={2} items={[
              { label: 'راننده و خودرو', value: projectReturnDriverLabel(visit) },
              { label: 'مشتری', value: customer.label },
              { label: 'پروژه‌ها', value: projects.map(project => project.label).join('، ') },
            ]} />
            {resolvedItems.map(({ product, widthMeters, healthy, damaged }) => healthy && damaged && <ErpSection key={product.id}
              title={product.productName} description={product.description}>
              <ErpSummaryGrid columns={2} items={[
                ...projectReturnQuantityFacts({
                  unit: product.unit, healthyQuantity: healthy.value, damagedQuantity: damaged.value,
                  healthyCalculation: healthy.calculation, damagedCalculation: damaged.calculation,
                  healthyAreaSquareMeters: resolveProjectReturnArea(healthy.value, product.unit, widthMeters),
                  damagedAreaSquareMeters: resolveProjectReturnArea(damaged.value, product.unit, widthMeters),
                }),
                ...(widthMeters && !product.suggestedWidthMeters
                  ? [{ label: 'عرض مادر', value: displayStoneReturnQuantity(widthMeters, 'متر') }] : []),
                ...(product.productDetails?.requestedWidthMeters
                  ? [{ label: 'عرض محصول سفارشی', value: displayStoneReturnQuantity(product.productDetails.requestedWidthMeters, 'متر') }] : []),
              ]} />
            </ErpSection>)}
          </div>}
          {error && <ErpInlineState kind="error" title={error} />}
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            {revision && <ErpButton label="بازگشت به رسید" variant="ghost" disabled={pending} onClick={onClose} />}
            {step > firstStep && <ErpButton label="مرحله قبل" variant="ghost" disabled={pending || uncertain} onClick={() => {
              setStep(step - 1); setValidationError(''); setError('');
            }} />}
            <ErpButton label={pending ? 'در حال ثبت…' : uncertain ? 'تلاش دوباره برای ثبت' : step === 4 ? revision ? 'ثبت اصلاح' : 'ثبت نهایی دریافت' : 'مرحله بعد'}
              tone="primary" disabled={pending || nextDisabled} onClick={() => void advance()} />
          </div>
        </ErpSection>
        <ErpSheet open={Boolean(selectionChange)} onClose={() => setSelectionChange(undefined)} appearance="form" presentation="modal"
          title={selectionChange?.kind === 'customer' ? 'تغییر مشتری' : 'حذف پروژه'} footer={<>
            <ErpButton label="بازگشت" variant="ghost" onClick={() => setSelectionChange(undefined)} />
            <ErpButton label={selectionChange?.kind === 'customer' ? 'تأیید تغییر مشتری' : 'تأیید حذف پروژه'}
              tone="danger" onClick={() => selectionChange && applySelectionChange(selectionChange)} />
          </>}>
          <p>{selectionChange?.kind === 'customer'
            ? 'با تغییر مشتری، پروژه‌ها، محصولات و مقدارهای واردشده در این فرم پاک می‌شوند.'
            : 'با حذف پروژه، محصولات و مقدارهای واردشده در این فرم پاک می‌شوند.'}</p>
        </ErpSheet>
      </div>;
  return <LogisticsPage title={revision ? 'ویرایش مرجوعی پروژه' : 'ثبت دریافت مرجوعی پروژه'}
    backHref={revision ? projectReturnReceiptHref(revision.id) : listHref}>{contents}</LogisticsPage>;
}
