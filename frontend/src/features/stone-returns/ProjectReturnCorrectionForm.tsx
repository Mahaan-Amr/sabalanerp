'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ErpButton, ErpCheckbox, ErpField, ErpInlineState, ErpSection, ErpSearchableSelect } from '@/components/erp';
import { userFacingError } from '@/features/dispatch/userFacingError';
import { ProjectReturnMeasurement, ProjectReturnWidth } from './ProjectReturnMeasurement';
import { damagedProjectReturnAreaLabel, healthyProjectReturnAreaLabel, projectReturnDetailsText } from './projectReturnAreaFacts';
import { emptyProjectReturnQuantity, resolveProjectReturnQuantity, resolveProjectReturnWidth, projectReturnQuantityDraft } from './projectReturnQuantity';
import { projectReturnReceiptApi, type ProjectReturnProduct, type ProjectReturnReceipt } from './projectReturnReceiptApi';
import { StoneReturnLookup } from './StoneReturnLookup';
import type { StoneReturnOption } from './stoneReturnApi';

export function ProjectReturnCorrectionForm({ receipt, onSubmitted }: {
  receipt: ProjectReturnReceipt;
  onSubmitted: () => void;
}) {
  const item = receipt.version.items[0];
  const [projects, setProjects] = useState<StoneReturnOption[]>(() =>
    receipt.version.projects.map(project => ({ id: project.projectId, label: project.projectName })));
  const [healthy, setHealthy] = useState(() => projectReturnQuantityDraft(item.healthyQuantity, item.healthyCalculation));
  const [damaged, setDamaged] = useState(() => projectReturnQuantityDraft(item.damagedQuantity, item.damagedCalculation));
  const [hasDamage, setHasDamage] = useState(Number(item.damagedQuantity) > 0);
  const [manualWidth, setManualWidth] = useState(item.configurationKey ? item.effectiveWidthMeters ?? '' : '');
  const [configurations, setConfigurations] = useState<ProjectReturnProduct[]>([]);
  const [configurationKey, setConfigurationKey] = useState(item.configurationKey ?? '');
  const [loadingWidth, setLoadingWidth] = useState(true);
  const [widthError, setWidthError] = useState('');
  const suggestedWidth = configurations.find(option => option.configurationKey === configurationKey)?.suggestedWidthMeters;
  const widthMeters = suggestedWidth ?? resolveProjectReturnWidth(manualWidth);
  const [pending, setPending] = useState(false);
  const [validate, setValidate] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const listProjects = useCallback(async (query: string) => {
    const options = await projectReturnReceiptApi.projects(receipt.customerId);
    return options.filter(option => !query || `${option.label} ${option.description ?? ''}`.includes(query));
  }, [receipt.customerId]);

  useEffect(() => {
    if (!projects.length) {
      setLoadingWidth(false);
      setConfigurations([]);
      return;
    }
    let current = true;
    setLoadingWidth(true);
    setWidthError('');
    void projectReturnReceiptApi.products(receipt.customerId, projects.map(project => project.id), item.productCode).then(products => {
      if (!current) return;
      const options = products.filter(product => product.productId === item.productId && product.unit === item.unit);
      setConfigurations(options);
      setConfigurationKey(key => options.some(option => option.configurationKey === key) ? key
        : options.length === 1 ? options[0].configurationKey ?? '' : '');
    }).catch(failure => {
      if (current) setWidthError(userFacingError(failure, 'دریافت اطلاعات عرض محصول ناموفق بود.'));
    }).finally(() => {
      if (current) setLoadingWidth(false);
    });
    return () => { current = false; };
  }, [item, projects, receipt.customerId]);

  function changeProjects(next: StoneReturnOption[]) {
    setManualWidth('');
    setProjects(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || loadingWidth || widthError) return;
    setError('');
    setValidate(true);
    if (!projects.length) return setError('حداقل یک پروژهٔ این مشتری را انتخاب کنید.');
    const accepted = resolveProjectReturnQuantity(healthy, item.unit);
    const rejected = resolveProjectReturnQuantity(hasDamage ? damaged : emptyProjectReturnQuantity(), item.unit);
    if (!accepted || !rejected || [accepted.value, rejected.value].every(value => /^0(?:\.0+)?$/.test(value))) {
      return setError('مقدار سالم یا آسیب‌دیده را وارد کنید.');
    }
    if (!configurationKey) return setError('مشخصات سنگ را انتخاب کنید.');
    if (item.unit === 'meter' && !widthMeters) return setError('عرض مادر سنگ باید بزرگ‌تر از صفر باشد.');
    busy.current = true;
    setPending(true);
    try {
      await projectReturnReceiptApi.submitCorrection(receipt.id, {
        expectedVersionId: receipt.version.id, projectIds: projects.map(project => project.id),
        items: [{
          productId: item.productId, unit: item.unit,
          ...(widthMeters && { effectiveWidthMeters: widthMeters }),
          configurationKey,
          ...(accepted.calculation ? { healthyCalculation: accepted.calculation } : { healthyQuantity: accepted.value }),
          ...(rejected.calculation ? { damagedCalculation: rejected.calculation } : { damagedQuantity: rejected.value }),
        }],
      });
      onSubmitted();
    } catch (failure) {
      setError(userFacingError(failure, 'ارسال نسخهٔ اصلاحی ناموفق بود.'));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <ErpSection title="اصلاح مقدار" description={item.productName}>
    <form className="space-y-4" onSubmit={submit} noValidate>
      <StoneReturnLookup label="افزودن پروژه" placeholder="انتخاب پروژهٔ مشتری" selected={null}
        fetchOptions={listProjects} excludedIds={projects.map(project => project.id)} disabled={pending}
        onChange={project => { if (project) changeProjects([...projects, project]); }} />
      {!!projects.length && <ul className="space-y-2">
        {projects.map(project => <li className="flex flex-wrap items-center justify-between gap-2" key={project.id}>
          <span>{project.label}</span>
          <ErpButton type="button" label={`حذف پروژهٔ ${project.label}`} variant="ghost" tone="neutral" disabled={pending}
            onClick={() => changeProjects(projects.filter(option => option.id !== project.id))} />
        </li>)}
      </ul>}
      {configurations.length > 1 && <ErpField label="مشخصات سنگ" required>
        <ErpSearchableSelect aria-label="مشخصات سنگ" placeholder="انتخاب مشخصات سنگ" value={configurationKey} onChange={event => {
          setConfigurationKey(event.target.value);
          setManualWidth('');
        }}>
          <option value="">انتخاب مشخصات سنگ</option>
          {configurations.map(option => <option key={option.configurationKey} value={option.configurationKey}>
            {[option.productName, option.suggestedWidthMeters && `عرض مادر ${option.suggestedWidthMeters} متر`,
              projectReturnDetailsText(option.productDetails)].filter(Boolean).join(' · ')}
          </option>)}
        </ErpSearchableSelect>
      </ErpField>}
      {item.unit === 'meter' && !loadingWidth && <ProjectReturnWidth recorded={suggestedWidth} manual={manualWidth}
        onChange={setManualWidth} validate={validate} />}
      <div className="grid gap-4 md:grid-cols-2">
        <ProjectReturnMeasurement label="مقدار سالم" productName={item.productName} unit={item.unit} draft={healthy}
          widthMeters={widthMeters} areaLabel={healthyProjectReturnAreaLabel}
          onChange={setHealthy} validate={validate} />
        <div className="space-y-2">
          <ErpCheckbox label="آسیب‌دیده دارد" checked={hasDamage} onChange={event => setHasDamage(event.target.checked)} />
          {hasDamage && <ProjectReturnMeasurement label="مقدار آسیب‌دیده" productName={item.productName} unit={item.unit} draft={damaged}
          widthMeters={widthMeters} areaLabel={damagedProjectReturnAreaLabel}
          onChange={setDamaged} validate={validate} />}
        </div>
      </div>
      {(widthError || error) && <ErpInlineState kind="error" title={widthError || error} />}
      <ErpButton type="submit" label={pending ? 'در حال ارسال…' : 'ارسال اصلاح به حسابداری'}
        tone="primary" variant="solid" disabled={pending || loadingWidth || !!widthError} />
    </form>
  </ErpSection>;
}
