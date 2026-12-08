import { useEffect, useRef, useState } from 'react';
import { ErpButton, ErpField, ErpInlineState, ErpInput, ErpSearchableSelect, ErpSheet } from '@/components/erp';
import api from '@/lib/api';
import { configurableGoalsPath, goalDirection, goalUnits, saleKinds, type GoalIndicator, type GoalTemplate } from './configurable-goals-data';
import { errorText } from './presentation';

export function useGoalMutation(saved: () => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const inFlight = useRef(false);
  async function submit(action: () => Promise<unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      await action();
      saved();
    } catch (cause) {
      setError(errorText(cause));
      setStale((cause as {response?: {status?: number}}).response?.status === 409);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return { pending, error, stale, submit };
}

type Product = { id: string; name: string; namePersian: string | null; code: string };
const productLabel = (product: Product) => `${product.namePersian || product.name} · ${product.code}`;
function ProductFilter({ value, disabled, onChange }: {value: string; disabled: boolean; onChange: (id: string) => void}) {
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<{ search: string; products: Product[]; error?: string }>();
  const [selected, setSelected] = useState<Product>();
  const [retry, setRetry] = useState(0);
  const [lookupError, setLookupError] = useState('');
  const chosen = selected?.id === value ? selected : undefined;
  useEffect(() => {
    if (!value || chosen) return;
    const controller = new AbortController();
    setLookupError('');
    void api.get<{ data: Product }>(`/products/${value}`, {signal: controller.signal})
      .then(reply => { if (!controller.signal.aborted) setSelected(reply.data.data); })
      .catch(cause => { if (!controller.signal.aborted) setLookupError(errorText(cause)); });
    return () => controller.abort();
  }, [value, chosen, retry]);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api.get<{ data: Product[] }>('/products', {params: {search: search.trim(), limit: 30}, signal: controller.signal})
        .then(reply => { if (!controller.signal.aborted) setResult({search, products: reply.data.data}); })
        .catch(cause => { if (!controller.signal.aborted) setResult({search, products: [], error: errorText(cause)}); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [search, retry]);
  const matches = result?.search === search ? result.products : [];
  const products = chosen ? [chosen, ...matches.filter(row => row.id !== chosen.id)] : matches;
  const error = result?.search === search ? result.error || lookupError : lookupError;
  return <div className="space-y-2">
    <ErpField label="محصول" required>
      <ErpSearchableSelect value={value} onChange={event => {
        setSelected(products.find(product => product.id === event.target.value));
        onChange(event.target.value);
      }} onSearchChange={setSearch} disabled={disabled} loading={result?.search !== search} filterLocally={false} aria-label="محصول">
        <option value="">انتخاب محصول</option>
        {value && !products.some(row => row.id === value) && <option value={value}>محصول قبلی</option>}
        {products.map(product => <option key={product.id} value={product.id}>{productLabel(product)}</option>)}
      </ErpSearchableSelect>
    </ErpField>
    {error && <ErpInlineState kind="error" title={error} action={{label: 'تلاش دوباره', onClick: () => {setResult(undefined); setRetry(current => current + 1);}}}/>}
  </div>;
}

export function IndicatorEditor({ indicator, templates, close, saved }: {
  indicator?: GoalIndicator; templates: GoalTemplate[]; close: () => void; saved: () => void;
}) {
  const [label, setLabel] = useState(indicator?.label ?? '');
  const [templateKey, setTemplateKey] = useState(indicator?.templateKey ?? '');
  const [filters, setFilters] = useState(indicator?.filters ?? {});
  const {pending, error, stale, submit} = useGoalMutation(saved);
  const locked = pending || stale;
  const template = templates.find(item => item.key === templateKey);
  const categories = Array.from(new Set(templates.map(item => item.category)));
  const setFilter = (key: string, value: string) => setFilters(current => {
    const next = {...current};
    if (value) next[key] = value;
    else delete next[key];
    return next;
  });
  const supported = template?.filters.every(filter => filter === 'saleKind' || filter === 'productId');
  const complete = label.trim() && template && supported && (!template.filters.includes('productId') || filters.productId);
  const save = () => submit(() => {
    const body = {label: label.trim(), templateKey, filters};
    return indicator
      ? api.put(`${configurableGoalsPath}/indicators/${indicator.id}`, {...body, expectedVersion: indicator.version})
      : api.post(`${configurableGoalsPath}/indicators`, body);
  });
  return <ErpSheet open presentation="modal" onClose={close} pending={pending} title={indicator ? 'ویرایش شاخص' : 'شاخص جدید'}
    footer={<ErpButton label={stale ? 'بارگذاری شاخص‌ها' : 'ثبت شاخص'} variant="solid" disabled={pending || (!complete && !stale)} onClick={stale ? saved : save}/>}>
    <div className="space-y-4" dir="rtl">
      <ErpField label="نام شاخص" required><ErpInput value={label} maxLength={120} disabled={locked} onChange={event => setLabel(event.target.value)}/></ErpField>
      <ErpField label="الگوی شاخص" required><ErpSearchableSelect aria-label="الگوی شاخص" value={templateKey} disabled={locked}
        onChange={event => {setTemplateKey(event.target.value); setFilters({});}}>
        <option value="">انتخاب الگو</option>
        {categories.map(category => <optgroup key={category} label={category}>
          {templates.filter(item => item.category === category).map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
        </optgroup>)}
      </ErpSearchableSelect></ErpField>
      {template && <p className="sds-text-secondary">{goalDirection(template.direction)} · {goalUnits[template.unit]}</p>}
      {template?.filters.includes('saleKind') && <ErpField label="نوع فروش"><ErpSearchableSelect aria-label="نوع فروش" value={filters.saleKind ?? ''}
        disabled={locked} searchable={false} onChange={event => setFilter('saleKind', event.target.value)}>
        <option value="">همه انواع فروش</option>
        {Object.entries(saleKinds).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
      </ErpSearchableSelect></ErpField>}
      {template?.filters.includes('productId') && <ProductFilter value={filters.productId ?? ''} disabled={locked} onChange={id => setFilter('productId', id)}/>}
      {template && !supported && <ErpInlineState kind="error" title="فیلتر این الگو در دسترس نیست."/>}
      {indicator && <p className="sds-text-secondary">تغییر شاخص نسخه جدیدی می‌سازد. هدف‌های ثبت‌شده با نسخه قبلی سنجیده می‌شوند.</p>}
      {error && <ErpInlineState kind="error" title={error}/>}
    </div>
  </ErpSheet>;
}
